import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import {
  ArrowDown,
  Check,
  Hash,
  LockKeyhole,
  Pencil,
  Paperclip,
  Reply,
  SendHorizontal,
  SmilePlus,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { StickerPicker } from './sticker-picker'
import { isSticker } from './stickers'
import { HistorySearch } from './history-search'
import { MemberAvatar } from './member-avatar'
import { invoke } from '@tauri-apps/api/core'
import { windows } from './audio'
import { mentionQuery, messageParts, type Mention } from './chatText'
import {
  ChatMedia,
  Preview,
  captureVideoPoster,
  mediaAccept,
  mediaError,
  type Attachment,
} from './chatMedia'
import { mediaCacheFolder } from './mediaKeys'
import type { Session, Channel } from './session'
import { message } from './files'

type Entry = {
  mentions?: Mention[]
  media?: Attachment
  id: number
  user: string
  text: string
  created: number
  edited: number
  reply: number
  parentText: string
  parentUser: string
  reactions: { user: string; emoji: string }[]
}
type History = { messages: Entry[]; more: boolean }
const reactions = ['👍', '❤️', '😂', '🔥', '👀', '✅']
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
const date = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' })

export function Chat({ session, channel: c }: { session: Session; channel: Channel }) {
  const { api, profile } = session
  const [data, setData] = useState<History>()
  const [pages, page] = useState<number[]>([])
  const [editText, write] = useState('')
  const [editing, edit] = useState<Entry>()
  const text = editing ? editText : (session.drafts.get(c.id) ?? '')
  const file = editing ? undefined : session.mediaDrafts.get(c.id)
  const upload = session.uploads.get(c.id)
  const picker = useRef<HTMLInputElement>(null)
  const [preview, ready] = useState<File>()
  const [, redraw] = useReducer((n) => n + 1, 0)
  const [revision, replacePreview] = useReducer((n) => n + 1, 0)
  const [reply, quote] = useState<Entry>()
  const [menu, react] = useState<number>()
  const [remove, confirm] = useState<number>()
  const [error, fail] = useState('')
  const [loading, load] = useState(true)
  const [pending, working] = useState(false)
  const [outgoing, showOutgoing] = useState<{ text: string; after: number }>()
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const busy = pending || !!upload
  const [retry, refresh] = useState(0)
  const [bottom, setBottom] = useState(true)
  const area = useRef<HTMLTextAreaElement>(null)
  const insertion = useRef<number | null>(null)
  useLayoutEffect(() => {
    const position = insertion.current
    if (position === null) return
    insertion.current = null
    area.current?.focus()
    area.current?.setSelectionRange(position, position)
  })
  const [caret, setCaret] = useState(-1)
  const [choice, select] = useState(0)
  const query = !busy && caret >= 0 ? mentionQuery(text, caret, c.mentionable ?? []) : undefined
  const active = query && choice < query.choices.length ? choice : 0
  const options = useRef<HTMLDivElement>(null)
  const [focusId,highlight]=useState<number>()
  function locate(id:number){
    if (!data?.messages.some(m=>m.id===id)) {
      if (before===id+1) { fail('原消息已删除或不可用'); return }
      navigate([id+1])
    }
    follow.current=false
    setJump(id)
  }
  const [jump, setJump] = useState<number>()
  const [alertId, notify] = useState(session.mentioned(c) ? c.lastMention : undefined)
  useEffect(() => {
    if (session.mentioned(c)) notify(c.lastMention)
    else if (!c.lastMention || c.lastMention !== alertId) notify(undefined)
  }, [session, c.lastMention])
  useLayoutEffect(() => {
    options.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [active, caret])
  const box = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const path = '/' + c.id + '/messages'
  const before = pages.at(-1)
  const count = Array.from(text).length
  const canSend = !busy && count <= 2000 && (file ? preview === file : !!text.trim() || !!editing?.media)
  function followLatest() {
    if (follow.current && box.current) box.current.scrollTop = box.current.scrollHeight
  }
  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(14000)])
    load(true)
    api
      .json<History>(path + (before ? '?before=' + before : ''), 'GET', undefined, signal)
      .then((result) => {
        if (!controller.signal.aborted) {
          setData(result)
          load(false)
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          fail(message(e))
          load(false)
        }
      })
    return () => controller.abort()
  }, [api, path, c.change, before, retry])
  useLayoutEffect(() => {
    if (!box.current || !data) return
    if (jump && !data.messages.some(m=>m.id===jump)) {
      fail('原消息已删除或不可用')
      setJump(undefined)
      return
    }
    if (jump) {
      highlight(jump)
      box.current.querySelector('[data-message="' + jump + '"]')?.scrollIntoView({ block: 'center' })
      setJump(undefined)
      return
    }
    followLatest()
    if (!box.current.scrollHeight || box.current.scrollHeight <= box.current.clientHeight + 40) {
      follow.current = true
      setBottom(true)
    }
  }, [data, file, preview, jump])
  useEffect(() => {
    const mark = () => {
      if (!before && bottom && data && document.visibilityState === 'visible')
        session.mark(c.id, data.messages.at(-1)?.id ?? 0)
    }
    mark()
    document.addEventListener('visibilitychange', mark)
    return () => document.removeEventListener('visibilitychange', mark)
  }, [session, c.id, data, bottom, before])
  function navigate(next: number[]) {
    setJump(undefined)
    highlight(undefined)
    react(undefined)
    confirm(undefined)
    setData(undefined)
    follow.current = true
    setBottom(true)
    page(next)
  }
  function change(value: string) {
    if (editing) write(value)
    else {
      session.drafts.set(c.id, value)
      redraw()
    }
  }
  function trackCaret(input: HTMLTextAreaElement) {
    select(0)
    setCaret(input.selectionStart === input.selectionEnd ? input.selectionStart : -1)
  }
  function insertMention(name: string) {
    if (!query) return
    const head = text.slice(0, query.start) + '@' + name + ' '
    insertion.current = head.length
    change(head + text.slice(caret))
    setCaret(-1)
  }
  function attach(next?: File) {
    if (busy || editing) return
    const problem = next && mediaError(next)
    fail(problem || '')
    if (problem) return
    if (next) session.mediaDrafts.set(c.id, next)
    else session.mediaDrafts.delete(c.id)
    ready(undefined)
    replacePreview()
    area.current?.focus()
  }
  function cancel() {
    setCaret(-1)
    edit(undefined)
    quote(undefined)
  }
  async function action(tail: string, method: string, body?: object, attachment?: File) {
    if (busy || session.closed || session.uploads.has(c.id)) return false
    working(true)
    fail('')
    try {
      if (attachment) {
        const controller = new AbortController()
        session.uploads.set(c.id, controller)
        try {
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(600000)])
          // Claim the upload before decoding. Repeated Enter and channel switches
          // must not start another upload while the video poster is being made.
          const { poster, duration } = await captureVideoPoster(attachment, signal)
          signal.throwIfAborted()
          const form = new FormData()
          form.append('message', JSON.stringify({ ...body, duration, sticker: isSticker(attachment) || undefined }))
          form.append('file', attachment)
          if (poster) form.append('poster', poster, 'poster.jpg')
          const response = await api.request('/api/channels' + path + '/media', 'POST', {}, form, signal)
          await response.json()
        } catch (e) {
          if (controller.signal.aborted) throw Error('上传已取消')
          throw e
        } finally {
          session.uploads.delete(c.id)
        }
      } else await api.json(path + tail, method, body)
      confirm(undefined)
      react(undefined)
      refresh((n) => n + 1)
      return true
    } catch (e) {
      fail(message(e))
      return false
    } finally {
      working(false)
    }
  }
  async function submit() {
    if (!canSend) return
    setCaret(-1)
    if (c.direct && !editing && !file && !before) {
      showOutgoing({ text: text.trim(), after: data?.messages.at(-1)?.id ?? 0 })
      requestAnimationFrame(followLatest)
    }
    const ok = editing
      ? await action('/' + editing.id, 'PATCH', { text })
      : await action('', 'POST', { text, reply: reply?.id }, file)
    showOutgoing(undefined)
    if (ok) {
      if (!editing) {
        if (pages.length) navigate([])
        follow.current = true
        setBottom(true)
        if (session.drafts.get(c.id) === text) session.drafts.delete(c.id)
        if (session.mediaDrafts.get(c.id) === file) session.mediaDrafts.delete(c.id)
        ready(undefined)
      }
      cancel()
      requestAnimationFrame(() => area.current?.focus())
    }
    if (file) session.refresh()
  }
  const list = data?.messages ?? []
  const isFileDrag = (dt: DataTransfer) =>
    dt.types.includes('Files') && !dt.types.includes('application/x-hubspace-member')
  return (
    <div
      className={'chat' + (dragging ? ' dragging' : '')}
      onDragEnter={(e) => {
        if (!isFileDrag(e.dataTransfer)) return
        e.preventDefault()
        dragDepth.current++
        setDragging(true)
      }}
      onDragOver={(e) => {
        if (!isFileDrag(e.dataTransfer)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
      }}
      onDragLeave={(e) => {
        if (!isFileDrag(e.dataTransfer)) return
        dragDepth.current = Math.max(0, dragDepth.current - 1)
        if (dragDepth.current === 0) setDragging(false)
      }}
      onDrop={(e) => {
        if (!isFileDrag(e.dataTransfer)) return
        e.preventDefault()
        dragDepth.current = 0
        setDragging(false)
        const files = e.dataTransfer.files
        if (!files.length) return
        if (editing) fail('编辑消息时只能改文字')
        else if (files.length > 1) fail('每条消息可附一个文件')
        else attach(files[0])
      }}
    >
      <HistorySearch session={session} path={path} revision={c.change} locate={locate}/>
      {dragging && (
        <div className="chatDropOverlay" aria-hidden>
          <Upload />
          <b>松开即可添加到聊天附件</b>
          <span>支持图片和视频</span>
        </div>
      )}
      {alertId && (
        <button
          className="mentionNotice"
          onClick={() => {
            follow.current = false
            setJump(alertId)
            if (!list.some((m) => m.id === alertId)) navigate([alertId + 1])
            notify(undefined)
          }}
        >
          有人 @ 了你 · 查看消息
        </button>
      )}
      <div
        ref={box}
        className="timeline"
        aria-label="消息列表"
        onScroll={(e) => {
          const el = e.currentTarget
          follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 60
          setBottom(follow.current)
        }}
      >
        {data && !data.more && (
          <div className="chatIntro">
            <div>{c.private ? <LockKeyhole /> : <Hash />}</div>
            <h3>{c.direct ? session.memberLabel(c.direct) : c.name}</h3>
            <p>
              {c.direct ? '只有你和对方能在应用里查看此私聊。消息未端到端加密。' : c.private
                ? '只有获准加入的成员能看到这个频道的消息。'
                : '这里是频道的起点，和小队打个招呼吧。'}
            </p>
          </div>
        )}
        {data?.more && (
          <button className="history" onClick={() => navigate([...pages, list[0].id])}>
            查看更早的消息
          </button>
        )}
        {!data && loading && <p className="history">正在读取聊天记录…</p>}
        {list.map((m, i) => {
          const prev = list[i - 1],
            day = date.format(m.created)
          const divider = !prev || date.format(prev.created) !== day
          const mine = m.user === profile.user
          const mentioned = m.mentions?.some((hit) => hit.user === profile.user)
          const group = !divider && !m.reply && prev.user === m.user && m.created - prev.created < 180000
          return (
            <div key={m.id}>
              {divider && <div className="day">{day}</div>}
              <article
                data-message={m.id}
                className={
                  'post' + (focusId===m.id?' located':'') +
                  (mentioned ? ' mentioned' : '') +
                  (group ? ' grouped' : '') +
                  (menu === m.id || remove === m.id ? ' active' : '')
                }
              >
                {!group ? (
                  <MemberAvatar session={session} id={m.user} />
                ) : (
                  <time>{clock.format(m.created)}</time>
                )}
                <div className="postContent">
                  {!!m.reply && (
                    <button className="quote" disabled={!m.parentUser} title="查看原消息" onClick={()=>locate(m.reply)}>
                      <Reply />
                      {m.parentUser ? (
                        <>
                          <b>{session.memberLabel(m.parentUser)}</b>
                          {m.parentText}
                        </>
                      ) : (
                        '原消息已删除'
                      )}
                    </button>
                  )}
                  {!group && (
                    <div className="postTitle">
                      <b>{session.memberLabel(m.user)}</b>
                      {mine && <small>我</small>}
                      <time title={new Date(m.created).toLocaleString()}>{clock.format(m.created)}</time>
                    </div>
                  )}
                  <div className="postText">
                    {messageParts(m.text, m.mentions).map(({ text, href, mention }, index) =>
                      mention ? (
                        <mark key={index} className={mention === profile.user ? 'mine' : ''}>
                          {text}
                        </mark>
                      ) : href ? (
                        <a
                          key={index}
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => {
                            if (!windows) return
                            e.preventDefault()
                            void invoke('open_chat_link', { address: href }).catch((e) => fail(message(e)))
                          }}
                        >
                          {text}
                        </a>
                      ) : (
                        text
                      ),
                    )}
                    {!!m.edited && <small>已编辑</small>}
                  </div>
                  {m.media && (
                    <ChatMedia
                      api={api}
                      path={path + '/' + m.id}
                      media={m.media}
                      resize={followLatest}
                      allowSave={!!c.direct}
                      cacheFolder={mediaCacheFolder(c)}
                      viewer={profile.user}
                      created={m.created}
                      key={JSON.stringify([api.base, profile.user, c.id, m.id, m.created])}
                    />
                  )}
                  {m.reactions.length > 0 && (
                    <div className="reactionRow">
                      {reactions.map((emoji) => {
                        const names = m.reactions.filter((r) => r.emoji === emoji).map((r) => r.user)
                        return names.length ? (
                          <button
                            key={emoji}
                            title={names.join('、')}
                            aria-pressed={names.includes(profile.user)}
                            onClick={() => void action('/' + m.id + '/react', 'POST', { emoji })}
                          >
                            {emoji} {names.length}
                          </button>
                        ) : null
                      })}
                    </div>
                  )}
                  {menu === m.id && (
                    <div className="emojiList">
                      {reactions.map((emoji) => (
                        <button
                          key={emoji}
                          onClick={() => void action('/' + m.id + '/react', 'POST', { emoji })}
                        >
                          {emoji}
                        </button>
                      ))}
                    </div>
                  )}
                  {remove === m.id && (
                    <div className="confirmDelete">
                      确定删除这条消息？
                      <button onClick={() => confirm(undefined)}>取消</button>
                      <button className="dangerText" onClick={() => void action('/' + m.id, 'DELETE')}>
                        确认删除
                      </button>
                    </div>
                  )}
                </div>
                <div className="postTools">
                  <button title="添加回应" onClick={() => react(menu === m.id ? undefined : m.id)}>
                    <SmilePlus />
                  </button>
                  <button
                    title="回复"
                    disabled={busy}
                    onClick={() => {
                      cancel()
                      quote(m)
                      area.current?.focus()
                    }}
                  >
                    <Reply />
                  </button>
                  {mine && (
                    <button
                      title="编辑消息"
                      disabled={busy}
                      onClick={() => {
                        quote(undefined)
                        edit(m)
                        write(m.text)
                        area.current?.focus()
                      }}
                    >
                      <Pencil />
                    </button>
                  )}
                  {(mine || (!c.direct && (profile.owner || profile.roles?.admin))) && (
                    <button title="删除消息" onClick={() => confirm(m.id)}>
                      <Trash2 />
                    </button>
                  )}
                </div>
              </article>
            </div>
          )
        })}
        {pages.length > 0 && (
          <button className="history" onClick={() => navigate(pages.slice(0, -1))}>
            查看更新的消息
          </button>
        )}
        {outgoing && !list.some(m => m.id > outgoing.after && m.user === profile.user && m.text === outgoing.text) &&
          <div className="directPending" role="status"><span>{outgoing.text}</span><small>正在发送私聊…</small></div>}
      </div>
      {(!!before || !bottom) && (
        <button
          className="toLatest"
          onClick={() => {
            follow.current = true
            setBottom(true)
            if (before) navigate([])
            else if (box.current) box.current.scrollTop = box.current.scrollHeight
          }}
        >
          <ArrowDown />
          回到最新
        </button>
      )}
      {error && (
        <div className="chatError" role="alert">
          {error}
          <button
            onClick={() => {
              fail('')
              refresh((n) => n + 1)
            }}
          >
            刷新
          </button>
        </div>
      )}
      <div className="compose">
        {query && (
          <div
            className="mentionOptions"
            ref={options}
            role="listbox"
            id="mention-options"
            aria-label="提及频道成员"
          >
            {query.choices.map((name, i) => (
              <button
                type="button"
                tabIndex={-1}
                role="option"
                id={'mention-' + i}
                aria-selected={i === active}
                key={name}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insertMention(name)}
              >
                <MemberAvatar session={session} id={name} />
                <span>{session.memberLabel(name)}</span>
              </button>
            ))}
          </div>
        )}
        {file && (
          <Preview
            key={revision}
            file={file}
            ready={ready}
            uploading={!!upload}
            remove={() => (upload ? upload.abort() : attach())}
          />
        )}
        {(reply || editing) && (
          <div className="composeHint">
            <span>
              {editing ? '正在编辑消息' : '回复 ' + reply!.user + ' · ' + (reply!.text || reply!.media?.name)}
            </span>
            <button className="icon" aria-label="取消编辑或回复" disabled={busy} onClick={cancel}>
              <X />
            </button>
          </div>
        )}
        <div className="composeLine">
          {!editing && (
            <>
              <input
                hidden
                type="file"
                ref={picker}
                accept={mediaAccept}
                aria-label="选择聊天附件"
                onChange={(e) => {
                  const selected = e.currentTarget.files?.[0]
                  if (selected) attach(selected)
                  e.currentTarget.value = ''
                }}
              />
              <button
                className="icon"
                title="添加图片或视频"
                disabled={busy}
                onClick={() => picker.current?.click()}
              >
                <Paperclip />
              </button>
              <StickerPicker scope={JSON.stringify([api.base,profile.user])} attach={attach} disabled={busy||!!file}/>
            </>
          )}
          <textarea
            ref={area}
            rows={1}
            aria-label="输入消息"
            aria-autocomplete="list"
            aria-controls={query ? 'mention-options' : undefined}
            aria-activedescendant={query ? 'mention-' + active : undefined}
            placeholder={'发消息到 #' + c.name}
            readOnly={busy}
            value={text}
            onPaste={(e) => {
              const files = e.clipboardData.files
              if (!files.length) return
              e.preventDefault()
              if (editing) fail('编辑消息时只能改文字')
              else if (files.length > 1) fail('每条消息可附一个文件')
              else attach(files[0])
            }}
            onChange={(e) => {
              change(e.currentTarget.value)
              trackCaret(e.currentTarget)
            }}
            onClick={(e) => trackCaret(e.currentTarget)}
            onKeyUp={(e) => {
              if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key))
                trackCaret(e.currentTarget)
            }}
            onBlur={() => setCaret(-1)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.currentTarget.selectionStart !== e.currentTarget.selectionEnd) setCaret(-1)
              if (
                query &&
                e.currentTarget.selectionStart === e.currentTarget.selectionEnd &&
                !e.shiftKey &&
                ['ArrowDown', 'ArrowUp', 'Tab', 'Enter', 'Escape'].includes(e.key)
              ) {
                e.preventDefault()
                const size = query.choices.length
                if (e.key === 'Escape') setCaret(-1)
                else if (e.key === 'ArrowDown') select((active + 1) % size)
                else if (e.key === 'ArrowUp') select((active + size - 1) % size)
                else insertMention(query.choices[active])
                return
              }
              if (e.key === 'Escape') cancel()
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void submit()
              }
            }}
          />
          <button
            className="icon"
            title={editing ? '保存编辑' : '发送消息'}
            disabled={!canSend}
            onClick={() => void submit()}
          >
            {editing ? <Check /> : <SendHorizontal />}
          </button>
        </div>
      </div>
      <small className={'composeHelp' + (count > 2000 ? ' dangerText' : '')}>
        {count > 1800 ? count + ' / 2000' : '拖拽或 Ctrl + V 粘贴图片视频 · Enter 发送 · Shift + Enter 换行'}
      </small>
    </div>
  )
}
