const {chromium}=require('playwright');const fs=require('node:fs');const assert=require('node:assert/strict');
const base=process.env.CANVAS_VIDEO_RANGE_TEST_URL||'http://127.0.0.1:8997';
const sample=process.env.CANVAS_VIDEO_RANGE_SAMPLE||'.codex-tmp/task333/range-sample.mp4';
(async()=>{
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage({viewport:{width:1440,height:900},serviceWorkers:'block'});
  const credentials={account:'videorange333',password:'video-range-fixture'};
  if((await page.request.post(base+'/api/account/register',{data:credentials})).status()!==201)assert.equal((await page.request.post(base+'/api/account/login',{data:credentials})).status(),200);
  const uploaded=await page.request.post(base+'/api/ai/upload',{multipart:{files:{name:'range.mp4',mimeType:'video/mp4',buffer:fs.readFileSync(sample)}}});assert.equal(uploaded.status(),200);
  const file=(await uploaded.json()).files[0];
  const {canvas}=await(await page.request.post(base+'/api/canvases',{data:{title:'视频Range复现',kind:'classic'}})).json();
  const requests=[],responses=[];
  page.on('request',request=>{if(new URL(request.url()).pathname===file.url)requests.push({range:request.headers().range||''});});
  page.on('response',response=>{if(new URL(response.url()).pathname===file.url)responses.push(response.status());});
  await page.goto(base+'/static/canvas.html?id='+canvas.id);
  await page.waitForFunction(()=>CanvasSessionLifecycle.state().id&&!canvasEntryPreparing);
  await page.evaluate(file=>{stopCanvasRemotePolling();viewport.x=20;viewport.y=20;viewport.scale=1;nodes=[{id:'video',type:'image',url:file.url,mediaKind:'video',natural_w:320,natural_h:180,x:0,y:0,w:520,h:340}];connections=[];render();applyViewport();},file);
  await page.locator('.node[data-id="video"] .canvas-video-play').click();
  await page.waitForFunction(()=>document.querySelector('.node[data-id="video"] video')?.currentTime>.1);
  await page.waitForTimeout(700);
  const before=requests.length;
  const state=await page.evaluate(async()=>{
   const first=document.querySelector('.node[data-id="video"] video');window.__rangeVideo=first;
   for(let i=0;i<20;i++){nodes[0].x+=3;refreshNodes(['video']);await new Promise(r=>requestAnimationFrame(r));}
   const afterRender={same:first===document.querySelector('.node[data-id="video"] video'),connected:first.isConnected,paused:first.paused};
   viewport.x-=5000;applyViewport();await new Promise(r=>setTimeout(r,400));viewport.x+=5000;applyViewport();
   const afterPan={same:first===document.querySelector('.node[data-id="video"] video'),connected:first.isConnected,paused:first.paused};
   for(const value of [.5,8,2,10]){first.currentTime=value;await new Promise(r=>setTimeout(r,120));}
   return {same:first===document.querySelector('.node[data-id="video"] video'),connected:first.isConnected,playing:!first.paused,ended:first.ended,time:first.currentTime,afterRender,afterPan};
  });
  await page.waitForTimeout(500);
  assert.ok(state.same&&state.connected&&state.playing,'视频被重建或播放中断 '+JSON.stringify({state,requests,responses}));
  assert.equal(requests.length,before,'移动/重绘/缓冲区内seek触发重复视频下载');
  assert.ok(responses.includes(206),'未实际收到Range206');
  console.log(JSON.stringify({ok:true,initialRequests:before,extraRequests:requests.length-before,requests,responses,...state}));
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
