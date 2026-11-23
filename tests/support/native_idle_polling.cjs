// 连接隔离验收宿主的WebView2 CDP，记录实际窗口空闲请求；不点击、不编辑用户数据。
const {chromium}=require('playwright');
const fs=require('node:fs');
(async()=>{
 const browser=await chromium.connectOverCDP(process.env.CANVAS_NATIVE_CDP_URL||'http://127.0.0.1:9228');
 const page=browser.contexts()[0].pages()[0];
 const origin=new URL(page.url()).origin;
 const requests=[];
 const started=Date.now(),duration=Number(process.env.CANVAS_NATIVE_IDLE_MS||3600000);
 const report=process.env.CANVAS_NATIVE_IDLE_REPORT||'.codex-tmp/task333/native-idle-hour.json';
 const snapshot=finished=>{
  const data={startedAt:started,elapsedMs:Date.now()-started,finished,requests:requests.length,
   hiddenRequests:requests.filter(r=>r.hidden===true).length,paths:requests.reduce((out,r)=>(out[r.path]=(out[r.path]||0)+1,out),{}),details:requests};
  fs.writeFileSync(report,JSON.stringify(data,null,2));return data;
 };
 page.on('request',async request=>{
  const url=new URL(request.url());if(url.origin!==origin)return;
  const item={atMs:Date.now()-started,path:url.pathname,frame:'',hidden:null};requests.push(item);
  try{const frame=request.frame();item.frame=new URL(frame.url()).pathname;
   item.hidden=await frame.evaluate(()=>window.StudioRouteActivity? !StudioRouteActivity.isActive():document.hidden);
  }catch{}
 });
 const progress=setInterval(()=>snapshot(false),60000);
 await new Promise(resolve=>setTimeout(resolve,duration));
 clearInterval(progress);const final=snapshot(true);console.log(JSON.stringify({ok:final.requests<100&&final.hiddenRequests===0,...final,details:undefined}));
 await browser.close();
})().catch(error=>{console.error(error);process.exitCode=1;});
