export const defaultGames = [
  'Overwatch.exe',
  'cs2.exe',
  'VALORANT-Win64-Shipping.exe',
  'League of Legends.exe',
]

export function parseGames(text: string) {
  const names = text
    .split(/[,，\n]/)
    .map((name) => name.trim())
    .filter(Boolean)
  const unique = new Map(names.map((name) => [name.toLowerCase(), name]))
  const list = [...unique.values()]
  if (
    !list.length ||
    list.length > 128 ||
    list.some(
      (name) => !/^[^/\\:*?"<>|\x00-\x1f]+\.exe$/i.test(name) || new TextEncoder().encode(name).length > 255,
    )
  )
    throw Error('请输入 1 至 128 个 .exe 文件名，不含路径或通配符')
  return list
}
