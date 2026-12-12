import { chromium } from 'playwright-core'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
for(const channel of ['chrome','msedge'])for(const kind of ['window','monitor']){
 let browser
 try{
 browser=await chromium.launch({channel,headless:false,args:[kind==='monitor'?'--auto-select-screen-capture-source':'--auto-select-window-capture-source-by-title=SquadProbe']})
 const p=await browser.newPage()
 await p.goto(pathToFileURL(resolve('tests/display-probe.html')).href)
 console.log(channel,browser.version(),kind,await p.locator('pre').innerText())
 await p.locator('button').click()
 await p.waitForFunction(()=>/surface|error/.test(document.querySelector('pre').textContent),null,{timeout:4500})
 console.log(await p.locator('pre').innerText())
 }catch(e){console.log(channel,kind,e.message.split('\n')[0])}
 finally{await browser?.close()}
}
