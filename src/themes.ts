import { useEffect, useState } from 'react'

// Purely visual: picks one of the token sets in theme.css. Stored per device.
export const themes = [
  {
    id: 'obsidian',
    name: 'Obsidian',
    label: '黑曜石',
    note: '中性石墨黑，克制精密',
    swatch: ['#0a0a0c', '#1a1a1e', '#ececef', '#3dd68c'],
  },
  {
    id: 'tactical',
    name: 'Tactical Studio',
    label: '精密音频台',
    note: '深炭灰与琥珀，LED 读数',
    swatch: ['#0b0b0a', '#1c1c1a', '#ffb224', '#5ee08f'],
  },
  {
    id: 'darkroom',
    name: 'Darkroom',
    label: '暗房',
    note: '低蓝光暖炭黑，胶片颗粒',
    swatch: ['#0e0a08', '#201813', '#e3693f', '#b3cf7a'],
  },
  {
    id: 'atelier',
    name: 'Atelier',
    label: '工作室',
    note: '暖纸白，衬线与陶土色',
    swatch: ['#ebe5db', '#ffffff', '#2a241f', '#a1512f'],
  },
  {
    id: 'signal',
    name: 'Signal',
    label: '信号',
    note: '纯黑与青柠，方正点阵',
    swatch: ['#000000', '#0f0f0f', '#d4ff3a', '#f2f2f2'],
  },
  {
    id: 'nebula',
    name: 'Nebula',
    label: '星港',
    note: '原版星空小队，保留插画',
    swatch: ['#0f1017', '#20212d', '#6d72f6', '#48d59a'],
  },
] as const

export type ThemeId = (typeof themes)[number]['id']
const key = 'squadhub.theme'
const fallback: ThemeId = 'obsidian'

function valid(value: unknown): value is ThemeId {
  return themes.some((t) => t.id === value)
}

export function withViewTransition(run: () => void) {
  if (typeof document === 'undefined') {
    run()
    return
  }
  const reduced =
    (typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) ||
    document.documentElement.classList.contains('reduce')
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { finished: Promise<void> }
  }
  if (reduced || typeof doc.startViewTransition !== 'function') {
    run()
    return
  }
  try {
    doc.startViewTransition(run)
  } catch {
    run()
  }
}

export function storedTheme(): ThemeId {
  try {
    const value = localStorage.getItem(key)
    if (valid(value)) return value
  } catch {
    // Storage can be unavailable in some embedded contexts; the default theme still works.
  }
  return fallback
}

export function applyTheme(id: ThemeId) {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.dataset.theme = id
  const meta = document.querySelector('meta[name="theme-color"]')
  const color = themes.find((t) => t.id === id)?.swatch[0]
  if (meta && color) meta.setAttribute('content', color)
  document.body?.style.setProperty('background', color ?? '')
}

export function saveTheme(id: ThemeId) {
  try {
    localStorage.setItem(key, id)
  } catch {
    // Not persisted, but still applied for this session.
  }
  withViewTransition(() => {
    applyTheme(id)
  })
  window.dispatchEvent(new CustomEvent('squadhub-theme', { detail: id }))
}

export function useTheme(): [ThemeId, (id: ThemeId) => void] {
  const [theme, setTheme] = useState<ThemeId>(storedTheme)
  useEffect(() => {
    const follow = (e: Event) => {
      const id = (e as CustomEvent).detail
      if (valid(id)) setTheme(id)
    }
    const sync = (e: StorageEvent) => {
      if (e.key !== key) return
      const id = storedTheme()
      applyTheme(id)
      setTheme(id)
    }
    window.addEventListener('squadhub-theme', follow)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener('squadhub-theme', follow)
      window.removeEventListener('storage', sync)
    }
  }, [])
  return [theme, saveTheme]
}

applyTheme(storedTheme())
