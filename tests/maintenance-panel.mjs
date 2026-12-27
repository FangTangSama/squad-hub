import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

// Render the real panel against an in-memory launcher. No installer or network.
test('server maintenance serializes reads and discards stale restart confirmation', async (t) => {
  const result = await build({
    write: false,
    plugins: [
      {
        name: 'no-desktop-audio',
        setup(b) {
          b.onResolve({ filter: /^\.\/audio$/ }, () => ({ path: 'audio', namespace: 'mock' }))
          b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ contents: 'export const windows=false' }))
        },
      },
    ],
    bundle: true,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      resolveDir: process.cwd(),
      loader: 'jsx',
      contents: `
      import {createRoot} from 'react-dom/client'
      import {ServerUpdate} from './src/updates'
      const state = window.statusFixture = {current:'1',pending:'2',boot:'a',deadline:50000,
        activity:{online:1,voice:0,live:0,transfers:0}}
      window.reads = 0
      window.posts = 0
      const session = {api:{async request(url,method,headers,body,signal){
        if(method!=='GET'){window.posts++;return {}}
        window.reads++
        window.lastSignal=signal
        if(window.hold) await new Promise(r=>window.release=r)
        if(window.offline) throw Error('offline')
        return {json:async()=>structuredClone(state)}
      }}}
      const root = createRoot(document.body)
      window.closePanel=()=>root.unmount()
      root.render(<ServerUpdate session={session}/>)
    `,
    },
  })
  const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-background-networking'] })
  t.after(() => browser.close())
  const p = await browser.newPage()
  p.setDefaultTimeout(4000)
  await p.route('**/*', (r) => r.abort())
  await p.clock.install()
  await p.evaluate(() => (window.hold = true))
  await p.addScriptTag({ content: result.outputFiles[0].text })
  await p.waitForFunction(() => window.reads === 1)
  await p.clock.fastForward(4200)
  assert.equal(await p.evaluate(() => window.reads), 1, 'overlapping maintenance reads')
  await p.evaluate(() => {
    window.hold = false
    window.release()
  })
  const button = (name) => p.getByRole('button', { name, exact: true })
  const start = button('立即更新')
  const confirm = button('确认中断并更新')
  await start.click()
  await confirm.waitFor()
  await p.evaluate(() => (window.offline = true))
  await p.clock.fastForward(4200)
  await button('重试读取').waitFor()
  assert.equal(await confirm.count(), 0)
  const failedAt = await p.evaluate(() => window.reads)
  await p.clock.fastForward(4500)
  assert.equal(await p.evaluate(() => window.reads), failedAt)
  await p.clock.fastForward(4000)
  await p.waitForFunction(n => window.reads === n + 1, failedAt)
  await p.evaluate(() => (window.offline = false))
  await button('重试读取').click()
  await start.click()
  await confirm.waitFor()
  await p.evaluate(() => window.statusFixture.activity.live++)
  await p.clock.fastForward(4200)
  await start.waitFor()
  assert.equal(await confirm.count(), 0)
  assert.equal(await p.evaluate(() => window.posts), 0)
  await start.click()
  await confirm.click()
  await p.getByText('已通知启动器，服务即将重启').waitFor()
  assert.equal(await p.evaluate(() => window.posts), 1)
  await p.evaluate(() => (window.statusFixture.pending = '3'))
  await p.clock.fastForward(4200)
  await p.getByText('3 已就绪').waitFor()
  assert.ok(await start.isEnabled())
  await p.evaluate(() => (window.statusFixture.applying = true))
  await p.clock.fastForward(4200)
  await p.getByText('正在安装 3，等待服务重启').waitFor()
  assert.equal(await start.count(), 0)
  const before = await p.evaluate(() => {
    window.hold = true
    return window.reads
  })
  await p.clock.fastForward(4200)
  await p.waitForFunction(n => window.reads > n, before)
  await p.evaluate(() => window.closePanel())
  assert.equal(await p.evaluate(() => window.lastSignal.aborted), true)
  const count = await p.evaluate(() => window.reads)
  await p.clock.fastForward(9000)
  assert.equal(await p.evaluate(() => window.reads), count)
})
