export type Fragment = { text: string; href?: string; mention?: string }
export type Mention = { user: string; pos: number }

export function mentionQuery(text: string, caret: number, names: string[]) {
  const prefix = text.slice(0, caret)
  const start = prefix.lastIndexOf('@')
  if (start < 0 || (start && !/[\s，。！？、；：（）【】「」“”‘’([{]/u.test(prefix[start - 1]))) return
  const query = prefix.slice(start + 1).toLowerCase()
  const choices = names.filter((name) => name.toLowerCase().includes(query))
  if (choices.length) return { start, choices }
}

export function messageParts(text: string, mentions?: Mention[]) {
  if (!mentions?.length) return fragments(text)
  const parts: Fragment[] = []
  const chars = Array.from(text)
  let from = 0
  for (const { user, pos } of mentions) {
    const label = '@' + user
    const end = pos + Array.from(label).length
    if (pos < from || chars.slice(pos, end).join('') !== label) continue
    parts.push(...fragments(chars.slice(from, pos).join('')), { text: label, mention: user })
    from = end
  }
  return parts.concat(fragments(chars.slice(from).join('')))
}

// Preserve exactly what the author typed, including punctuation outside links.
export function fragments(text: string): Fragment[] {
  const parts: Fragment[] = []
  let start = 0
  for (const match of text.matchAll(
    /(?<![a-z0-9_@])(?:https?:\/\/|www\.)[^\s<>"\x00-\x1f\\，。？！；：、【】（）「」“”‘’]+/gi,
  )) {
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
