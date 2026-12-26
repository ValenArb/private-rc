import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
export const S=process.env.OUT;
export const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export async function launch(port=9333){
  const dir=mkdtempSync(S+'/profile-');
  const p=spawn(process.env.BROWSER||'/usr/bin/brave-origin',['--headless=new','--remote-debugging-port='+port,'--user-data-dir='+dir,'--no-first-run','--disable-background-networking','--disable-component-update','--disable-sync','--hide-scrollbars','--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1','about:blank'],{stdio:'ignore'});
  let v; for(let i=0;i<60&&!v;i++){await sleep(250);v=await fetch(`http://127.0.0.1:${port}/json/version`).then(r=>r.json()).catch(()=>0)}
  const close=async()=>{p.kill();await sleep(800);rmSync(dir,{recursive:true,force:true})};
  return {close, page:()=>page(port)};
}
export async function page(port){
  const t=await fetch(`http://127.0.0.1:${port}/json/new?about:blank`,{method:'PUT'}).then(r=>r.json());
  const ws=new WebSocket(t.webSocketDebuggerUrl); await new Promise(r=>ws.onopen=r);
  let n=0; const wait=new Map(), logs=[];
  ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.id){const [ok,no]=wait.get(m.id);m.error?no(new Error(JSON.stringify(m.error))):ok(m.result)}
    else if(m.method==='Runtime.exceptionThrown')logs.push('EXC '+(m.params.exceptionDetails.exception?.description||m.params.exceptionDetails.text));
    else if(m.method==='Log.entryAdded')logs.push('LOG '+m.params.entry.text+' '+(m.params.entry.url||''));
    else if(m.method==='Runtime.consoleAPICalled'&&m.params.type==='error')logs.push('ERR '+JSON.stringify(m.params.args.map(a=>a.value||a.description)).slice(0,400));};
  const send=(method,params={})=>new Promise((ok,no)=>{const id=++n;wait.set(id,[ok,no]);ws.send(JSON.stringify({id,method,params}))});
  await send('Page.enable');await send('Runtime.enable');await send('Log.enable');
  const ev=async x=>{const r=await send('Runtime.evaluate',{expression:x,awaitPromise:true,returnByValue:true,userGesture:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||'eval');return r.result.value};
  const P={send,ev,logs,
    size:async(w,h,mobile,dark)=>{await send('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:1,mobile});await send('Emulation.setTouchEmulationEnabled',{enabled:mobile});await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:dark?'dark':'light'}]})},
    go:async(url,ms=900)=>{await send('Page.navigate',{url});await sleep(ms)},
    shot:async name=>{const r=await send('Page.captureScreenshot',{format:'png'});writeFileSync(`${S}/${name}.png`,Buffer.from(r.data,'base64'))},
    until:async(x,ms=5000)=>{const t=Date.now();while(Date.now()-t<ms){if(await ev(x))return true;await sleep(80)}throw new Error('timeout: '+x)},
    click:t=>ev(`(()=>{const b=[...document.querySelectorAll('button,a,label')].filter(e=>e.offsetParent!==null||e.closest('dialog')).find(e=>(e.getAttribute('aria-label')||e.textContent).trim().startsWith(${JSON.stringify(t)}));if(!b)throw new Error('no '+${JSON.stringify(t)});b.click()})()`),
    type:async(sel,text)=>{await ev(`document.querySelector(${JSON.stringify(sel)}).focus()`);await send('Input.insertText',{text})},
    enter:async()=>{for(const type of['keyDown','keyUp'])await send('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,...(type==='keyDown'?{text:'\r'}:{})})},
  };return P;
}
