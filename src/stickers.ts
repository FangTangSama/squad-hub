// Only files constructed from the compressed library can take the sticker upload path.
const drafts = new WeakSet<File>()
export function stickerFile(item: Sticker) {
  const file = new File([item.image], item.name + '.png', { type: 'image/png' })
  drafts.add(file)
  return file
}
export function isSticker(file: File) {
  return drafts.has(file)
}
export type Sticker = { id: string; name: string; image: Blob }
const invalid = '请选择静态 PNG、JPEG 或 WebP 图片'
const animated = '暂不支持动图，请用普通附件发送'
function dimensions(bytes: Uint8Array): [number, number, string] {
  const v = new DataView(bytes.buffer)
  const tag = (i: number) => String.fromCharCode(...bytes.subarray(i, i + 4))
  if (tag(0).startsWith('GIF')) throw Error(animated)
  if (bytes.length < 24) throw Error(invalid)
  if (v.getUint32(0) === 0x89504e47 && v.getUint32(4) === 0x0d0a1a0a && tag(12) === 'IHDR') {
    for (let i = 8; i + 12 <= bytes.length; i += 12 + v.getUint32(i)) {
      if (['acTL', 'fcTL', 'fdAT'].includes(tag(i + 4))) throw Error(animated)
    }
    return [v.getUint32(16), v.getUint32(20), 'image/png']
  }
  if (v.getUint16(0) === 0xffd8) {
    let i = 2
    while (i + 9 < bytes.length && bytes[i] === 255) {
      while (bytes[i] === 255) i++
      const type = bytes[i++]
      if (i + 7 > bytes.length || type === 0xda || type === 0xd9) break
      const n = v.getUint16(i)
      if (n < 2 || i + n > bytes.length) break
      if ([0xc0, 0xc1, 0xc2].includes(type)) return [v.getUint16(i + 5), v.getUint16(i + 3), 'image/jpeg']
      i += n
    }
  }
  if (tag(0) === 'RIFF' && tag(8) === 'WEBP') {
    let size: [number, number, string] | undefined
    for (let i = 12; i + 8 <= bytes.length;) {
      const chunk = tag(i),
        n = v.getUint32(i + 4, true),
        p = i + 8
      if (p + n > bytes.length) throw Error(invalid)
      if (chunk === 'ANIM' || chunk === 'ANMF' || (chunk === 'VP8X' && bytes[p] & 2)) throw Error(animated)
      if (chunk === 'VP8X' && n >= 10)
        checkSize(1 + (v.getUint32(p + 4, true) & 0xffffff), 1 + (v.getUint32(p + 6, true) >>> 8))
      if (chunk === 'VP8 ' && n >= 10)
        size = [v.getUint16(p + 6, true) & 16383, v.getUint16(p + 8, true) & 16383, 'image/webp']
      if (chunk === 'VP8L' && n >= 5) {
        const bits = v.getUint32(p + 1, true)
        size = [1 + (bits & 16383), 1 + ((bits >>> 14) & 16383), 'image/webp']
      }
      if (size) checkSize(size[0], size[1])
      i = p + n + (n % 2)
    }
    if (size) return size
  }
  throw Error(invalid)
}
function checkSize(w: number, h: number) {
  if (!w || !h || w > 8192 || h > 8192 || w * h > 12000000)
    throw Error('图片尺寸无效或超过 1200 万像素 / 单边 8192')
}
export async function compress(file: File) {
  if (!file.size || file.size > 8 * 1024 * 1024) throw Error('请选择 8 MiB 以内的图片')
  const [w, h, type] = dimensions(new Uint8Array(await file.arrayBuffer()))
  checkSize(w, h)
  const bitmap = await createImageBitmap(file.slice(0, file.size, type)).catch(() => {
    throw Error(invalid)
  })
  try {
    checkSize(bitmap.width, bitmap.height)
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) throw Error('无法压缩图片')
    for (const max of [320, 256, 192, 160]) {
      const ratio = Math.min(1, max / Math.max(bitmap.width, bitmap.height))
      canvas.width = Math.max(1, Math.round(ratio * bitmap.width))
      canvas.height = Math.max(1, Math.round(ratio * bitmap.height))
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'))
      if (blob && blob.size > 0 && blob.size <= 160 * 1024) return blob
    }
    throw Error('无法压缩至 160 KiB，请换一张图片')
  } finally {
    bitmap.close()
  }
}

// Serialize edits across tabs, including the per-account collection bound.
export function library(scope: string, change?: (items: Sticker[]) => Sticker[]) {
  return new Promise<Sticker[]>((resolve, reject) => {
    const req = indexedDB.open('squad-local-stickers', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('collections')
    req.onerror = () => reject(Error('无法打开本机收藏'))
    req.onsuccess = () => {
      const db = req.result
      const tx = db.transaction('collections', change ? 'readwrite' : 'readonly')
      const store = tx.objectStore('collections')
      const get = store.get(scope)
      let items: Sticker[] = []
      get.onsuccess = () => {
        try {
          items = get.result ?? []
          if (change) {
            items = change(items)
            if (items.length > 48) throw Error('每个账号最多收藏 48 张表情')
            store.put(items, scope)
          }
        } catch (e) {
          reject(e)
          tx.abort()
        }
      }
      tx.oncomplete = () => resolve(items)
      tx.onabort = () => reject(Error('本机收藏操作失败，请检查存储空间'))
      db.close()
    }
  })
}
