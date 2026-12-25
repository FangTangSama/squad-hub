import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import {
  AlertCircle,
  Archive,
  Cat,
  Check,
  Coins,
  Hash,
  Headphones,
  HeartPulse,
  LockKeyhole,
  Megaphone,
  Orbit,
  Pencil,
  Play,
  Radio,
  Rocket,
  Trash2,
  Trophy,
  Upload,
  Users,
  Volume2,
  X,
} from 'lucide-react'
import type { Session, Channel } from './session'
import { MemberAvatar } from './member-avatar'
import { Modal, Switch } from './options'
import { format, message } from './files'
import { pads, validateAudioFile, type CustomClip } from './board'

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
          listeners: listeners.filter(
            (n) => n !== session.profile.roles?.owner && (!restricted || members.includes(n)),
          ),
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

const padIcons = [Megaphone, Trophy, Orbit, AlertCircle, Cat, Coins, HeartPulse, Rocket]

export function BoardPanel({ session, close }: { session: Session; close: () => void }) {
  const board = session.voice.board
  const { profile } = session
  const [preview, setPreview] = useState(session.voice.listenOnly)
  const [volume, setVolume] = useState(board.volume)
  const [playing, play] = useState<string>('')
  const [error, fail] = useState('')
  const [clips, setClips] = useState<CustomClip[]>(board.clips)
  const [loadingClips, setLoadingClips] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [pendingFile, setPendingFile] = useState<File | null>(null)
  const [uploadName, setUploadName] = useState('')
  const [editingId, setEditingId] = useState('')
  const [editingName, setEditingName] = useState('')
  const [busyId, setBusyId] = useState('')
  const filePicker = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let active = true
    setLoadingClips(true)
    void board
      .loadClips()
      .then((list) => {
        if (active) setClips([...list])
      })
      .catch(() => {
        // Older servers without /api/soundboard simply show an empty custom list.
      })
      .finally(() => {
        if (active) setLoadingClips(false)
      })
    return () => {
      active = false
    }
  }, [board])

  async function hit(i: number) {
    fail('')
    try {
      if (preview) board.play(i)
      else await board.broadcast(i)
      const token = 'builtin:' + i
      play(token)
      window.setTimeout(() => play((active) => (active === token ? '' : active)), 900)
    } catch (e) {
      fail(message(e))
    }
  }

  async function hitCustom(clip: CustomClip, forcePreview = false) {
    fail('')
    try {
      if (preview || forcePreview) await board.previewCustom(clip)
      else await board.broadcastCustom(clip)
      const token = 'custom:' + clip.id
      play(token)
      window.setTimeout(() => play((active) => (active === token ? '' : active)), 900)
    } catch (e) {
      fail(message(e))
    }
  }

  async function pickFile(file: File) {
    fail('')
    try {
      await validateAudioFile(file)
      const base = file.name.replace(/\.[^.]+$/, '').trim().slice(0, 24) || '自定义音效'
      setPendingFile(file)
      setUploadName(base)
    } catch (e) {
      fail(message(e))
    }
  }

  async function submitUpload(e: FormEvent) {
    e.preventDefault()
    if (!pendingFile || uploading || !uploadName.trim()) return
    setUploading(true)
    fail('')
    try {
      await board.uploadClip(pendingFile, uploadName.trim())
      setClips([...board.clips])
      setPendingFile(null)
      setUploadName('')
    } catch (e) {
      fail(message(e))
    } finally {
      setUploading(false)
    }
  }

  async function saveRename(clip: CustomClip) {
    const next = editingName.trim()
    if (!next || busyId) return
    setBusyId(clip.id)
    fail('')
    try {
      await board.renameClip(clip.id, next, clip.boardName)
      setClips([...board.clips])
      setEditingId('')
      setEditingName('')
    } catch (e) {
      fail(message(e))
    } finally {
      setBusyId('')
    }
  }

  async function removeClip(clip: CustomClip) {
    if (busyId) return
    setBusyId(clip.id)
    fail('')
    try {
      await board.deleteClip(clip.id)
      setClips([...board.clips])
    } catch (e) {
      fail(message(e))
    } finally {
      setBusyId('')
    }
  }

  const canManage = (clip: CustomClip) =>
    clip.createdBy === profile.user || profile.owner || !!profile.roles?.admin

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
        {pads.map(([name], i) => {
          const Icon = padIcons[i]
          return (
            <button
              key={name}
              className={'staggerItem' + (playing === 'builtin:' + i ? ' sounding' : '')}
              style={{ '--i': i } as CSSProperties}
              onClick={() => void hit(i)}
            >
              <span className="padIcon" aria-hidden>
                <Icon size={18} strokeWidth={1.75} />
              </span>
              {name}
            </button>
          )
        })}
      </div>

      <div className="customBoard">
        <div className="line customBoardHead">
          <h4>自定义音效</h4>
          <button
            type="button"
            className="uploadBtn"
            disabled={uploading}
            onClick={() => filePicker.current?.click()}
          >
            <Upload size={14} />
            上传音频
          </button>
          <input
            ref={filePicker}
            type="file"
            hidden
            accept=".mp3,.ogg,.wav,.webm,audio/mpeg,audio/ogg,audio/wav,audio/webm"
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void pickFile(file)
            }}
          />
        </div>
        {pendingFile && (
          <form className="uploadForm" onSubmit={submitUpload}>
            <input
              aria-label="自定义音效名称"
              maxLength={24}
              value={uploadName}
              disabled={uploading}
              placeholder="输入音效名称"
              onChange={(e) => setUploadName(e.currentTarget.value)}
            />
            <button type="submit" className="primary" disabled={uploading || !uploadName.trim()}>
              {uploading ? '上传中…' : '确认上传'}
            </button>
            <button
              type="button"
              className="icon"
              aria-label="取消上传"
              disabled={uploading}
              onClick={() => {
                setPendingFile(null)
                setUploadName('')
              }}
            >
              <X />
            </button>
          </form>
        )}
        {loadingClips && clips.length === 0 ? (
          <p className="customEmpty">正在加载自定义音效…</p>
        ) : clips.length === 0 ? (
          <p className="customEmpty">支持 .mp3 / .ogg / .wav / .webm，不超过 512 KiB、5.5 秒。</p>
        ) : (
          <div className="customClipList">
            {clips.map((clip, i) => {
              const isEditing = editingId === clip.id
              const active = playing === 'custom:' + clip.id
              return (
                <div
                  key={clip.id}
                  className={'customClipRow staggerItem' + (active ? ' sounding' : '')}
                  style={{ '--i': i } as CSSProperties}
                >
                  {isEditing ? (
                    <div className="customClipEdit">
                      <input
                        aria-label="重命名音效"
                        maxLength={24}
                        value={editingName}
                        disabled={busyId === clip.id}
                        onChange={(e) => setEditingName(e.currentTarget.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void saveRename(clip)
                          if (e.key === 'Escape') setEditingId('')
                        }}
                      />
                      <button
                        type="button"
                        className="icon"
                        aria-label="保存名称"
                        disabled={busyId === clip.id || !editingName.trim()}
                        onClick={() => void saveRename(clip)}
                      >
                        <Check />
                      </button>
                      <button
                        type="button"
                        className="icon"
                        aria-label="取消重命名"
                        onClick={() => setEditingId('')}
                      >
                        <X />
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="customClipPlay"
                        disabled={busyId === clip.id}
                        onClick={() => void hitCustom(clip)}
                        title={preview ? '试听「' + clip.name + '」' : '全房播放「' + clip.name + '」'}
                      >
                        <b>{clip.name}</b>
                        <small>
                          {session.memberLabel(clip.createdBy)} · {format(clip.size)}
                        </small>
                      </button>
                      <button
                        type="button"
                        className="icon"
                        aria-label={'试听 ' + clip.name}
                        title="本地试听"
                        disabled={busyId === clip.id}
                        onClick={() => void hitCustom(clip, true)}
                      >
                        <Play />
                      </button>
                      {canManage(clip) && (
                        <>
                          <button
                            type="button"
                            className="icon"
                            aria-label={'重命名 ' + clip.name}
                            title="重命名"
                            disabled={busyId === clip.id}
                            onClick={() => {
                              setEditingId(clip.id)
                              setEditingName(clip.name)
                            }}
                          >
                            <Pencil />
                          </button>
                          <button
                            type="button"
                            className="icon dangerText"
                            aria-label={'删除 ' + clip.name}
                            title="删除"
                            disabled={busyId === clip.id}
                            onClick={() => void removeClip(clip)}
                          >
                            <Trash2 />
                          </button>
                        </>
                      )}
                    </>
                  )}
                </div>
              )
            })}
          </div>
        )}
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
