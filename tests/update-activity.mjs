import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

// No updater, installer, accounts or server. Replace only the desktop boundary.
test('client update waits for files and voice, rechecks on click and unlocks on failure', async (t) => {
  const result = await build({
    write: false,
    bundle: true,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: {
      resolveDir: process.cwd(),
      loader: 'jsx',
      contents: `
      import {createRoot} from 'react-dom/client'
      import {ClientUpdate, UpdateContext, useWindowsUpdate} from './src/updates'
      const session = window.fixture = { voice: {}, fileBusy: true }
      window.installs = 0
      function App() {
        const u = window.updates = useWindowsUpdate(session)
        return <UpdateContext.Provider value={u}><ClientUpdate settings /></UpdateContext.Provider>
      }
      const root = createRoot(document.body)
      window.show = () => root.render(<App />)
      window.show()
    `,
    },
    plugins: [
      {
        name: 'fixture',
        setup(b) {
          b.onResolve({ filter: /^(?:\.\/audio|@tauri-apps\/api\/(app|core))$/ }, (args) => ({
            path: args.path,
            namespace: 'mock',
          }))
          b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
            contents: `
        export const windows = true, getVersion = async () => '0.7.9'
        export async function invoke(name,args) {
          if(name !== 'windows_update') throw Error()
          if(!args.expected) return '0.8.0'
          window.installs++
          return new Promise((_,reject)=>window.fail=()=>reject('模拟失败'))
        }
      `,
          }))
        },
      },
    ],
  })
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--disable-background-networking'],
  })
  t.after(() => browser.close())
  const p = await browser.newPage()
  p.setDefaultTimeout(5000)
  await p.route('**/*', (r) => r.abort())
  await p.addScriptTag({ content: result.outputFiles[0].text })
  await p.waitForFunction(() => !!window.updates)
  await p.evaluate(() => window.updates.select('https://fixture.invalid'))
  const button = p.getByRole('button', { name: /下载安装/ })
  await button.waitFor()
  assert.ok(await button.isDisabled(), 'must not restart during a transfer')
  await p.getByText(/文件传输/).waitFor()
  await p.evaluate(() => {
    Object.assign(window.fixture, { fileBusy: false, voiceId: 'room' })
    window.show()
  })
  await p.getByText(/挂断语音/).waitFor()
  assert.ok(await button.isDisabled())
  await p.evaluate(() => {
    window.fixture.voiceId = ''
    window.show()
  })
  await p.waitForFunction(() => document.querySelector('button')?.disabled === false)
  // A transfer can start after the last render and before the button event.
  await p.evaluate(() => {
    window.fixture.fileBusy = true
    void window.updates.install()
  })
  assert.equal(await p.evaluate(() => window.installs), 0)
  await p.evaluate(() => {
    window.fixture.fileBusy = false
  })
  await button.click()
  await p.getByText(/正在下载并验证/).waitFor()
  assert.equal(await p.evaluate(() => window.fixture.installing), true)
  await p.evaluate(() => {
    void window.updates.install()
    window.fail()
  })
  await p.getByText('模拟失败').waitFor()
  assert.equal(await p.evaluate(() => window.installs), 1)
  assert.equal(await p.evaluate(() => window.fixture.installing), false)
  assert.ok(await button.isEnabled())
})
