import { dimensions, readStats, sample, screenAspect, type Limit, type Tier } from './quality'

export type StreamTelemetry = {
  target: Tier
  width: number
  height: number
  fps: number
  mbps: number
  reason: Limit
  encoder: string
  hardware: boolean | null
}

function isHardwareEncoder(impl?: string): boolean | null {
  if (!impl) return null
  const low = impl.toLowerCase()
  if (/(openh264|libvpx|libaom|software|ffmpeg|x264)/i.test(low)) return false
  if (/(mediafoundation|d3d|nvenc|amf|vaapi|videotoolbox|qsv|externalencoder|hardware|mf)/i.test(low)) return true
  return null
}

export class Screen {
  readonly track: MediaStreamTrack
  readonly preferredAspect: number
  readonly targetSize: { width: number; height: number }
  telemetry: StreamTelemetry
  private stop = new AbortController()
  private timer?: number
  constructor(
    private source: MediaStreamTrack,
    preset: Tier,
    ended: () => void,
  ) {
    const settings = source.getSettings()
    this.preferredAspect = screenAspect()
    this.targetSize = {
      width: settings.width || dimensions(this.preferredAspect, 1, preset.height, this.preferredAspect).width,
      height: settings.height || preset.height,
    }
    this.telemetry = {
      target: preset,
      width: 0,
      height: 0,
      fps: 0,
      mbps: 0,
      reason: 'none',
      encoder: '',
      hardware: null,
    }
    // Pass the raw native DXGI capture track directly to WebRTC without routing
    // frames through JS MediaStreamTrackProcessor/Generator, preserving zero-copy
    // GPU capture -> hardware encoding.
    this.track = source
    this.track.contentHint = 'motion'
    source.addEventListener('ended', ended, { signal: this.stop.signal })
  }
  // Stats are read-only. The encoder owns pacing and frame dropping under
  // maintain-resolution. No frame queue, renegotiation or tier changes here.
  start(sender: () => RTCRtpSender | undefined, refresh: () => void) {
    if (this.stop.signal.aborted) return
    let prev: ReturnType<typeof readStats>
    const tick = async () => {
      const current = sender()
      try {
        const stats = current && readStats(await current.getStats())
        if (this.stop.signal.aborted) return
        const s = sample(prev, stats)
        prev = stats
        if (s && stats) {
          const encoder = stats.encoder ?? ''
          this.telemetry = {
            target: this.telemetry.target,
            width: stats.width || 0,
            height: stats.height || 0,
            fps: Math.round(s.fps),
            mbps: s.bitrate / 1e6,
            reason: s.reason,
            encoder,
            hardware: isHardwareEncoder(encoder),
          }
          refresh()
        }
      } catch {
        prev = undefined
      } finally {
        if (!this.stop.signal.aborted) this.timer = window.setTimeout(tick, 1000)
      }
    }
    void tick()
  }
  close() {
    clearTimeout(this.timer)
    this.stop.abort()
    this.source.stop()
  }
}
