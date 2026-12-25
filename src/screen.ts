import {
  dimensions,
  ladder,
  Quality,
  readStats,
  sample,
  screenAspect,
  type Limit,
  type Priority,
  type Tier,
} from './quality'

export type StreamTelemetry = {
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
  readonly quality: Quality
  readonly preferredAspect: number
  readonly targetSize: { width: number; height: number }
  telemetry: StreamTelemetry
  private stop = new AbortController()
  private timer?: number
  constructor(
    private source: MediaStreamTrack,
    preset: Tier,
    priority: Priority,
    ended: () => void,
  ) {
    const settings = source.getSettings()
    this.preferredAspect = screenAspect()
    const sourceMaxFps = source.getCapabilities?.().frameRate?.max
    const effectivePreset: Tier =
      sourceMaxFps != null && sourceMaxFps < preset.fps * 0.8
        ? { height: preset.height, fps: 30 }
        : preset
    this.quality = new Quality(ladder(effectivePreset, priority, settings.height), sourceMaxFps)
    this.targetSize = {
      width: settings.width || dimensions(this.preferredAspect, 1, effectivePreset.height, this.preferredAspect).width,
      height: settings.height || effectivePreset.height,
    }
    this.telemetry = {
      width: this.targetSize.width,
      height: this.targetSize.height,
      fps: effectivePreset.fps,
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
            width: stats.width || this.targetSize.width,
            height: stats.height || this.targetSize.height,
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
