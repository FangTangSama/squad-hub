import { useEffect, useState } from 'react'
import { Track } from 'livekit-client'
import type { Voice } from './room'

function Meter({ v }: { v: Voice }) {
  const self = v.room.localParticipant
  const active = self.isMicrophoneEnabled
  const track = active
    ? self.getTrackPublication(Track.Source.Microphone)?.track?.mediaStreamTrack
    : undefined
  const [level, setLevel] = useState({ db: -80, open: false })
  const processed = !!v.input.processedTrack
  useEffect(() => {
    if (!track) return
    if (processed) {
      const timer = setInterval(() => setLevel(v.input.meter), 90)
      return () => clearInterval(timer)
    }
    // Inspect the already-published track only, never open an input here.
    let ctx: AudioContext | undefined
    try {
      ctx = new AudioContext()
      const source = ctx.createMediaStreamSource(new MediaStream([track]))
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 2048
      source.connect(analyser)
      const buffer = new Float32Array(analyser.fftSize)
      const timer = setInterval(() => {
        analyser.getFloatTimeDomainData(buffer)
        let sum = 0
        for (const x of buffer) sum += x * x
        setLevel({ db: Math.round(10 * Math.log10(Math.max(1e-8, sum / buffer.length))), open: true })
      }, 90)
      return () => {
        clearInterval(timer)
        source.disconnect()
        void ctx?.close()
      }
    } catch {
      void ctx?.close()
    }
  }, [track, processed, v])
  const db = active ? level.db : -80
  const label = !active
    ? '未开麦'
    : v.input.failed
      ? '基础麦克风'
      : !v.input.settings.gain
        ? '增益为零'
        : !v.input.settings.gate
          ? '持续发送'
          : level.open
            ? '已激活'
            : '等待说话'
  return (
    <>
      <div className="line">
        <span>输入电平 · {label}</span>
        <b>{active ? db + ' dBFS' : '—'}</b>
      </div>
      <div
        className="micMeter"
        role="meter"
        aria-label="输入电平"
        aria-valuemin={-80}
        aria-valuemax={0}
        aria-valuenow={Math.min(0, db)}
      >
        <i style={{ width: (80 + db) * 1.25 + '%' }} />
        {v.input.settings.gate && <b style={{ left: (80 + v.input.settings.threshold) * 1.25 + '%' }} />}
      </div>
    </>
  )
}

export function MicControls({ v }: { v: Voice }) {
  const { gain, gate, threshold, ai } = v.input.settings
  return (
    <section className="micControls">
      <div className="line">
        <strong>麦克风</strong>
        <button
          type="button"
          onClick={() => v.changeInput({ gain: 100, threshold: -42, gate: false, ai: false })}
        >
          恢复默认
        </button>
      </div>
      <Meter v={v} />
      <label>
        麦克风增益 · {gain}%
        <input
          type="range"
          aria-label="麦克风增益"
          min="10"
          max="200"
          value={gain}
          onChange={(e) => v.changeInput({ gain: +e.target.value })}
        />
      </label>
      <button
        type="button"
        className="line"
        role="switch"
        aria-checked={gate}
        aria-label="语音激活"
        onClick={() => v.changeInput({ gate: !gate })}
      >
        语音激活 <b>{gate ? '已开启' : '已关闭'}</b>
      </button>
      {gate && (
        <label>
          激活门限 · {threshold} dBFS
          <input
            type="range"
            aria-label="激活门限"
            min="-65"
            max="-15"
            value={threshold}
            onChange={(e) => v.changeInput({ threshold: +e.target.value })}
          />
          <span className="line">
            <small>更灵敏 · 轻声</small>
            <small>更严格 · 嘈杂</small>
          </span>
        </label>
      )}
      <small>手动静音始终优先。开麦后观察电平，门限设在环境声和说话声之间。</small>
      <button
        type="button"
        className="line"
        role="switch"
        aria-label="本地 AI 降噪"
        aria-checked={ai}
        onClick={() => v.changeInput({ ai: !ai })}
      >
        本地 AI 降噪 <b>{ai ? '已开启' : '已关闭'}</b>
      </button>
      <small role="status">
        {!ai
          ? '使用系统基础降噪和回声消除。'
          : v.input.failed
            ? '已回退到基础降噪。'
            : {
                basic: '开麦后尝试启用 RNNoise',
                loading: '正在加载本机模型…',
                active: 'RNNoise 正在本机处理 · 保留回声消除',
                fallback: '当前设备或模型不可用，已回退到基础降噪。',
              }[v.input.aiStatus]}
      </small>
      {v.input.failed && <p role="alert">处理不可用，当前使用基础麦克风，门限与增益未生效。</p>}
    </section>
  )
}
