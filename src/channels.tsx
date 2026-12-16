import { useState, type FormEvent } from 'react'
import { Archive, Check, Hash, LockKeyhole, Volume2, Headphones, Radio, Users } from 'lucide-react'
import type { Session, Channel } from './session'
import { MemberAvatar } from './member-avatar'
import { Modal, Switch } from './options'
import { message } from './files'
import { pads } from './board'

export type Editor = { kind: Channel['kind']; channel?: Channel }
export function ChannelEditor({
  session,
  editor,
  close,
  done,
}: {
  session: Session
  editor: Editor
  close: () => void
  done: (s: string) => void
}) {
  const { kind, channel: c } = editor
  const [name, setName] = useState(c?.name ?? '')
  const [restricted, restrict] = useState(c?.private ?? false)
  const [members, setMembers] = useState(c?.members ?? [])
  const [listeners, setListeners] = useState(c?.listeners ?? [])
  const [archive, confirm] = useState(false)
  const [busy, working] = useState(false)
  const [error, fail] = useState('')
  const label = kind === 'voice' ? '语音频道' : '文字频道'
  const path = c ? '/' + c.id : ''
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    working(true)
    try {
      if (archive) await session.api.json(path, 'DELETE')
      else
        await session.api.json(path, c ? 'PATCH' : 'POST', {
          name,
          kind,
          private: restricted,
          members: restricted ? members : [],
          listeners: listeners.filter((n) => n !== session.profile.roles?.owner && (!restricted || members.includes(n))),
          version: c?.version,
        })
      done(archive ? '已归档频道' : c ? '已更新频道' : '已创建「' + name.trim() + '」')
      close()
    } catch (e) {
      fail(message(e))
      working(false)
    }
  }
  return (
    <Modal title={(c ? '编辑' : '新建') + label} close={close}>
      <form onSubmit={submit}>
        {archive ? (
          <p>归档「{c?.name}」后，成员将无法访问这个频道。历史记录仍保留在服务器上。</p>
        ) : (
          <>
            <label className="field">
              频道名称
              <span className="entry">
                {kind === 'voice' ? <Volume2 /> : <Hash />}
                <input
                  value={name}
                  autoFocus
                  placeholder={kind === 'voice' ? '例如 双排小屋' : '例如 战术讨论'}
                  maxLength={24}
                  required
                  onChange={(e) => setName(e.currentTarget.value)}
                />
              </span>
            </label>
            <div className="line setting">
              <strong>
                <LockKeyhole size={16} /> 私密频道
              </strong>
              <Switch label="私密频道" active={restricted} change={() => restrict(!restricted)} />
            </div>
            <p>
              {restricted ? '仅房主和勾选的成员能看见并加入。' : '小队所有成员都可以进入。'}
              {c && kind === 'text' ? '获得访问权的成员可以查看全部历史消息。' : ''}
            </p>
            {(restricted || kind === 'voice') && (
              <div className="memberChecks">
                {session.profile.members.map((id) => {
                  const owner = id === (session.profile.roles?.owner ?? session.profile.user)
                  const self = owner || id === session.profile.user
                  const allowed = self || !restricted || members.includes(id)
                  return (
                    <div className="memberRole" key={id}>
                      <label className="check">
                        {restricted && (
                          <>
                            <input
                              type="checkbox"
                              aria-label={id}
                              disabled={self}
                              checked={self || members.includes(id)}
                              onChange={(e) =>
                                setMembers(
                                  e.target.checked ? [...members, id] : members.filter((n) => n !== id),
                                )
                              }
                            />
                            <span>
                              <Check />
                            </span>
                          </>
                        )}
                        <MemberAvatar session={session} id={id} />
                        <b>{session.memberLabel(id)}</b>
                        {owner && <small>房主</small>}
                      </label>
                      {kind === 'voice' && !self && allowed && (
                        <select
                          aria-label={id + ' 的语音权限'}
                          value={listeners.includes(id) ? 'listen' : 'speak'}
                          onChange={(e) =>
                            setListeners(
                              e.currentTarget.value === 'listen'
                                ? [...listeners, id]
                                : listeners.filter((n) => n !== id),
                            )
                          }
                        >
                          <option value="speak">可发言</option>
                          <option value="listen">仅收听</option>
                        </select>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
            {kind === 'voice' && <p>仅收听的成员可以听语音、看直播，无法开麦、开播或向全房播放音效。</p>}
            {kind === 'voice' && c && <p>保存后，房内成员会退出语音，需要重新加入。</p>}
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="line">
          {c && !archive ? (
            <button type="button" className="dangerText" onClick={() => confirm(true)}>
              <Archive />
              归档
            </button>
          ) : (
            <button type="button" onClick={() => (archive ? confirm(false) : close())}>
              取消
            </button>
          )}
          <button
            type="submit"
            disabled={busy || (!archive && !name.trim())}
            className={archive ? 'destructive' : 'primary'}
          >
            {archive ? '确认归档' : c ? '保存更改' : '创建频道'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function BoardPanel({ session, close }: { session: Session; close: () => void }) {
  const board = session.voice.board
  const [preview, setPreview] = useState(session.voice.listenOnly)
  const [volume, setVolume] = useState(board.volume)
  const [playing, play] = useState(-1)
  const [error, fail] = useState('')
  async function hit(i: number) {
    fail('')
    try {
      if (preview) board.play(i)
      else await board.broadcast(i)
      play(i)
      window.setTimeout(() => play((active) => (active === i ? -1 : active)), 900)
    } catch (e) {
      fail(message(e))
    }
  }
  return (
    <Modal title="声音板" close={close}>
      <div className="choices">
        <button
          disabled={session.voice.listenOnly}
          aria-pressed={!preview}
          onClick={() => setPreview(false)}
        >
          <Users />
          全房播放
        </button>
        <button aria-pressed={preview} onClick={() => setPreview(true)}>
          <Headphones />
          自己试听
        </button>
      </div>
      <div className="padGrid">
        {pads.map(([name], i) => (
          <button key={name} className={playing === i ? 'sounding' : ''} onClick={() => void hit(i)}>
            <span>{['📣', '🏆', '🌀', '🫠', '🐈', '🪙', '💓', '🚀'][i]}</span>
            {name}
          </button>
        ))}
      </div>
      <p className="boardStatus">
        {error ||
          (preview ? (
            '只有你能听见。'
          ) : (
            <>
              <Radio size={15} /> 将在「{session.current?.name}」播放，无需开麦。
            </>
          ))}
      </p>
      <label className="line" htmlFor="board-volume">
        本机声音板音量 <b>{volume}%</b>
      </label>
      <input
        type="range"
        id="board-volume"
        min={0}
        max={100}
        value={volume}
        onChange={(e) => {
          board.output(session.voice.deaf, +e.target.value)
          setVolume(+e.target.value)
        }}
      />
      {(session.voice.deaf || volume === 0) && <p>本机已静音，其他成员仍能听到全房播放的音效。</p>}
    </Modal>
  )
}
