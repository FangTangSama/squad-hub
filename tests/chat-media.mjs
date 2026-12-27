import assert from 'node:assert/strict'

const button = (p, name) => p.getByRole('button', { name, exact: true })
const local = 'http://127.0.0.1:17460/'
const gif = Buffer.from(
  '47494638396101000100800000000000ffffff21ff0b4e45545343415045322e300301000000' +
    '21f904000a0000002c0000000001000100000202440100' +
    '21f904000a0000002c00000000010001000002024c01003b',
  'hex',
)

// The clipboard event carries a real PNG file. Leave the machine's clipboard untouched.
async function paste(composer) {
  await composer.focus()
  await composer.evaluate(async (area) => {
    const canvas = document.createElement('canvas')
    canvas.width = 360
    canvas.height = 180
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#3b426d'
    ctx.fillRect(0, 0, 360, 180)
    ctx.font = '24px sans-serif'
    ctx.fillStyle = 'white'
    ctx.fillText('SquadHub · 截图预览', 38, 100)
    const png = await new Promise((resolve) => canvas.toBlob(resolve))
    const data = new DataTransfer()
    data.items.add(new File([png], 'image.png', { type: 'image/png' }))
    if (
      area.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      )
    )
      throw Error('image paste was ignored')
  })
}

async function clip(page) {
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement('canvas')
    canvas.width = 160
    canvas.height = 90
    const ctx = canvas.getContext('2d')
    const stream = canvas.captureStream(15)
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' })
    const chunks = []
    recorder.ondataavailable = (e) => chunks.push(e.data)
    const done = new Promise((resolve) => (recorder.onstop = resolve))
    recorder.start()
    for (let i = 0; i < 16; i++) {
      ctx.fillStyle = i % 2 ? '#648' : '#468'
      ctx.fillRect(0, 0, 160, 90)
      await new Promise((resolve) => setTimeout(resolve, 80))
    }
    recorder.stop()
    await done
    stream.getTracks().forEach((track) => track.stop())
    return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()))
  })
  return Buffer.from(bytes)
}

export async function sendMedia(p, channel, checkCancel = false) {
  const composer = p.getByRole('textbox', { name: '输入消息' })
  const picker = p.locator('.compose input[type=file]')
  const send = button(p, '发送消息')
  const before = await p.locator('.post').count()
  await paste(composer)
  await p.locator('.mediaDraft img').waitFor()
  assert.equal(await p.locator('.post').count(), before)
  await button(p, '移除附件').click()
  assert.equal(await send.isDisabled(), true)
  await composer.fill('@')
  await p.getByRole('option', { name: 'Luna' }).waitFor()
  assert.equal(await p.locator('.mentionOptions button').count(), 1)
  await composer.press('Escape')
  await p.locator('.mentionOptions').waitFor({ state: 'detached' })
  await composer.fill('🎮 @lu')
  await p.locator('.mentionOptions').waitFor()
  await composer.press('Enter')
  assert.equal(await composer.inputValue(), '🎮 @Luna ')
  await composer.pressSequentially('link ' + local + '。')
  await paste(composer)
  await p.locator('.mediaDraft .chatPicture').click()
  await p.locator('dialog .enlarged').waitFor()
  await p.keyboard.press('Escape')
  await button(p, '打开文字频道 综合聊天').click()
  assert.equal(await p.locator('.mediaDraft').count(), 0)
  await button(p, '打开文字频道 ' + channel).click()
  await p.locator('.mediaDraft img').waitFor()
  assert.equal(await composer.inputValue(), '🎮 @Luna link ' + local + '。')
  await send.click()
  await p.locator('.chatMedia img[alt="image.png"]').waitFor()
  await picker.setInputFiles({ name: '动图.gif', mimeType: 'image/gif', buffer: gif })
  await p.locator('.mediaDraft img').waitFor()
  await send.click()
  await p.locator('.chatMedia img[alt="动图.gif"]').waitFor()
  await picker.setInputFiles({ name: '录像.webm', mimeType: 'video/webm', buffer: await clip(p) })
  await p.locator('.mediaDraft video').waitFor()
  if (checkCancel) {
    // Pause only JPEG poster encoding, leaving the actual preview and upload intact.
    await p.evaluate(() => {
      const encode = HTMLCanvasElement.prototype.toBlob
      HTMLCanvasElement.prototype.toBlob = function (...args) {
        if (args[1] !== 'image/jpeg') return encode.apply(this, args)
        HTMLCanvasElement.prototype.toBlob = encode
        window.releasePoster = () => encode.apply(this, args)
      }
    })
    let uploads = 0
    const observe = req => {
      if (req.method() === 'POST' && req.url().endsWith('/messages/media')) uploads++
    }
    p.on('request', observe)
    try {
      await composer.fill('视频草稿')
      await send.click()
      await p.waitForFunction(() => !!window.releasePoster)
      assert.ok(await send.isDisabled())
      await composer.press('Enter')
      await button(p, '取消上传').click()
      await p.getByText('上传已取消', { exact: false }).waitFor()
      await p.evaluate(() => window.releasePoster())
      assert.equal(await composer.inputValue(), '视频草稿')
      assert.equal(uploads, 0)
      await send.click()
      await p.locator('.playChatVideo').waitFor()
      assert.equal(uploads, 1)
    } finally {
      p.off('request', observe)
    }
  } else await send.click()
  await p.locator('.playChatVideo').waitFor()
  assert.equal(await p.locator('.post').count(), before + 3)
  console.log('PNG paste preview, cancel, per-channel drafts, link, GIF and video sent')
}

export async function readMedia(p) {
  await p.locator('.postText mark').filter({ hasText: '@Luna' }).waitFor()
  const image = p.locator('.chatMedia img[alt="image.png"]')
  await image.click()
  assert.equal(await p.locator('dialog .enlarged').evaluate((el) => el.naturalWidth), 360)
  await p.keyboard.press('Escape')
  const link = p.locator('.postText a')
  assert.equal(await link.getAttribute('href'), local)
  assert.equal(await link.getAttribute('rel'), 'noopener noreferrer')
  if (!(await p.evaluate(() => !!window.__TAURI_INTERNALS__))) {
    const [tab] = await Promise.all([p.waitForEvent('popup'), link.click()])
    await tab.waitForURL(local)
    await tab.close()
  }
  // The fixture alternates black and white. Check the displayed pixels directly
  // rather than fetching a blob URL outside the desktop connect-src policy.
  const animation = p.locator('.chatMedia img[alt="动图.gif"]')
  await animation.evaluate((el) => el.decode())
  const first = await animation.screenshot()
  let changed = false
  for (let i = 0; i < 12 && !changed; i++) {
    await p.waitForTimeout(37)
    changed = !first.equals(await animation.screenshot())
  }
  assert.ok(changed, 'the displayed GIF stayed still')
  await p.locator('.playChatVideo').click()
  await p.waitForFunction(() => {
    const v = document.querySelector('.chatMedia video')
    return v && v.videoWidth === 160 && v.currentTime > 0.1
  })
  assert.ok(
    await p
      .locator('.chatMedia video')
      .evaluate(
        (v) => v.getBoundingClientRect().bottom <= v.closest('.timeline').getBoundingClientRect().bottom + 1,
      ),
  )
  console.log('Media history, full preview, link, two GIF frames and advancing video verified')
}
