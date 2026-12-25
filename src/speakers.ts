type Speaker = { isSpeaking: boolean; isMicrophoneEnabled: boolean }

export type OverlayCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
export type OverlaySelfStatus = 'mic' | 'muted' | 'deaf' | null
export type OverlayStyle = {
  corner?: OverlayCorner
  opacity?: number
  bg?: number
  border?: number
  accent?: number
  ink?: number
  muted?: number
  selfStatus?: OverlaySelfStatus
}

// Convert #RRGGBB hex string to Win32 COLORREF (0x00BBGGRR).
export function hexToColorRef(hex: string): number {
  const clean = hex.replace(/^#/, '')
  const r = parseInt(clean.slice(0, 2), 16) || 0
  const g = parseInt(clean.slice(2, 4), 16) || 0
  const b = parseInt(clean.slice(4, 6), 16) || 0
  return ((b << 16) | (g << 8) | r) >>> 0
}

const themePalettes: Record<string, { bg: string; border: string; accent: string; ink: string; muted: string }> = {
  obsidian: { bg: '#101013', border: '#2e2e34', accent: '#3dd68c', ink: '#ededef', muted: '#a1a1aa' },
  tactical: { bg: '#121211', border: '#30302d', accent: '#ffb224', ink: '#ebe7df', muted: '#a9a399' },
  darkroom: { bg: '#140f0c', border: '#352820', accent: '#e3693f', ink: '#eee3d4', muted: '#b5a593' },
  atelier: { bg: '#f3eee6', border: '#d8cfc2', accent: '#a1512f', ink: '#221d18', muted: '#5c5248' },
  signal: { bg: '#050505', border: '#2b2b2b', accent: '#d4ff3a', ink: '#f2f2f2', muted: '#a6a6a6' },
  nebula: { bg: '#191a26', border: '#33354a', accent: '#48d59a', ink: '#f4f5fa', muted: '#b0b3c3' },
}

export function overlayColorsForTheme(themeId: string): Pick<OverlayStyle, 'bg' | 'border' | 'accent' | 'ink' | 'muted'> {
  const p = themePalettes[themeId] ?? themePalettes.obsidian
  return {
    bg: hexToColorRef(p.bg),
    border: hexToColorRef(p.border),
    accent: hexToColorRef(p.accent),
    ink: hexToColorRef(p.ink),
    muted: hexToColorRef(p.muted),
  }
}

export function clampOverlayOpacity(percent: number): number {
  const clamped = Math.max(50, Math.min(100, Math.round(percent)))
  return Math.max(128, Math.min(255, Math.round((clamped / 100) * 255)))
}

export function speakingNames(names: string[], peers: ReadonlyMap<string, Speaker>) {
  return names.filter((name) => {
    const peer = peers.get(name)
    return peer?.isSpeaking && peer.isMicrophoneEnabled
  })
}

// At most one native update in flight. A hangup supersedes queued speaker changes.
export class SpeakerQueue {
  private current = ''
  private next = ''
  private nextPayload: { names: string[] | null; style?: OverlayStyle } = { names: null }
  private running = false
  private display: (rows: string[] | null, style?: OverlayStyle) => Promise<void>
  private warn: (text: string) => void
  constructor(display: SpeakerQueue['display'], warn: SpeakerQueue['warn']) {
    this.display = display
    this.warn = warn
  }
  update(names: string[] | null, style?: OverlayStyle) {
    this.next = names === null ? '' : JSON.stringify(style ? [names, style] : names)
    this.nextPayload = { names, style }
    if (!this.running && this.next !== this.current) void this.flush()
  }
  private async flush() {
    this.running = true
    try {
      while (this.next !== this.current) {
        this.current = this.next
        const payload = this.nextPayload
        try {
          if (payload.style !== undefined) await this.display(payload.names, payload.style)
          else await this.display(payload.names)
        } catch {
          this.warn('说话悬浮窗不可用，请关闭后重试')
        }
      }
    } finally {
      this.running = false
    }
  }
}
