import { useEffect, useState, useRef } from 'react'
import { Sticker as Icon, X } from 'lucide-react'
import { compress, library, stickerFile, type Sticker } from './stickers'
import { useLocalURL } from './chatMedia'
import { message } from './files'

function Thumb({ item }: { item: Sticker }) {
  const url = useLocalURL(item.image)
  return <img src={url} alt={item.name} width="56" height="56" />
}
export function StickerPicker({
  scope,
  attach,
  disabled,
}: {
  scope: string
  attach: (f: File) => void
  disabled: boolean
}) {
  const [open, toggle] = useState(false)
  const [items, list] = useState<Sticker[]>([])
  const [draft, edit] = useState<Sticker>()
  const [busy, work] = useState(false)
  const [error, fail] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  async function perform(task: () => Promise<void>) {
    work(true)
    fail('')
    try {
      await task()
    } catch (e) {
      fail(message(e))
    } finally {
      work(false)
    }
  }
  useEffect(() => {
    if (open) void perform(async () => list(await library(scope)))
  }, [open, scope])
  function close() {
    toggle(false)
    edit(undefined)
    fail('')
  }
  function save(remove = false) {
    if (!draft) return
    const name = draft.name.trim()
    if (!remove && (!name || /[\\/\x00-\x1f<>:"|?*]/.test(name))) {
      fail('请输入有效的表情名称')
      return
    }
    void perform(async () => {
      list(
        await library(scope, (all) => {
          const rest = all.filter((x) => x.id !== draft.id)
          return remove ? rest : [{ ...draft, name }, ...rest]
        }),
      )
      edit(undefined)
    })
  }
  return (
    <>
      <button
        className="icon"
        title="本地表情包"
        aria-label="本地表情包"
        disabled={disabled || busy}
        onClick={() => (open ? close() : toggle(true))}
      >
        <Icon />
      </button>
      {open && (
        <section
          className="stickerPanel"
          aria-label="我的表情"
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !busy) close()
          }}
        >
          <header>
            <strong>本机收藏 · {items.length}/48</strong>
            <button disabled={busy} aria-label="关闭表情包" onClick={close}>
              <X />
            </button>
          </header>
          {busy ? (
            <p>正在处理…</p>
          ) : draft ? (
            <div>
              <Thumb item={draft} />
              <small>{Math.ceil(draft.image.size / 1024)} KiB · PNG</small>
              <input
                aria-label="表情名称"
                autoFocus
                maxLength={24}
                value={draft.name}
                onChange={(e) => edit({ ...draft, name: e.target.value })}
              />
              <button onClick={() => save()}>保存到本机</button>
              <button
                onClick={() => {
                  edit(undefined)
                  fail('')
                }}
              >
                取消
              </button>
              {items.some((i) => i.id === draft.id) && (
                <button className="dangerText" onClick={() => save(true)}>
                  删除收藏
                </button>
              )}
            </div>
          ) : (
            <>
              <small>仅保存在此设备。点击表情预览，发送时只上传压缩图。</small>
              <div className="stickerGrid">
                {items.map((i) => (
                  <div key={i.id}>
                    <button
                      disabled={disabled}
                      aria-label={'预览表情 ' + i.name}
                      onClick={() => {
                        attach(stickerFile(i))
                        close()
                      }}
                    >
                      <Thumb item={i} />
                    </button>
                    <button aria-label={'管理表情 ' + i.name} title="改名或删除" onClick={() => edit(i)}>
                      {i.name} ···
                    </button>
                  </div>
                ))}
              </div>
              <input
                ref={picker}
                hidden
                type="file"
                accept="image/png,image/jpeg,image/webp"
                aria-label="添加本地表情"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (f)
                    void perform(async () =>
                      edit({
                        id: crypto.randomUUID(),
                        name: f.name.replace(/\.[^.]+$/, '').slice(0, 24),
                        image: await compress(f),
                      }),
                    )
                }}
              />
              <button disabled={items.length >= 48} onClick={() => picker.current?.click()}>
                ＋ 添加静态图片
              </button>
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </section>
      )}
    </>
  )
}
