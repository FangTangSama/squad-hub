export type Fragment = { text: string; href?: string }

// Preserve exactly what the author typed, including punctuation outside links.
export function fragments(text: string): Fragment[] {
  const parts: Fragment[] = []
  let start = 0
  for (const match of text.matchAll(/(?<![a-z0-9_@])(?:https?:\/\/|www\.)[^\s<>"\x00-\x1f\\，。？！；：、【】（）「」“”‘’]+/gi)) {
    let raw = match[0].replace(/[.,;:!?'…]+$/u, '')
    while (raw.endsWith(')') && raw.split(')').length > raw.split('(').length) raw = raw.slice(0, -1)
    const value = /^www\./i.test(raw) ? 'https://' + raw : raw
    if (!URL.canParse(value)) continue
    const url = new URL(value)
    if (url.username || url.password || !url.hostname) continue
    if (start < match.index) parts.push({ text: text.slice(start, match.index) })
    parts.push({ text: raw, href: url.href })
    start = match.index + raw.length
  }
  if (start < text.length) parts.push({ text: text.slice(start) })
  return parts
}
