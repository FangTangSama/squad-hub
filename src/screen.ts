import { dimensions, ladder, Quality, readStats, sample, type Priority, type Tier } from './quality'

// These Chromium insertable-stream interfaces are not in TypeScript's DOM lib.
type FrameIO = {
  MediaStreamTrackProcessor?: new (init: { track: MediaStreamTrack }) => {
    readable: ReadableStream<VideoFrame>
  }
  MediaStreamTrackGenerator?: new (init: {
    kind: 'video'
  }) => MediaStreamTrack & { writable: WritableStream<VideoFrame> }
}

// Capture constraints are requests. A resized window or an odd input can still
// miss the tier. Normalize before encoding, never by relabelling a decoded frame.
function normalize(source: MediaStreamTrack, quality: Quality, signal: AbortSignal, fail: () => void) {
  const initial = source.getSettings()
  let aspect = initial.width && initial.height ? initial.width / initial.height : 0
  function outputSize(w: number, h: number) {
    // Applying constraints can round both axes. Reuse the original aspect
    // through those small errors, but follow a real window resize immediately.
    if (!aspect || Math.abs(w - h * aspect) > 2 + aspect) aspect = w / h
    return dimensions(aspect, 1, quality.current.height)
  }
  const { MediaStreamTrackProcessor: Processor, MediaStreamTrackGenerator: Generator } = window as FrameIO
  if (Processor && Generator && typeof VideoFrame !== 'undefined') {
    const input = new Processor({ track: source })
    const output = new Generator({ kind: 'video' })
    let last = -Infinity
    const resize = new TransformStream<VideoFrame, VideoFrame>({
      transform(frame, controller) {
        const { height, fps } = quality.current
        // Some capture implementations ignore max frame rate. Allow scheduling jitter.
        if (frame.timestamp >= last && frame.timestamp - last < 900000 / fps) {
          frame.close()
          return
        }
        last = frame.timestamp
        const size = outputSize(frame.displayWidth, frame.displayHeight)
        if (size.width === frame.displayWidth && height === frame.displayHeight) {
          controller.enqueue(frame)
          return
        }
        try {
          // Reuse the video buffer, leaving resampling to the media pipeline.
          controller.enqueue(new VideoFrame(frame, { displayWidth: size.width, displayHeight: height }))
        } finally {
          frame.close()
        }
      },
    })
    void input.readable
      .pipeThrough(resize)
      .pipeTo(output.writable, { signal })
      .catch(() => {
        if (!signal.aborted) fail()
      })
    return output
  }

  // Browsers without main-thread insertable streams use a video-only canvas.
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.srcObject = new MediaStream([source])
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx || !canvas.captureStream || !video.requestVideoFrameCallback)
    throw Error('此浏览器不支持直播画质分档，请使用新版 Chrome 或 Edge')
  Object.assign(canvas, dimensions(initial.width || 16, initial.height || 9, quality.current.height))
  let last = -Infinity
  let callback: number
  function draw(now: number) {
    if (signal.aborted) return
    const { height, fps } = quality.current
    if (video.videoHeight && now - last >= 900 / fps) {
      last = now
      const size = outputSize(video.videoWidth, video.videoHeight)
      if (canvas.width !== size.width || canvas.height !== height) Object.assign(canvas, size)
      ctx!.drawImage(video, 0, 0, size.width, height)
    }
    callback = video.requestVideoFrameCallback(draw)
  }
  callback = video.requestVideoFrameCallback(draw)
  signal.addEventListener(
    'abort',
    () => {
      video.cancelVideoFrameCallback(callback)
      video.pause()
      video.srcObject = null
    },
    { once: true },
  )
  void video.play().catch(() => {
    if (!signal.aborted) fail()
  })
  return canvas.captureStream(quality.current.fps).getVideoTracks()[0]
}

export class Screen {
  readonly track: MediaStreamTrack
  readonly quality: Quality
  private stop = new AbortController()
  private timer?: number
  constructor(
    private source: MediaStreamTrack,
    preset: Tier,
    priority: Priority,
    ended: () => void,
  ) {
    const settings = source.getSettings()
    this.quality = new Quality(
      ladder(preset, priority, settings.height),
      source.getCapabilities?.().frameRate?.max,
    )
    this.track = normalize(source, this.quality, this.stop.signal, ended)
    this.track.contentHint = 'motion'
    source.addEventListener('ended', ended, { signal: this.stop.signal })
  }
  private async constrain() {
    const { height, fps } = this.quality.current
    // A height bound preserves the capture's aspect ratio. The frame guard
    // above also covers rejected constraints and tiny windows below 360p.
    try {
      await this.source.applyConstraints({
        height: { ideal: height, max: height },
        frameRate: { ideal: fps, max: fps },
      })
    } catch {
      // Keep the source alive. The output track still enforces this tier.
    }
  }
  start(sender: () => RTCRtpSender | undefined, refresh: () => void) {
    if (this.stop.signal.aborted) return
    let prev: ReturnType<typeof readStats>
    const tick = async () => {
      const q = this.quality
      const before = q.reason,
        warning = q.warning
      const current = sender()
      try {
        const stats = current && readStats(await current.getStats())
        if (this.stop.signal.aborted) return
        const changed = q.observe(sample(prev, stats))
        prev = stats
        if (changed) await this.constrain()
        if (!this.stop.signal.aborted && (changed || before !== q.reason || warning !== q.warning)) refresh()
      } catch {
        prev = undefined
        q.reset()
        if (!this.stop.signal.aborted && (warning || before !== 'none')) refresh()
      } finally {
        if (!this.stop.signal.aborted) this.timer = window.setTimeout(tick, 1000)
      }
    }
    void tick()
  }
  close() {
    clearTimeout(this.timer)
    this.stop.abort()
    this.track.stop()
    this.source.stop()
  }
}
