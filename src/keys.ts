import { isTauri } from '@tauri-apps/api/core'
import { register, unregister } from '@tauri-apps/plugin-global-shortcut'
import { preference } from './device'
import type { Voice } from './room'

export const labels = {
  mic: '切换麦克风',
  micOn: '开麦',
  micOff: '关麦',
  sound: '切换耳机',
  listen: '开耳机',
  deaf: '关耳机',
  talk: '按住说话',
  pad1: '音效热键 1',
  pad2: '音效热键 2',
  pad3: '音效热键 3',
  pad4: '音效热键 4',
}
export type Action = keyof typeof labels
export type PadSlot = 'pad1' | 'pad2' | 'pad3' | 'pad4'
export const padSlots: PadSlot[] = ['pad1', 'pad2', 'pad3', 'pad4']
export const actions = Object.keys(labels) as Action[]
export type Bindings = Record<Action, string>
export type PadTargets = Record<PadSlot, string>
export const defaults: Bindings = {
  mic: 'CommandOrControl+Shift+M',
  micOn: '',
  micOff: '',
  sound: 'CommandOrControl+Shift+D',
  listen: '',
  deaf: '',
  talk: 'F8',
  pad1: '',
  pad2: '',
  pad3: '',
  pad4: '',
}
export const defaultPadTargets: PadTargets = {
  pad1: '',
  pad2: '',
  pad3: '',
  pad4: '',
}
const pref = 'squadhub.keys.v1'
const darwin = navigator.userAgent.includes('Mac')
const valid = /^(CommandOrControl\+)?(Alt\+)?(Shift\+)?([A-Z0-9]|F([1-9]|1[0-9]|2[0-4]))$/
const safe = (s: string) => valid.test(s) && (/^(CommandOrControl|Alt)\+/.test(s) || /(^|\+)F\d+$/.test(s))
export function keyName(key: string) {
  return key.replace('CommandOrControl', darwin ? '⌘' : 'Ctrl').replaceAll('+', ' + ')
}
function chord(e: KeyboardEvent) {
  if (e.isComposing || (darwin ? e.ctrlKey : e.metaKey)) return ''
  const key = e.code.replace(/^(Key|Digit)/, '')
  return [
    (darwin ? e.metaKey : e.ctrlKey) && 'CommandOrControl',
    e.altKey && 'Alt',
    e.shiftKey && 'Shift',
    key,
  ]
    .filter(Boolean)
    .join('+')
}

export class Hotkeys {
  bindings: Bindings = { ...defaults }
  padTargets: PadTargets = { ...defaultPadTargets }
  ptt = false
  capture?: (key: string) => void
  private registered = new Set<string>()
  private held = new Set<string>()
  private native = isTauri()
  private disposed = false
  private pending = false
  constructor(
    private voice: () => Voice | undefined,
    private warn: (s: string) => void,
    private refresh: () => void,
  ) {
    try {
      const saved = JSON.parse(preference(pref) || '{}')
      const copy = { ...defaults }
      for (const a of actions) {
        const key = saved.bindings?.[a]
        if (typeof key === 'string' && (!key || safe(key))) copy[a] = key
      }
      const assigned = Object.values(copy).filter(Boolean)
      if (new Set(assigned).size === assigned.length) {
        this.bindings = copy
        this.ptt = !!saved.ptt && !!copy.talk
      }
      if (saved.padTargets && typeof saved.padTargets === 'object') {
        for (const slot of padSlots) {
          const val = saved.padTargets[slot]
          if (typeof val === 'string') this.padTargets[slot] = val
        }
      }
    } catch {
      /* Invalid preferences fall back to defaults. */
    }
  }
  private persist() {
    if (
      preference(
        pref,
        JSON.stringify({ bindings: this.bindings, ptt: this.ptt, padTargets: this.padTargets }),
      ) === null
    ) {
      this.warn('快捷键已生效，本机无法保存偏好')
    }
  }
  setPadTarget(slot: PadSlot, target: string) {
    this.padTargets = { ...this.padTargets, [slot]: target }
    this.persist()
    this.refresh()
  }
  private active(bindings: Bindings, ptt: boolean) {
    return actions
      .filter((a) => (a === 'talk' ? ptt : !(ptt && a.startsWith('mic'))))
      .map((a) => bindings[a])
      .filter(Boolean)
  }
  unavailable(a: Action) {
    const key = this.bindings[a]
    return this.native && this.active(this.bindings, this.ptt).includes(key) && !this.registered.has(key)
  }
  async start() {
    window.addEventListener('keydown', this.down, true)
    window.addEventListener('keyup', this.up, true)
    window.addEventListener('blur', this.blur)
    if (this.native) {
      for (const key of this.active(this.bindings, this.ptt)) {
        if (this.disposed) break
        try {
          await this.bind(key)
        } catch {
          this.warn(keyName(key) + ' 已被占用，请在快捷键设置里换一个组合')
        }
      }
    }
    this.refresh()
  }
  private async bind(key: string) {
    await register(key, (e) => this.fire(key, e.state === 'Pressed'))
    if (this.disposed) {
      await unregister(key)
      return
    }
    this.registered.add(key)
  }
  private async unbind(key: string) {
    this.registered.delete(key)
    await unregister(key).catch(() => {})
  }
  async save(next: Bindings, ptt: boolean) {
    if (this.pending || this.disposed) return
    const keys = Object.values(next).filter(Boolean)
    if (keys.some((k) => !safe(k))) throw Error('请用功能键，或 Ctrl、Alt 加字母或数字')
    if (new Set(keys).size !== keys.length) throw Error('这个组合已经绑定了其他操作')
    if (ptt && !next.talk) throw Error('请先指定按住说话的快捷键')
    this.pending = true
    const added: string[] = []
    try {
      const active = this.active(next, ptt)
      if (this.native) {
        for (const key of active) {
          if (this.registered.has(key)) continue
          const action = actions.find((a) => next[a] === key)!
          if (this.unavailable(action) && this.bindings[action] === key && ptt === this.ptt) continue
          try {
            await this.bind(key)
            added.push(key)
          } catch {
            await Promise.all(added.map((k) => this.unbind(k)))
            throw Error(keyName(key) + ' 无法注册，已保留原设置')
          }
        }
        await Promise.all(
          [...this.registered].filter((k) => !active.includes(k)).map((k) => this.unbind(k)),
        )
      }
      const v = this.voice()
      if (v && (this.ptt || ptt)) v.mic(false)
      this.held.clear()
      this.ptt = ptt
      if (v) v.ptt = ptt
      this.bindings = next
      this.persist()
      this.refresh()
    } finally {
      this.pending = false
    }
  }
  private down = (e: KeyboardEvent) => {
    if (e.isComposing || /^(Shift|Control|Alt|Meta)$/.test(e.key)) return
    if (!this.capture && this.native) return
    const key = chord(e)
    if (this.capture) {
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) this.capture(e.key === 'Escape' ? '' : key || '?')
    } else if (this.active(this.bindings, this.ptt).includes(key)) {
      e.preventDefault()
      if (!e.repeat) this.fire(key, true)
    }
  }
  private up = (e: KeyboardEvent) => {
    if (this.native) return
    const key = e.code.replace(/^(Key|Digit)/, '')
    for (const k of this.held)
      if (k.split('+').at(-1) === key || ['Shift', 'Control', 'Alt', 'Meta'].includes(e.key))
        this.fire(k, false)
  }
  private blur = () => {
    if (!this.native) for (const key of this.held) this.fire(key, false)
  }
  private fire(key: string, down: boolean) {
    if (this.disposed) return
    const v = this.voice()
    if (!down) {
      if (this.held.delete(key) && this.ptt && key === this.bindings.talk) v?.mic(false)
      return
    }
    if (this.held.has(key)) return
    this.held.add(key)
    if (this.capture) {
      this.capture(key)
      return
    }
    if (!v || v.closed || this.pending) return
    const b = this.bindings
    if (this.ptt && key === b.talk) v.mic(true)
    if (!this.ptt) {
      if (key === b.mic) v.toggleMic()
      if (key === b.micOn) v.mic(true)
      if (key === b.micOff) v.mic(false)
    }
    if (key === b.sound || (key === b.listen && v.deaf) || (key === b.deaf && !v.deaf)) v.deafen()
    if (!v.listenOnly) {
      for (const slot of padSlots) {
        if (b[slot] && key === b[slot]) {
          const target = this.padTargets[slot]
          if (target) {
            void v.board.triggerRef(target).catch((e) => this.warn(e instanceof Error ? e.message : String(e)))
          }
        }
      }
    }
  }
  async dispose() {
    this.disposed = true
    window.removeEventListener('keydown', this.down, true)
    window.removeEventListener('keyup', this.up, true)
    window.removeEventListener('blur', this.blur)
    await Promise.all([...this.registered].map((k) => this.unbind(k)))
  }
}
