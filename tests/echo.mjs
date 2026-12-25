import {chromium} from 'playwright-core'
import assert from 'node:assert/strict'

// Only run in an isolated local test room. No recorded media leaves this PC.
export async function echo(host,url,members){
 const args=['--autoplay-policy=no-user-gesture-required','--disable-background-timer-throttling']
 const peer=await chromium.launch({channel:'chrome',args,ignoreDefaultArgs:['--mute-audio']})
 let view
 try{
 view=await chromium.launch({channel:'chrome',args})
 async function join(browser,key){
  const p=await browser.newPage()
  p.setDefaultTimeout(15000)
  await p.goto(url)
  await p.locator('input[type=password]').fill(key)
  await p.getByText('加入小队',{exact:true}).click()
  await p.locator('header').waitFor()
  return p
 }
 const a=await join(peer,members.Luna)
 await a.evaluate(async()=>{
  const ctx=window.ctx=new AudioContext()
  await ctx.resume()
  function tone(hz,out){
   const osc=ctx.createOscillator(),gain=ctx.createGain()
   gain.gain.value=0.045
   osc.frequency.value=hz
   osc.connect(gain).connect(out)
   osc.start()
  }
  // Control is rendered by Chrome. The other tone travels to WebView2 as a microphone.
  tone(1575,ctx.destination)
  navigator.mediaDevices.getUserMedia=async()=>{
   const dest=ctx.createMediaStreamDestination()
   tone(825,dest)
   return dest.stream
  }
 })
 await a.getByRole('button',{name:'开麦',exact:true}).click()
 await host.waitForFunction(()=>document.querySelector('audio')?.currentTime>0.3)
 async function spectrum(p,control){
  return p.evaluate(async control=>{
   const el=Array.from(document.querySelectorAll('audio')).find(e=>control?e.volume===0.65:e.volume===1)
   if(!el||(!control&&(el.paused||el.muted)))throw Error('Missing playing audio element')
   const ctx=new AudioContext()
   await ctx.resume()
   const node=ctx.createMediaStreamSource(el.srcObject),fft=ctx.createAnalyser()
   fft.fftSize=32768
   fft.smoothingTimeConstant=0
   node.connect(fft)
   const readings=[[],[]],bins=new Float32Array(fft.frequencyBinCount)
   for(let i=0;i<20;i++){
    await new Promise(r=>setTimeout(r,100))
    fft.getFloatFrequencyData(bins)
    ;[825,1575].forEach((hz,k)=>{
     const ix=Math.round(hz*fft.fftSize/ctx.sampleRate)
     readings[k].push(Math.max(-160,...bins.slice(ix-2,ix+3)))
    })
   }
   await ctx.close()
   return readings.map(values=>Math.round(values.sort((a,b)=>a-b)[15]))
  },control)
 }
 const ref=await spectrum(host,false)
 console.log('WebView2 mic input p75 dB',ref)
 assert.ok(ref[0]>-60,'peer tone missing')
 await host.evaluate(()=>{
  const orig=MessagePort.prototype.postMessage
  window.peaks=[-160,-160]
  window.samples=[[],[]]
  // Integrate 25 consecutive 20 ms packets per measurement. The old single
  // packet bins span 50 Hz and pick up unrelated desktop sounds.
  const sums=[[0,0],[0,0]]
  window.pcmPackets=0
  MessagePort.prototype.postMessage=function(buf,...args){
    if(buf instanceof ArrayBuffer && buf.byteLength===7680){
      window.pcmPackets++
      const x=new Float32Array(buf)
      for(const [k,f] of [825,1575].entries()){
        let a=0,b=0
        for(let i=0;i<960;i++){a+=x[i*2]*Math.cos(i*f*Math.PI/24000);b+=x[i*2]*Math.sin(i*f*Math.PI/24000)}
        const db=Math.max(-160,Math.round(20*Math.log10(Math.hypot(a,b)/480)))
        window.peaks[k]=Math.max(window.peaks[k],db)
        if(window.pcmPackets>25 && window.samples[k].length<4){
          const index=(window.pcmPackets-26)%25
          if(index===0) sums[k]=[0,0]
          // Both probe frequencies advance by a half-cycle per packet.
          const phase=index%2 ? -1 : 1
          sums[k][0]+=phase*a
          sums[k][1]+=phase*b
          if(index===24)window.samples[k].push(Math.max(-160,Math.round(20*Math.log10(Math.hypot(...sums[k])/(25*480)))))
        }
      }
    }
    return orig.call(this,buf,...args)
  }
  navigator.mediaDevices.getDisplayMedia=async()=>{
   const cv=document.createElement('canvas')
   const g=cv.getContext('2d')
   setInterval(()=>{g.fillStyle='navy';g.fillRect(0,0,300,150)},80)
   return cv.captureStream(12)
  }
 })
 await host.getByText('共享画面',{exact:true}).click()
 assert.equal(await host.getByLabel('声音来源').inputValue(),'-1')
 await host.getByText('选择窗口',{exact:true}).click()
 // Measure the raw capture before a viewer can play anything.
 await host.waitForFunction(()=>window.peaks[1]>-65)
 await host.waitForFunction(()=>window.pcmPackets>=125)
 const raw=await host.evaluate(()=>window.samples.map(v=>v.sort((a,b)=>a-b)[2]))
 assert.ok(raw[1]>-65,'external control absent in steady capture')
 console.log('WASAPI p75 without viewer dB [825,1575]',raw)
 // Repeat with only the host's playback muted. The external control stays
 // audible, so unrelated desktop sound cannot masquerade as a confirmed leak.
 const repeat=async muted=>{
   await host.evaluate(async muted=>{
     document.querySelectorAll('audio').forEach(el=>{el.muted=muted})
     await new Promise(r=>setTimeout(r,450))
     window.pcmPackets=0
     window.samples=[[],[]]
   },muted)
   await host.waitForFunction(()=>window.pcmPackets>=125)
   return host.evaluate(()=>window.samples.map(v=>v.sort((a,b)=>a-b)[2]))
 }
 const muted=await repeat(true),restored=await repeat(false)
 console.log('WASAPI muted and restored p75 dB',muted,restored)
 assert.ok(muted[1]>-65 && restored[1]>-65,'external control interrupted')
 const b=await join(view,members.Sol)
 // Measure from srcObject, but never render the viewer on the host endpoint.
 await b.evaluate(()=>{
   function silence(el){if(el instanceof HTMLMediaElement)el.muted=true}
   document.querySelectorAll('audio,video').forEach(silence)
   new MutationObserver(records=>records.forEach(r=>r.addedNodes.forEach(n=>{
     silence(n)
     if(n instanceof Element)n.querySelectorAll('audio,video').forEach(silence)
   }))).observe(document.body,{subtree:true,childList:true})
 })
 await b.locator('.member').filter({hasText:'Orion'}).getByText('观看直播').click()
 await b.waitForFunction(()=>[...document.querySelectorAll('audio')].some(el=>el.volume===0.65&&el.currentTime>0.6))
 const result=await spectrum(b,true)
 console.log('WASAPI peaks',await host.evaluate(()=>window.peaks))
 console.log('Viewer stream p75 dB [825,1575]',result)
 assert.ok(result[1]>-65,'external control missing, no silent passes')
 assert.ok(muted[0]<-75,'inconclusive: background audio overlaps the probe with peer muted')
 assert.ok(raw[0]<-75 && restored[0]<-75,'teammate tone detected in the capture')
 assert.ok(result[0]<-75,'teammate tone detected in the viewer stream')
 await host.getByText('停止共享',{exact:true}).click()
 }finally{await peer.close();await view?.close()}
}
