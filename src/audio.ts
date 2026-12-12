import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
import worklet from './pcm.js?url&no-inline'
export const windows = isTauri() && navigator.userAgent.includes('Windows')
export const windowList = () => invoke<[number, string][]>('audio_windows')
export async function gameTrack(pid: number, failure: () => void) {
  const ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' })
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    void invoke('stop_audio').catch(() => {})
    void ctx.close()
  }
  try {
    await ctx.resume()
    await ctx.audioWorklet.addModule(worklet)
    const node = new AudioWorkletNode(ctx, 'game-pcm', { numberOfInputs: 0, outputChannelCount: [2] })
    const dest = ctx.createMediaStreamDestination()
    node.connect(dest)
    const channel = new Channel<ArrayBuffer>()
    let started = false
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('WASAPI 初始化超时')), 8000)
      channel.onmessage = (data) => {
        if (stopped) return
        if (data.byteLength === 1) {
          clearTimeout(timer)
          if (new Uint8Array(data)[0]) {
            started = true
            resolve()
          } else if (!started) reject(Error('无法采集此应用的声音，请检查系统版本或重新选择'))
          else failure()
        } else node.port.postMessage(data, [data])
      }
      void invoke('start_audio', { pid, stream: channel }).catch((e) => {
        clearTimeout(timer)
        reject(e)
      })
    })
    return { track: dest.stream.getAudioTracks()[0], stop }
  } catch (e) {
    stop()
    throw e
  }
}
