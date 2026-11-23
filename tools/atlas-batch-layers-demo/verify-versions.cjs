const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1560,height:1050}}),errors=[];let records=[];page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));await page.route('**/api/atlas/jobs',route=>route.fulfill({json:records}));
    await page.goto('http://127.0.0.1:8948/');await page.waitForFunction(()=>window.AtlasBatchDemo?.snapshot().layers.length===9);
    await page.locator('#demoSlotsHandle').click();await page.locator('#demoSidebarPin').click();await page.locator('.slot-card').nth(4).locator('.slot-copy').click();await page.waitForFunction(()=>document.querySelector('#canvasArea').dataset.demoViewMoving==='false');await page.locator('#atlasLocalPrompt').fill('浏览版本后保留的编辑草稿');
    const baseline=await page.evaluate(()=>({camera:[state.zoom,state.panX,state.panY],pixels:document.querySelector('#demoComposite').toDataURL(),slots:JSON.stringify(slots)}));
    await page.locator('#demoLayersHandle').click();await page.locator('#demoBrush').click();const maskBefore=await page.locator('#demoMaskView').evaluate(c=>c.toDataURL());
    const sources=await page.evaluate(()=>['#b83b4d','#468265','#476ec3'].map((color,i)=>{const c=document.createElement('canvas');c.width=500+i*60;c.height=700-i*40;const x=c.getContext('2d');x.fillStyle=color;x.fillRect(0,0,c.width,c.height);x.fillStyle='white';x.font='48px sans-serif';x.fillText('Version '+(i+1),40,100);return c.toDataURL();}));
    records=sources.map((src,i)=>({job_id:'viewer-'+(i+1),status:'succeeded',created_at:Date.now()/1000+1000+i,groups:[{slot_ids:['SLOT_0'+(i+1)]}],output_url:src}));await page.evaluate(records=>records.forEach(AtlasGenerationQueue.upsert),records);
    await page.locator('.atlas-queue-handle').click();
    const viewer=page.locator('#demoVersionViewer'),current=id=>page.waitForFunction(id=>document.querySelector('#demoVersionViewer').dataset.versionId===id&&document.querySelector('#demoVersionViewer').dataset.loading==='false',id);
    const choose=id=>page.locator('.atlas-queue-job[data-job-id="'+id+'"]').click();
    await choose('viewer-1');await current('viewer-1');await page.waitForFunction(()=>{const a=parseFloat(getComputedStyle(document.querySelector('#demoVersionViewer')).opacity);return a>0&&a<1;});
    const entry=await viewer.evaluate(el=>({opacity:getComputedStyle(el).opacity,curve:getComputedStyle(el).transitionTimingFunction}));assert.equal(entry.curve,Array(2).fill('cubic-bezier(0.22, 1, 0.36, 1)').join(', '));
    await page.waitForTimeout(620);
    const geometry=await page.evaluate(()=>{const rect=s=>{const r=document.querySelector(s).getBoundingClientRect();return{x:r.x,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}};return{viewer:rect('#demoVersionViewer'),area:rect('#canvasArea'),image:rect('.version-current img'),stage:rect('#demoVersionStage'),sidebar:rect('#demoSharedSidebar')};});
    assert.equal(geometry.viewer.width,geometry.area.width);assert.ok(geometry.viewer.right<geometry.sidebar.x);assert.ok(geometry.image.top>=geometry.stage.top+23&&geometry.image.bottom<=geometry.stage.bottom-23);assert.equal(await page.locator('#atlasLocalPanel').isVisible(),false);
    await choose('viewer-2');await current('viewer-2');await page.waitForFunction(()=>{const a=parseFloat(getComputedStyle(document.querySelector('.version-current')).opacity);return a>0&&a<1;});await choose('viewer-3');await current('viewer-3');await page.waitForTimeout(620);assert.equal(await page.locator('.version-current img').getAttribute('src'),sources[2]);assert.equal(await page.locator('.version-frame').count(),1);
    await page.locator('#demoVersionNext').click();await current('viewer-2');await page.keyboard.press('ArrowRight');await current('viewer-1');await page.keyboard.press('ArrowLeft');await current('viewer-2');
    await page.locator('#demoVersionIn').click();assert.equal(await page.locator('#demoVersionZoom').textContent(),'120%');const stage=await page.locator('#demoVersionStage').boundingBox();await page.mouse.move(stage.x+stage.width/2,stage.y+stage.height/2);await page.mouse.down();await page.mouse.move(stage.x+stage.width/2+40,stage.y+stage.height/2+20,{steps:4});await page.mouse.up();assert.deepEqual(await page.evaluate(()=>[state.zoom,state.panX,state.panY]),baseline.camera);await page.locator('#demoVersionFit').click();assert.equal(await page.locator('#demoVersionZoom').textContent(),'100%');
    await page.locator('#demoVersionBack').click();await page.waitForFunction(()=>{const a=parseFloat(getComputedStyle(document.querySelector('#demoVersionViewer')).opacity);return a>0&&a<1;});await viewer.waitFor({state:'hidden'});assert.equal(await page.locator('#atlasLocalPrompt').inputValue(),'浏览版本后保留的编辑草稿');assert.equal(await page.locator('#atlasLocalPanel').isVisible(),true);assert.deepEqual(await page.evaluate(()=>[state.zoom,state.panX,state.panY]),baseline.camera);
    // 退出动画中立即重选，不受旧关闭计时器影响。
    await choose('viewer-1');await current('viewer-1');await page.locator('#demoVersionBack').click();await page.waitForTimeout(70);await choose('viewer-2');await current('viewer-2');await page.waitForTimeout(650);assert.equal(await viewer.isVisible(),true);assert.equal(await viewer.evaluate(el=>getComputedStyle(el).opacity),'1');
    // 慢请求晚返回不能覆盖后选版本；失败可重试。
    const png=Buffer.from(sources[0].split(',')[1],'base64');let allowRetry=false;
    await page.route('**/slow-version.png',async route=>{await new Promise(resolve=>setTimeout(resolve,280));await route.fulfill({contentType:'image/png',body:png});});
    await page.route('**/retry-version.png',route=>allowRetry?route.fulfill({contentType:'image/png',body:png}):route.fulfill({status:404,body:'missing'}));
    records.push(...[['viewer-slow','/slow-version.png'],['viewer-retry','/retry-version.png']].map(([id,url])=>({job_id:id,status:'succeeded',created_at:Date.now()/1000+2000,groups:[{slot_ids:['SLOT_01']}],output_url:url})));
    await page.evaluate(()=>{for(const [id,url] of [['viewer-slow','/slow-version.png'],['viewer-retry','/retry-version.png']])AtlasGenerationQueue.upsert({job_id:id,status:'succeeded',created_at:Date.now()/1000+2000,groups:[{slot_ids:['SLOT_01']}],output_url:url});AtlasGenerationQueue.show('viewer-slow');});
    await choose('viewer-3');await current('viewer-3');await page.waitForTimeout(400);assert.equal(await viewer.getAttribute('data-version-id'),'viewer-3');
    await choose('viewer-retry');await page.locator('#demoVersionRetry').waitFor({state:'visible'});allowRetry=true;await page.locator('#demoVersionRetry').click();await current('viewer-retry');
    await page.setViewportSize({width:1050,height:820});await page.waitForTimeout(180);await page.screenshot({path:path.resolve(__dirname,'../../.codex-artifacts/atlas-batch-layers-demo/version-browser-compact.png')});
    await page.keyboard.press('Escape');await viewer.waitFor({state:'hidden'});await page.emulateMedia({reducedMotion:'reduce'});await choose('viewer-1');await current('viewer-1');assert.equal(await viewer.evaluate(el=>getComputedStyle(el).transitionDuration.split(',').every(v=>parseFloat(v)===0)),true);await page.keyboard.press('Escape');await viewer.waitFor({state:'hidden'});
    assert.equal(await page.locator('#demoComposite').evaluate(c=>c.toDataURL()),baseline.pixels);assert.equal(await page.locator('#demoMaskView').evaluate(c=>c.toDataURL()),maskBefore);assert.equal(await page.evaluate(()=>JSON.stringify(slots)),baseline.slots);assert.deepEqual(errors,[]);
    console.log(JSON.stringify({status:'passed',mainAreaPreview:true,imageFitsStage:true,entryIntermediateOpacity:entry.opacity,bezier:entry.curve,switchCrossfade:true,nextPreviousAndKeys:true,independentZoomPan:true,restoreCameraAndDraft:true,reenterDuringExit:true,slowResponseIsolation:true,retry:true,compact:true,reducedMotion:true,sourcePixelsAndSlotsUnchanged:true,pageErrors:errors}));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
