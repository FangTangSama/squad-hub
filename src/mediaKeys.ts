function safeSegment(value: string, fallback: string, maxChars = 36) {
  const cleaned = Array.from(
    value
      .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_')
      .replace(/\.\.+/g, '_')
      .replace(/^[\s.]+|[\s.]+$/g, ''),
  )
    .slice(0, maxChars)
    .join('')
    .replace(/^[\s.]+|[\s.]+$/g, '')
  if (!cleaned || /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i.test(cleaned)) {
    return fallback
  }
  return cleaned
}

export function mediaCacheFolder(channel: { name: string; direct?: string }) {
  return channel.direct
    ? safeSegment('私聊 - ' + channel.direct, '私聊')
    : safeSegment('频道 - ' + channel.name, '频道')
}

// Category names are for people, never for identity. The complete origin and
// message path distinguish separate hubs and DMs, even when labels collide.
export async function mediaKeys(
  origin: string,
  viewer: string,
  path: string,
  created: number,
  folder: string,
  media: { name: string; size: number; mime: string },
) {
  const identity = [origin, viewer, path, created, media.name, media.size, media.mime]
  const bytes = new TextEncoder().encode(JSON.stringify(identity))
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const id = Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')
  // Keep both path segments within the native 96 character / 160 byte limits.
  const suffix = Array.from(media.name).slice(-21).join('')
  const file = safeSegment(suffix, 'file', 21)
  return {
    media: safeSegment(folder, '频道') + '/v2_' + id + '_' + file,
    poster: '_posters/v2_' + id + '.jpg',
  }
}
