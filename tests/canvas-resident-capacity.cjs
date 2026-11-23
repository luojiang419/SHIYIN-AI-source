const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const base=process.env.CANVAS_RESIDENT_TEST_URL||'http://127.0.0.1:8997';
(async()=>{
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  await page.addInitScript(memory=>Object.defineProperty(navigator,'deviceMemory',{get:()=>memory}),Number(process.env.CANVAS_RESIDENT_DEVICE_MEMORY||8));
  if(process.env.CANVAS_RESIDENT_HOST_SCRIPT)await page.route('**/js/canvas-session-host.js*',r=>r.fulfill({contentType:'application/javascript',body:fs.readFileSync(process.env.CANVAS_RESIDENT_HOST_SCRIPT)}));
  const credentials={account:'resident333',password:'resident-fixture'};
  if((await page.request.post(base+'/api/account/register',{data:credentials})).status()!==201)assert.equal((await page.request.post(base+'/api/account/login',{data:credentials})).status(),200);
  const ids=[];
  for(let i=0;i<5;i++){const r=await page.request.post(base+'/api/canvases',{data:{title:'驻留验收 '+i,kind:'classic'}});ids.push((await r.json()).canvas.id);}
  await page.goto(base+'/static/canvas-list.html');
  await page.waitForFunction(()=>window.CanvasSessionHost);
  const open=async id=>{
   await page.evaluate(id=>window.CanvasSessionHost.open('/static/canvas.html?id='+id),id);
   await page.waitForFunction(id=>[...document.querySelectorAll('iframe')].some(frame=>frame.classList.contains('active')&&frame.contentWindow?.CanvasSessionLifecycle?.state().id===id),id);
   const frame=page.frames().find(frame=>frame.url().includes('id='+id));
   await frame.waitForFunction(()=>CanvasSessionLifecycle.state().evictable);
   return frame;
  };
  const first=await open(ids[0]);
  await first.evaluate(()=>{viewport.x=135;viewport.y=246;saveLocalViewport();window.__residentSentinel=333;});
  for(const id of ids.slice(1))await open(id);
  const residentBefore=await page.locator('iframe[data-canvas-session-resident]').count();
  const started=Date.now();
  const restored=await open(ids[0]);
  const result=await restored.evaluate(()=>({sameDocument:window.__residentSentinel===333,x:viewport.x,y:viewport.y}));
  result.returnMs=Date.now()-started;result.residentBefore=residentBefore;
  const cdp=await page.context().newCDPSession(page);
  result.heapBytes=(await cdp.send('Runtime.getHeapUsage')).usedSize;
  if(!process.env.CANVAS_RESIDENT_HOST_SCRIPT&&Number(process.env.CANVAS_RESIDENT_DEVICE_MEMORY||8)>=8){assert.ok(result.sameDocument);assert.equal(residentBefore,5);}
  assert.equal(result.x,135);assert.equal(result.y,246);
  console.log(JSON.stringify({ok:true,...result}));
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
