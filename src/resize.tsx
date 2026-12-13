import { useState } from 'react'

// Panel widths the person dragged to. Purely visual, kept per device.
const read = (key: string) => {
  try {
    const n = Number(localStorage.getItem(key))
    return n > 0 ? n : 0
  } catch {
    return 0
  }
}
const write = (key: string, n: number) => {
  try {
    if (n > 0) localStorage.setItem(key, String(Math.round(n)))
    else localStorage.removeItem(key)
  } catch {}
}

export function useWidth(key: string) {
  const [width, setWidth] = useState(() => read(key))
  const set = (n: number, keep = true) => {
    setWidth(n)
    if (keep) write(key, n)
  }
  return [width, set] as const
}

// A vertical drag handle. Width is measured from the left edge of `box`.
export function Splitter({
  label,
  className,
  width,
  min,
  max,
  box,
  set,
}: {
  label: string
  className: string
  width: number
  min: number
  max: (box: DOMRect) => number
  box: (handle: HTMLElement) => HTMLElement | null
  set: (n: number, keep?: boolean) => void
}) {
  const clamp = (n: number, rect: DOMRect) => Math.round(Math.max(min, Math.min(max(rect), n)))
  const measure = (el: HTMLElement) => box(el)?.getBoundingClientRect()
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      title={label + '，双击恢复默认'}
      tabIndex={0}
      className={'splitter ' + className}
      onPointerDown={(e) => {
        if (e.button) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        document.documentElement.classList.add('resizing')
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
        const rect = measure(e.currentTarget)
        if (rect) set(clamp(e.clientX - rect.left, rect), false)
      }}
      onPointerUp={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
        e.currentTarget.releasePointerCapture(e.pointerId)
        document.documentElement.classList.remove('resizing')
        const rect = measure(e.currentTarget)
        if (rect) set(clamp(e.clientX - rect.left, rect))
      }}
      onLostPointerCapture={() => document.documentElement.classList.remove('resizing')}
      onDoubleClick={() => set(0)}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
        e.preventDefault()
        e.stopPropagation()
        const rect = measure(e.currentTarget)
        if (!rect) return
        const now = width || e.currentTarget.getBoundingClientRect().left - rect.left
        set(clamp(now + (e.key === 'ArrowLeft' ? -24 : 24), rect))
      }}
    />
  )
}
