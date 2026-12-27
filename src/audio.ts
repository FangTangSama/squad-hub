import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
import worklet from './pcm.js?url&no-inline'
export const windows = isTauri() && navigator.userAgent.includes('Windows')
export const windowList = () => invoke<[number, string][]>('audio_windows')
export async function gameTrack(pid: number, failure: () => void, signal: AbortSignal) {
  const ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' })
  let stopped = false
  let capture: Promise<number> | undefined
  let track: MediaStreamTrack | undefined
  let timer: number | undefined
  let cancel: (() => void) | undefined
  const stop = () => {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    cancel?.()
    signal.removeEventListener('abort', stop)
    track?.stop()
    void capture?.then(id => invoke('stop_audio', { id })).catch(() => {})
    void ctx.close().catch(() => {})
  }
  try {
    signal.throwIfAborted()
    signal.addEventListener('abort', stop, { once: true })
    await ctx.resume()
    await ctx.audioWorklet.addModule(worklet)
    signal.throwIfAborted()
    const node = new AudioWorkletNode(ctx, 'game-pcm', { numberOfInputs: 0, outputChannelCount: [2] })
    const dest = ctx.createMediaStreamDestination()
    track = dest.stream.getAudioTracks()[0]
    node.connect(dest)
    const channel = new Channel<ArrayBuffer>()
    let started = false
    await new Promise<void>((resolve, reject) => {
      cancel = () => reject(signal.reason)
      timer = window.setTimeout(() => reject(Error('WASAPI 初始化超时')), 8000)
      channel.onmessage = (data) => {
        if (stopped) return
        if (data.byteLength === 1) {
          clearTimeout(timer)
          if (new Uint8Array(data)[0]) {
            started = true
            resolve()
          } else if (!started) reject(Error(pid === 0 ? '无法安全排除小队语音，已保留画面，请选择单个应用或重试' : '无法采集此应用的声音，请重新选择'))
          else failure()
        } else node.port.postMessage(data, [data])
      }
      capture = invoke<number>('start_audio', { pid, stream: channel })
      void capture.catch(reject)
    })
    cancel = undefined
    signal.throwIfAborted()
    return { track, stop }
  } catch (e) {
    stop()
    throw e
  }
}
