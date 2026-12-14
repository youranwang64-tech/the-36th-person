'use strict';
const byId=id=>document.getElementById(id), canvas=byId('canvas'),intro=byId('intro'),meter=byId('progress'),statusText=byId('status'),per=byId('per'),tools=byId('controls');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const bootSize=['index.wasm','index.pck'].flatMap(f=>REELS[f].parts).reduce((s,p)=>s+p[1],0);
let loaded=0,gameStarted=false,failed=false;
const baseURL=new URL('.',location.href);
function failure(message) {
 if(gameStarted||failed)return;
 failed=true;intro.hidden=false;intro.classList.remove('fade');statusText.textContent=message;per.hidden=true;byId('retry').hidden=false;
}
byId('retry').onclick=()=>location.reload();
async function download(part,boot) {
 const [name,size,expected]=part;
 for(let attempt=0;attempt<4;attempt++){
  const abort=new AbortController(), to=setTimeout(()=>abort.abort(),50000);
  try{
   const res=await fetch(new URL(name,baseURL),{signal:abort.signal,cache:attempt?'reload':'default'});
   if(!res.ok)throw Error('HTTP '+res.status+' '+name);
   const buf=await res.arrayBuffer();
   if(buf.byteLength!==size)throw Error('Incomplete reel '+name);
   if(globalThis.crypto?.subtle) {
    const sha=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buf)),n=>n.toString(16).padStart(2,'0')).join('');
    if(sha!==expected)throw Error('Integrity error '+name);
   }
   if(boot) {
    loaded+=size;const pct=Math.floor(loaded/bootSize*98);per.textContent=pct+'%';meter.style.width=pct+'%';
    if(loaded===bootSize)statusText.textContent='正在点灯  /  Lighting the stage';
   }
   return buf;
  }catch(e){if(attempt===3)throw e;await wait(650*2**attempt)}
  finally{clearTimeout(to)}
 }
}
async function fetchFilm(id,boot=false) {
 const entry=REELS[id],parts=[];let i=0;
 async function worker(){while(i<entry.parts.length){const k=i++;parts[k]=await download(entry.parts[k],boot)}}
 await Promise.all(Array.from({length:Math.min(4,entry.parts.length)},worker));
 let stream=new Blob(parts).stream();parts.length=0;
 if(entry.gzip)stream=stream.pipeThrough(new DecompressionStream('gzip'));
 return new Response(stream,{headers:{'Content-Type':id.endsWith('.wasm')?'application/wasm':'application/octet-stream','Content-Length':entry.size}});
}
window.theatreResource=path=>REELS[path]?fetchFilm(path,true):fetch(path);
let requestId=0,detector=null,loadingDetector,stream=null,vid=null,frameToken=0,prev=[],lastRun=0;
let state={state:'off',seq:0,hands:[]};
const clamp=v=>Math.max(0,Math.min(1,v));
function centres(lms,w,h){
 let pts=lms.slice(0,2).map(l=>{
  const dist=(a,b)=>Math.hypot(w*(l[a].x-l[b].x),h*(l[a].y-l[b].y));
  const palm=Math.max(10,.5*(dist(0,9)+dist(5,17)));
  return [clamp(1-(l[4].x+l[8].x)/2),clamp((l[4].y+l[8].y)/2),dist(4,8)/palm];
 });
 const list=[],used=new Set(),match=new Map();
 pts.forEach(([x,y],i)=>prev.forEach(([u,v],j)=>list.push([Math.hypot(x-u,y-v),i,j])));
 for(const [d,i,j] of list.sort((a,b)=>a[0]-b[0]))if(d<.24&&!match.has(i)&&!used.has(j)){match.set(i,j);used.add(j)}
 return pts.map(([x,y,g],i)=>{
  let pinched=0;
  if(match.has(i)){const [u,v,p]=prev[match.get(i)],k=Math.min(.92,.39+6*Math.hypot(x-u,y-v));x=u+k*(x-u);y=v+k*(y-v);pinched=p}
  return [x,y,Number(g<(pinched?.48:.32))];
 }).sort((a,b)=>a[0]-b[0]);
}
async function initCameraModel(){
 if(detector)return detector;
 if(loadingDetector)return loadingDetector;
 loadingDetector=(async()=>{
  const {FilesetResolver,HandLandmarker}=await import('./vision/vision_bundle.mjs');
  const files=await FilesetResolver.forVisionTasks(new URL('vision',baseURL).href);
  const wasm=files.wasmBinaryPath.includes('nosimd')?'vision_wasm_nosimd_internal':'vision_wasm_internal';
  const [wasmBytes,model]=await Promise.all([fetchFilm(wasm).then(r=>r.arrayBuffer()),fetchFilm('hands').then(r=>r.arrayBuffer())]);
  const wasmURL=URL.createObjectURL(new Blob([wasmBytes],{type:'application/wasm'}));
  try{
   files.wasmBinaryPath=wasmURL;
   detector=await HandLandmarker.createFromOptions(files,{baseOptions:{modelAssetBuffer:new Uint8Array(model),delegate:'CPU'},runningMode:'VIDEO',numHands:2,minHandDetectionConfidence:.48,minHandPresenceConfidence:.48,minTrackingConfidence:.42});
   return detector;
  }finally{URL.revokeObjectURL(wasmURL)}
 })();
 try{return await loadingDetector}finally{loadingDetector=null}
}
function stopTracking(){
 requestId++;cancelAnimationFrame(frameToken);
 if(stream)stream.getTracks().forEach(t=>t.stop());
 if(vid){vid.pause();vid.srcObject=null;vid.remove()}
 stream=vid=null;prev=[];state={state:'off',hands:[],seq:0};
}
async function startTracking(){
 stopTracking();const key=requestId;state.state='loading';
 function error(e){if(key!==requestId)return;console.warn('Camera',e?.name||'Unavailable');stopTracking();state.state='error'}
 try{
  const s=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:'user',width:{ideal:640},height:{ideal:480}}});
  if(key!==requestId){s.getTracks().forEach(t=>t.stop());return}
  stream=s;stream.getVideoTracks()[0].onended=()=>error();
  const v=vid=document.createElement('video');v.setAttribute('playsinline','');v.muted=true;v.srcObject=s;
  const [model]=await Promise.all([initCameraModel(),v.play()]);
  if(key!==requestId)return;
  let frame=-1;
  function tick(t){
   if(key!==requestId)return;
   try{
    if(v.readyState>=2&&frame!==v.currentTime&&t-lastRun>=38) {
     frame=v.currentTime;lastRun=t;
     const result=model.detectForVideo(v,performance.now());
     prev=centres(result.landmarks,v.videoWidth,v.videoHeight);
     state={state:'ready',hands:prev,seq:state.seq+1};
    }
    frameToken=requestAnimationFrame(tick);
   }catch(e){error(e)}
  }
  tick(performance.now());
 }catch(e){error(e)}
}
const stick=byId('stick'),nub=byId('nub');
let finger=null;
function resetStick(){finger=null;nub.style.transform='';TA.mx=TA.my=0}
function axis(e){
 if(e.pointerId!==finger)return;
 const rect=stick.getBoundingClientRect(),x=(e.clientX-rect.left-rect.width/2)/(.37*rect.width),y=(e.clientY-rect.top-rect.height/2)/(.37*rect.height),r=Math.max(1,Math.hypot(x,y));
 TA.mx=x/r;TA.my=-y/r;nub.style.transform='translate('+(x/r*75)+'%,'+(y/r*75)+'%)';
}
stick.onpointerdown=e=>{e.preventDefault();e.stopPropagation();finger=e.pointerId;stick.setPointerCapture(finger);axis(e)};
stick.onpointermove=axis;stick.onpointerup=stick.onpointercancel=stick.onlostpointercapture=resetStick;
for(const btn of tools.querySelectorAll('button'))btn.onclick=e=>{e.preventDefault();canvas.focus();TA.key=btn.dataset.key};
canvas.oncontextmenu=e=>e.preventDefault();
window.TA={
 mobile:matchMedia('(pointer:coarse)').matches||navigator.maxTouchPoints>1&&innerWidth<1050,lang:new URLSearchParams(location.search).get('lang')||'',mode:'loading',en:false,key:'',mx:0,my:0,
 active(){return !!navigator.userActivation?.isActive&&!this.mobile},
 fullscreen(){
  if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});
  else document.documentElement.requestFullscreen?.().catch(()=>{});
 },
 tracking(){return JSON.stringify(state)},stopTracking,startTracking,
 setMode(mode,en){
  this.mode=mode;this.en=en;
  document.documentElement.lang=en?'en':'zh-CN';
  if(mode!=='walk'){resetStick();this.key=''}
  if(mode!=='hands'&&state.state!=='off')stopTracking();
  if(this.mobile){
   tools.classList.toggle('on',mode==='walk');
   tools.querySelectorAll('button').forEach((b,i)=>b.textContent=(en?['Menu','Map','Notes','Guide']:['菜单','地图','手记','引路'])[i]);
  }
  if(!gameStarted && mode==='title'){
   gameStarted=true;per.textContent='100%';meter.style.width='100%';
   requestAnimationFrame(()=>requestAnimationFrame(()=>{intro.classList.add('fade');canvas.focus();setTimeout(()=>{intro.hidden=true},560)}));
  }
 }
};
window.addEventListener('pagehide',stopTracking);
document.addEventListener('visibilitychange',()=>{if(document.hidden){resetStick();stopTracking()}});
window.addEventListener('blur',resetStick);
window.addEventListener('unhandledrejection',e=>{if(!gameStarted)failure('加载中断，请重试。 / Loading interrupted. Please retry.')});
(async()=>{
 try{
  const missing=Engine.getMissingFeatures({threads:false});
  if(missing.length||typeof DecompressionStream==='undefined'){
   failure('请用支持 WebGL 2 的新版浏览器打开。 / Use a recent browser with WebGL 2.');return
  }
  const engine=new Engine({canvas,executable:'index',mainPack:'index.pck',canvasResizePolicy:2,focusCanvas:true,unloadAfterInit:true,ensureCrossOriginIsolationHeaders:false,locale:'zh_CN',fileSizes:{'index.wasm':REELS['index.wasm'].size,'index.pck':REELS['index.pck'].size},onExit:()=>{stopTracking();if(!gameStarted)failure('剧场启动失败，请刷新。 / Reload to try again.')}});
  await engine.startGame();
  setTimeout(()=>{if(!gameStarted)failure('请刷新后重新进入。 / Please reload to enter.')},40000);
 }catch(e){console.error(e);failure('加载中断，请重试。 / Loading interrupted. Please retry.')}
})();
