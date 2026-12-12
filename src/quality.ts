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

export function dimensions(width: number, height: number, target: number) {
  return { width: Math.max(2, Math.round((width * target) / height / 2) * 2), height: target }
}

export function ladder(preset: Tier, priority: Priority, sourceHeight = preset.height): Tier[] {
  // Cap the starting tier at the source. A tiny window still gets a 360p output.
  const heights = [1440, 1080, 720, 540, 360].filter(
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
    if (row.type === 'outbound-rtp' && row.kind === 'video' && row.active !== false) out = row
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
  private rate?: number

  private readonly sourceMaxFps?: number

  constructor(tiers: Tier[], sourceMaxFps?: number) {
    this.tiers = tiers
    this.sourceMaxFps = sourceMaxFps
  }
  get current() {
    return this.tiers[this.index]
  }
  reset() {
    this.low = this.high = 0
    this.rate = undefined
    this.warning = false
    this.reason = 'none'
  }
  // One sample per second. Static screens can emit very few frames. Only count
  // low FPS when the source actually supplies frames or WebRTC reports a limit.
  observe(s?: Sample) {
    if (!s) {
      this.reset()
      return false
    }
    const { fps } = this.current
    this.rate = this.rate == null ? s.bitrate : 0.8 * this.rate + 0.2 * s.bitrate
    // A low estimate alone is common on a nearly static desktop. Check that
    // the stream is also using most of it. Explicit CPU/network reports win.
    const hungry =
      s.available != null && s.available < budgetFor(this.current) && s.available < this.rate * 1.15
    const lowFps = s.fps < fps * 0.75 && (s.sourceFps == null || s.sourceFps >= 5)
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
    // The 190 kbps Chrome loopback recovery saw 25-30 fps and bursty keyframes.
    // A 90% FPS gate plus 30% over instantaneous traffic blocked recovery.
    // Require 15 seconds at >=80% FPS, 15% over smoothed traffic and 30% over
    // the next tier's budget (0.04 bits/pixel/frame for a 16:9 reference).
    const budget = Math.max(1.15 * this.rate, 1.3 * budgetFor(next))
    this.high =
      this.reason === 'none' && s.fps >= fps * 0.8 && s.available != null && s.available >= budget
        ? this.high + 1
        : 0
    if (this.high < 15) return false
    this.index--
    this.high = this.low = 0
    return true
  }
}
