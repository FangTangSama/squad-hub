export type Tier = { height: number; fps: number }
export type Limit = 'bandwidth' | 'cpu' | 'other' | 'none'
export type Sample = {
  fps: number
  bitrate: number
  available?: number
  sourceFps?: number
  reason: Limit
}

export function streamPresets(aspect = screenAspect()) {
  if (aspect === 16 / 10) {
    return [
      { width: 2560, height: 1600, fps: 60, mbps: 25 },
      { width: 2560, height: 1600, fps: 30, mbps: 12 },
      { width: 1920, height: 1200, fps: 60, mbps: 15 },
      { width: 1280, height: 800, fps: 30, mbps: 4 },
    ]
  }
  return [
    { width: 2560, height: 1440, fps: 60, mbps: 25 },
    { width: 2560, height: 1440, fps: 30, mbps: 12 },
    { width: 1920, height: 1080, fps: 60, mbps: 15 },
    { width: 1280, height: 720, fps: 30, mbps: 4 },
  ]
}
// Store the chosen target, never runtime encoder telemetry or capture permissions.
export function restoreStreamChoice(raw: string | null, presets: ReturnType<typeof streamPresets>) {
  const defaults = { quality: 0, rate: presets[0].mbps, simulcast: true }
  if (!raw) return defaults
  try {
    const saved = JSON.parse(raw)
    const quality = presets.findIndex(p => p.height === saved?.height && p.fps === saved?.fps)
    if (quality < 0) return defaults
    return {
      quality,
      rate: Number.isInteger(saved.rate) && saved.rate >= 2 && saved.rate <= 25
        ? Number(saved.rate) : presets[quality].mbps,
      simulcast: saved.simulcast !== false,
    }
  } catch {
    return defaults
  }
}

// Keep the additional feed small. It is a separate encoding, never a
// replacement for the streamer's selected target. Use the short edge so
// portrait and ultrawide sources are not stretched.
export function receiverLayer(source: { width: number; height: number }, mbps: number) {
  const edge = Math.min(source.width, source.height)
  if (edge < 540) return
  const target = edge >= 1080 ? 540 : 360
  const scale = target / edge
  const even = (value: number) => Math.max(2, Math.round((value * scale) / 2) * 2)
  return {
    width: even(source.width),
    height: even(source.height),
    bitrate: Math.min(target === 540 ? 900000 : 500000, mbps * 200000),
    fps: 15,
  }
}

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

// Compare only adjacent samples from the same sender. Chrome may retain
// the last frame dimensions for seconds after suspending a simulcast layer.
type FrameHistory = { timestamp: number; counts: Map<string, number> }
export function readStats(report: RTCStatsReport, previous?: FrameHistory) {
  const counts = new Map<string, number>()
  const video: RTCOutboundRtpStreamStats[] = []
  let out: RTCOutboundRtpStreamStats | undefined
  let fallback: RTCIceCandidatePairStats | undefined
  report.forEach((row) => {
    if (row.type === 'outbound-rtp' && row.kind === 'video' && row.active !== false) {
      video.push(row)
      if (row.framesEncoded != null) counts.set(row.id, row.framesEncoded)
      const prevH = out?.frameHeight ?? 0
      const nextH = row.frameHeight ?? 0
      const prevB = out?.bytesSent ?? 0
      const nextB = row.bytesSent ?? 0
      if (!out || nextH > prevH || (nextH === prevH && nextB >= prevB)) out = row
    }
    if (row.type === 'candidate-pair' && row.nominated && row.state === 'succeeded') fallback = row
  })
  if (!out) return
  let lowOnly = false
  if (previous && video.length === 2 && out.timestamp - previous.timestamp >= 500 &&
      out.timestamp - previous.timestamp <= 2000) {
    const progress = (r: RTCOutboundRtpStreamStats) =>
      (r.framesEncoded ?? NaN) - (previous.counts.get(r.id) ?? NaN)
    const moving = video.find(row => progress(row) > 0 && row.frameHeight)
    const paused = video.find(row => progress(row) === 0 && row.qualityLimitationReason === 'bandwidth')
    if (moving && paused && (!paused.frameHeight || paused.frameHeight > moving.frameHeight!)) {
      // Without dimensions only identify the small layer by its LiveKit RID.
      if (paused.frameHeight || (moving.rid === 'q' && (paused.rid === 'h' || paused.rid === 'f'))) {
        out = moving
        lowOnly = true
      }
    }
  }
  const transport = out.transportId && report.get(out.transportId)
  const pair = report.get(transport?.selectedCandidatePairId) ?? fallback
  const source = report.get(out.mediaSourceId ?? '')
  return {
    counts,
    lowOnly,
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
    reason: lowOnly ? 'bandwidth' as const : out.qualityLimitationReason ?? 'none',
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
