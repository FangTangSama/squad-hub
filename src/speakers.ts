type Speaker = { isSpeaking: boolean; isMicrophoneEnabled: boolean }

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
  private running = false
  private display: (rows: string[] | null) => Promise<void>
  private warn: (text: string) => void
  constructor(display: SpeakerQueue['display'], warn: SpeakerQueue['warn']) {
    this.display = display
    this.warn = warn
  }
  update(names: string[] | null) {
    this.next = names === null ? '' : JSON.stringify(names)
    if (!this.running && this.next !== this.current) void this.flush()
  }
  private async flush() {
    this.running = true
    try {
      while (this.next !== this.current) {
        this.current = this.next
        try {
          await this.display(this.current ? JSON.parse(this.current) : null)
        } catch {
          this.warn('说话悬浮窗不可用，请关闭后重试')
        }
      }
    } finally {
      this.running = false
    }
  }
}
