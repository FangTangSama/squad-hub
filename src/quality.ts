export type Priority = 'motion' | 'detail'
export type Tier = { height: number; fps: number }
export type Limit = 'bandwidth' | 'cpu' | 'other' | 'none'
export type Sample = {
  fps: number
  bitrate: number
  available?: number
  sourceFps?: number
  reason: Limit
}

// Reference budget, not a minimum encoder rate. A static screen can use much less.
const budgetFor = (tier: Tier) => 0.04 * tier.height ** 2 * (16 / 9) * tier.fps

export function screenAspect(screenWidth?: number, screenHeight?: number): number {
  const w = screenWidth ?? (typeof window !== 'undefined' ? window.screen?.width : undefined)
  const h = screenHeight ?? (typeof window !== 'undefined' ? window.screen?.height : undefined)
  if (w && h) {
    const ratio = w / h
    if (ratio >= 1.55 && ratio <= 1.66) return 16 / 10
  }
  return 16 / 9
}

export function dimensions(width: number, height: number, target: number, preferredAspect?: number) {
  if (preferredAspect == null) {
    return { width: Math.max(2, Math.round((width * target) / height / 2) * 2), height: target }
  }
  const src = width / height
  let aspect: number | undefined
  if (Math.abs(src - preferredAspect) / preferredAspect <= 0.12) {
    aspect = preferredAspect
  } else if (Math.abs(src - 16 / 9) / (16 / 9) <= 0.06) {
    aspect = 16 / 9
  } else if (Math.abs(src - 16 / 10) / (16 / 10) <= 0.06) {
    aspect = 16 / 10
  }
  if (aspect != null) {
    return { width: Math.max(2, Math.round((aspect * target) / 2) * 2), height: target }
  }
  const raw = src * target
  const rounded = raw >= 16 ? Math.round(raw / 16) * 16 : Math.max(2, Math.round(raw / 2) * 2)
  return { width: rounded, height: target }
}

export function ladder(preset: Tier, priority: Priority, sourceHeight = preset.height): Tier[] {
  // A 16:10 screen should be able to recover to its native preset, too.
  const tops = [1600, 1200, 800].includes(preset.height) ? [1600, 1200, 800] : [1440, 1080, 720]
  const heights = [...tops, 540, 360].filter(
    (h) => h <= Math.max(360, Math.min(sourceHeight, preset.height)),
  )
  const fast =
    preset.fps === 60 && heights[0] >= 720
      ? heights.filter((h, i) => h >= 720 && (priority === 'motion' || i === 0))
      : []
  const slow = fast.length ? heights.slice(fast.length - 1) : heights
  return [...fast.map((height) => ({ height, fps: 60 })), ...slow.map((height) => ({ height, fps: 30 }))]
}

export function readStats(report: RTCStatsReport) {
  let out: RTCOutboundRtpStreamStats | undefined
  let fallback: RTCIceCandidatePairStats | undefined
  report.forEach((row) => {
    if (row.type === 'outbound-rtp' && row.kind === 'video' && row.active !== false) {
      const prevH = out?.frameHeight ?? 0
      const nextH = row.frameHeight ?? 0
      const prevB = out?.bytesSent ?? 0
      const nextB = row.bytesSent ?? 0
      if (!out || nextH > prevH || (nextH === prevH && nextB >= prevB)) out = row
    }
    if (row.type === 'candidate-pair' && row.nominated && row.state === 'succeeded') fallback = row
  })
  if (!out) return
  const transport = out.transportId && report.get(out.transportId)
  const pair = report.get(transport?.selectedCandidatePairId) ?? fallback
  const source = report.get(out.mediaSourceId ?? '')
  return {
    id: out.id,
    timestamp: out.timestamp,
    bytes: out.bytesSent,
    frames: out.framesEncoded,
    fps: out.framesPerSecond,
    width: out.frameWidth as number | undefined,
    height: out.frameHeight as number | undefined,
    encoder: (out as RTCOutboundRtpStreamStats & { encoderImplementation?: string }).encoderImplementation,
    sourceFps: source?.framesPerSecond as number | undefined,
    available: pair?.availableOutgoingBitrate as number | undefined,
    reason: out.qualityLimitationReason ?? 'none',
  }
}

type Counters = ReturnType<typeof readStats>

export function sample(prev: Counters, now: Counters): Sample | undefined {
  if (!prev || !now || now.id !== prev.id) return
  const seconds = (now.timestamp - prev.timestamp) / 1000
  // A suspended tab, reconnect or reset must not count as consecutive seconds.
  if (seconds < 0.5 || seconds > 2 || now.bytes == null || prev.bytes == null || now.bytes < prev.bytes)
    return
  const frames = now.frames != null && prev.frames != null ? now.frames - prev.frames : undefined
  const fps = now.fps ?? (frames != null ? frames / seconds : undefined)
  if (fps == null || fps < 0) return
  return {
    fps,
    bitrate: (8 * (now.bytes - prev.bytes)) / seconds,
    available: now.available,
    sourceFps: now.sourceFps,
    reason: now.reason,
  }
}

export class Quality {
  tiers: Tier[]
  index = 0
  reason: Limit = 'none'
  warning = false
  private low = 0
  private high = 0
  private warmup = 0
  private rate?: number

  private readonly sourceMaxFps?: number

  constructor(tiers: Tier[], sourceMaxFps?: number) {
    this.tiers = tiers
    this.sourceMaxFps = sourceMaxFps
    if (sourceMaxFps != null) {
      const start = tiers.findIndex((t) => sourceMaxFps >= t.fps * 0.8)
      if (start > 0) this.index = start
    }
  }
  get current() {
    return this.tiers[this.index]
  }
  reset() {
    this.low = this.high = this.warmup = 0
    this.rate = undefined
    this.warning = false
    this.reason = 'none'
  }
  // One sample per second. Desktop duplication is variable-frame-rate, so only
  // treat low FPS as a bottleneck when the encoder lags behind active source frames.
  observe(s?: Sample) {
    if (!s) {
      this.reset()
      return false
    }
    this.warmup++
    const { fps } = this.current
    this.rate = this.rate == null ? s.bitrate : 0.8 * this.rate + 0.2 * s.bitrate
    // Ignore GCC startup ramp-up on hungry-only checks for the first 5 samples.
    // Explicit CPU/bandwidth reports from WebRTC are always honored immediately.
    const hungry =
      this.warmup > 5 &&
      s.available != null &&
      s.available < budgetFor(this.current) &&
      s.available < this.rate * 1.15
    const lowFps =
      s.sourceFps != null && s.sourceFps >= 12 && s.fps < Math.min(fps, s.sourceFps) * 0.72
    this.reason = s.reason !== 'none' ? s.reason : hungry ? 'bandwidth' : lowFps ? 'other' : 'none'
    this.low = this.reason !== 'none' ? this.low + 1 : 0
    this.warning = this.low >= 3 && this.index === this.tiers.length - 1
    if (this.low >= 3 && !this.warning) {
      this.index++
      this.low = this.high = 0
      return true
    }
    const next = this.tiers[this.index - 1]
    // A capture device capped at 30 fps must not retry a 60 fps tier forever.
    if (!next || (this.sourceMaxFps != null && this.sourceMaxFps < next.fps * 0.8)) return false
    // Allow recovery on quiet/static screens too as long as bandwidth is ample
    // and the encoder is keeping up with whatever frame rate the source delivers.
    const fpsHealthy =
      s.sourceFps == null || s.sourceFps < 12 || s.fps >= Math.min(fps, s.sourceFps) * 0.8
    // GCC may stop probing when the current layer cannot fill the link. Allow
    // a one-step probe after sustained headroom over this tier's actual load.
    const probe = Math.max(1.4 * this.rate, 1.25 * budgetFor(this.current))
    const budget = Math.max(1.15 * this.rate, Math.min(1.3 * budgetFor(next), probe))
    this.high =
      this.reason === 'none' && fpsHealthy && s.available != null && s.available >= budget
        ? this.high + 1
        : 0
    if (this.high < 15) return false
    this.index--
    this.high = this.low = 0
    return true
  }
}
