import {spawn} from 'node:child_process';
import {mkdir,readFile} from 'node:fs/promises';
import path from 'node:path';
export const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export async function browserSession(profile){
  await mkdir(profile,{recursive:true});
  const child=spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',[
    '--headless=new','--no-first-run','--no-default-browser-check','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'
  ],{windowsHide:true,stdio:'ignore'});
  let port;
  for(let i=0;i<80;i++){try{port=(await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0];break;}catch{await sleep(150);}}
  if(!port){child.kill();throw new Error('Test browser failed to start');}
  const pages=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const socket=new WebSocket(pages.find(page=>page.type==='page').webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
  let nextId=0;const pending=new Map(),errors=[];
  socket.onmessage=event=>{const data=JSON.parse(event.data);if(data.id){const p=pending.get(data.id);pending.delete(data.id);clearTimeout(p.timer);data.error?p.reject(new Error(JSON.stringify(data.error))):p.resolve(data.result);}else if(data.method==='Runtime.exceptionThrown')errors.push(data.params.exceptionDetails);};
  const cdp=(method,params={})=>new Promise((resolve,reject)=>{const id=++nextId;const timer=setTimeout(()=>{pending.delete(id);reject(new Error(`CDP timeout ${method}`));},15000);pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));});
  await cdp('Runtime.enable');await cdp('Page.enable');
  const evaluate=async expression=>{const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw new Error(JSON.stringify(r.exceptionDetails));return r.result.value;};
  const wait=async(expression,description=expression)=>{for(let i=0;i<100;i++){try{if(await evaluate(expression))return;}catch(err){if(!/-32000|Execution context was destroyed|navigated/i.test(String(err?.message||err)))throw err;}await sleep(100);}throw new Error(`Timed out: ${description}`);};
  const click=async(x,y)=>{await cdp('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});};
  const clickElement=async selector=>{const point=await evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`);await click(...point);};
  const type=async text=>cdp('Input.insertText',{text});
  const key=async(key,code,windowsVirtualKeyCode,modifiers=0)=>{await cdp('Input.dispatchKeyEvent',{type:'keyDown',key,code,windowsVirtualKeyCode,modifiers,...(key==='Enter'?{text:'\r'}:{})});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key,code,windowsVirtualKeyCode,modifiers});};
  return {cdp,evaluate,wait,click,clickElement,type,key,errors,close:async()=>{try{if(socket.readyState===1)await Promise.race([cdp('Browser.close').catch(()=>{}),sleep(500)]);}finally{socket.close();child.kill();}}};
}
