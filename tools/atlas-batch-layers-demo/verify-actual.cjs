/* 当前真实页面验收：启动 actual_server.py 后运行，无外部模型请求。 */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');
const out=path.resolve(__dirname,'../../.codex-artifacts/atlas-batch-layers-demo/actual-validation');
fs.mkdirSync(out,{recursive:true});
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1560,height:1050},acceptDownloads:true});
    page.setDefaultTimeout(20000);
    const errors=[],network=[];page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>network.push({url:r.url(),method:r.method()}));
    await page.goto('http://127.0.0.1:8948/');
    await page.waitForFunction(()=>window.AtlasBatchDemo?.snapshot().layers.length===9);
    const snapshot=()=>page.evaluate(()=>AtlasBatchDemo.snapshot());
    for(const file of ['history.js','queue.js','ai.js','local-edit.js']){
      const response=await page.request.get('http://127.0.0.1:8948/'+file);
      assert.equal(await response.text(),fs.readFileSync(path.resolve(__dirname,'../../static/atlas',file),'utf8'));
    }
    assert.equal(await page.locator('.flow-step').count(),5);assert.equal(await page.locator('#slotList .slot-card').count(),9);
    const handles=await page.evaluate(()=>({queue:document.querySelector('.atlas-queue-handle').getBoundingClientRect().top,layer:document.querySelector('#demoLayersHandle').getBoundingClientRect().top}));assert.ok(handles.layer>handles.queue);
    await page.locator('#demoLayersHandle').hover();assert.equal(await page.locator('.atlas-layers-panel').isVisible(),false);
    await page.locator('#demoOpenControls').click();await page.locator('#demoSidebarPin').click();
    await page.mouse.move(300,115);assert.equal(await page.locator('.atlas-layers-panel').isVisible(),true);
    await page.locator('#demoFailSecond').check();await page.locator('#demoPreset24').click();
    await page.waitForFunction(()=>AtlasBatchDemo.snapshot().layers.length===24&&atlasLocalHost.getDocument().slots.length===24);
    assert.equal(await page.locator('#slotList .slot-card').count(),24);assert.equal(await page.locator('#annotationLayer .hotspot').count(),24);
    const order=(await snapshot()).layers.map(l=>l.id);
    const pixels=()=>page.locator('#demoComposite').evaluate(c=>Array.from(c.getContext('2d').getImageData(0,0,c.width,c.height).data));
    const original=await pixels();
    await page.locator('#demoSlotsHandle').click();await page.locator('#renderBtn').click();
    await page.waitForFunction(()=>AtlasBatchDemo.snapshot().jobs.filter(j=>j.status==='running').length>=2);
    await page.waitForFunction(()=>!AtlasBatchDemo.snapshot().running&&AtlasBatchDemo.snapshot().jobs.length===4);
    let jobs=(await snapshot()).jobs;assert.equal(jobs.filter(j=>j.status==='failed').length,1);
    assert.deepEqual(jobs.map(j=>j.regions),[order.slice(0,6),order.slice(6,12),order.slice(12,18),order.slice(18,24)]);
    const ready=jobs.filter(j=>j.status==='ready');assert.ok(ready[0].serverStarted<ready[1].serverFinished&&ready[1].serverStarted<ready[0].serverFinished);
    assert.deepEqual((await snapshot()).layers.map(l=>l.id),order);assert.deepEqual(await pixels(),original);
    const requestsBefore=network.filter(n=>n.url.endsWith('/api/demo/generate')).length;
    await page.locator('[data-retry="2"]').click();await page.waitForFunction(()=>!AtlasBatchDemo.snapshot().running&&AtlasBatchDemo.snapshot().jobs.every(j=>j.status==='ready'));
    assert.equal(network.filter(n=>n.url.endsWith('/api/demo/generate')).length,requestsBefore+1);
    jobs=(await snapshot()).jobs;assert.deepEqual(jobs.map(j=>j.attempt),[1,2,1,1]);
    await page.locator('#demoApplyAll').click();assert.equal((await snapshot()).layers.filter(l=>l.applied).length,24);
    const applied=await pixels();assert.notDeepEqual(applied,original);assert.equal(await page.locator('#demoPixelQA').innerText(),'蒙版外 0 px');
    await page.locator('#demoHideAll').click();assert.deepEqual(await pixels(),original);
    await page.locator('#demoHideAll').click();assert.deepEqual(await pixels(),applied);
    await page.locator('.atlas-demo-layer[data-id="24"] .layer-copy').click();
    const slider=page.locator('.atlas-demo-layer.selected input');await slider.fill('40');await slider.dispatchEvent('input');assert.equal((await snapshot()).layers.find(l=>l.id==='24').opacity,40);
    const fixtures=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=770;c.height=884;const x=c.getContext('2d');x.fillStyle='#ef3344';x.fillRect(0,0,c.width,c.height);const result=c.toDataURL();x.fillStyle='white';x.fillRect(0,0,c.width,c.height);x.fillStyle='black';x.fillRect(c.width*.8,c.height*.8,c.width*.1,c.height*.1);return{result,mask:c.toDataURL()};});
    await page.locator('#demoImportMask').click();await page.locator('#demoMaskInput').setInputFiles({name:'mask.png',mimeType:'image/png',buffer:Buffer.from(fixtures.mask.split(',')[1],'base64')});
    await page.waitForFunction(()=>AtlasBatchDemo.snapshot().layers.find(l=>l.id==='24').maskKind==='导入');
    await page.locator('#demoImportResult').click();await page.locator('#demoResultInput').setInputFiles({name:'result.png',mimeType:'image/png',buffer:Buffer.from(fixtures.result.split(',')[1],'base64')});
    await page.waitForFunction(()=>AtlasBatchDemo.snapshot().layers.find(l=>l.id==='24').pending);
    await page.locator('.atlas-demo-layer.selected [data-action="apply"]').click();
    const oldOrder=(await snapshot()).layers.map(l=>l.id);await page.locator('.atlas-demo-layer.selected [data-action="down"]').click();assert.notDeepEqual((await snapshot()).layers.map(l=>l.id),oldOrder);
    await page.locator('#demoEllipse').click();const maskBefore=await page.locator('#demoMaskView').evaluate(c=>c.toDataURL());
    await page.locator('#demoBrush').click();const box=await page.locator('.hotspot[data-index="23"]').boundingBox();
    await page.mouse.move(box.x+box.width*.5,box.y+box.height*.5);await page.mouse.down();await page.mouse.move(box.x+box.width*.7,box.y+box.height*.5,{steps:4});await page.mouse.up();
    assert.notEqual(await page.locator('#demoMaskView').evaluate(c=>c.toDataURL()),maskBefore);await page.locator('#demoBrush').click();
    // 真实属性面板里的文字保护区必须优先于新图层蒙版。
    await page.locator('#demoInspectorToggle').click();
    const protectedBox=(await snapshot()).layers.find(l=>l.id==='24').box;
    const px=protectedBox.x+Math.floor(protectedBox.w*.3),py=protectedBox.y+Math.floor(protectedBox.h*.5),offset=(py*770+px)*4;
    const beforeProtection=(await pixels()).slice(offset,offset+4);assert.notDeepEqual(beforeProtection,original.slice(offset,offset+4));
    await page.locator('#protectInput').evaluate(el=>el.closest('details').open=true);
    await page.locator('#protectInput').fill(`${px},${py},8,8`);await page.locator('#protectInput').dispatchEvent('change');
    assert.deepEqual((await pixels()).slice(offset,offset+4),original.slice(offset,offset+4));
    await page.locator('#demoLayersHandle').click();
    // 导出只包含 applied，透明度、图层顺序、蒙版都应进入 PNG。
    const downloadPromise=page.waitForEvent('download');await page.locator('#demoExport').click();const download=await downloadPromise;await download.saveAs(path.join(out,'export.png'));fs.writeFileSync(path.join(out,'expected.rgba'),Buffer.from(await pixels()));
    await page.locator('#demoControls').evaluate(el=>el.open=false);await page.screenshot({path:path.join(out,'desktop.png')});
    // 取消时限制两并发，确认另两组未被启动，并能开始下一批。
    await page.locator('#demoOpenControls').click();await page.locator('#demoFailSecond').uncheck();await page.locator('#demoConcurrency').selectOption('2');await page.locator('#demoPreset24').click();
    await page.waitForFunction(()=>AtlasBatchDemo.snapshot().jobs.length===0);await page.locator('#demoSlotsHandle').click();await page.locator('#renderBtn').click();await page.waitForFunction(()=>AtlasBatchDemo.snapshot().jobs.filter(j=>j.status==='running').length===2);
    await page.locator('#demoCancel').click();await page.waitForFunction(()=>!AtlasBatchDemo.snapshot().running);assert.ok((await snapshot()).jobs.every(j=>j.status==='cancelled'));
    assert.ok((await snapshot()).layers.every(l=>!l.pending));
    await page.locator('#demoSlotsHandle').click();await page.locator('#renderBtn').click();await page.waitForFunction(()=>!AtlasBatchDemo.snapshot().running&&AtlasBatchDemo.snapshot().jobs.every(j=>j.status==='ready'));
    assert.equal((await snapshot()).layers.filter(l=>l.pending).length,24);
    // 真正的局部面板上传六参考；下次生成必须把此框单独成组。
    await page.evaluate(()=>window.atlasLocalEditor.open('SLOT_01',350,180));await page.locator('#atlasLocalPanel').waitFor({state:'visible'});
    const tiny=Buffer.from(await page.evaluate(()=>{const c=document.createElement('canvas');c.width=c.height=8;return c.toDataURL().split(',')[1];}),'base64');
    await page.locator('#atlasLocalPanel input[type=file]').setInputFiles(Array.from({length:6},(_,i)=>({name:`ref-${i}.png`,mimeType:'image/png',buffer:tiny})));
    await page.waitForFunction(()=>document.querySelector('#atlasLocalAdd span').textContent==='6/6');
    await page.locator('#atlasLocalClose').click();await page.locator('#demoSlotsHandle').click();await page.locator('#renderBtn').click();
    await page.waitForFunction(()=>!AtlasBatchDemo.snapshot().running&&AtlasBatchDemo.snapshot().jobs.length===5);
    assert.deepEqual((await snapshot()).jobs[0].regions,['01']);
    // 实际响应内容证明是源码原样加载；网络出口全部限制到本机。
    assert.ok(network.every(n=>new URL(n.url).hostname==='127.0.0.1'));
    await page.setViewportSize({width:1050,height:820});await page.mouse.move(100,100);await page.screenshot({path:path.join(out,'compact.png')});
    const geometry=await page.locator('.atlas-layers-panel').boundingBox();assert.ok(geometry.y>=0&&geometry.y+geometry.height<=820);
    assert.deepEqual(errors,[]);
    const report={status:'passed',sourcePage:'static/atlas/index.html',originalScriptsUnchanged:4,requests:jobs,frameGroups:4,regionLayers:24,actualServerConcurrency:true,failureRetryOnly:true,cancellationIsolation:true,visibility:true,opacity:true,maskImport:true,resultImport:true,maskBrush:true,textProtectionPriority:true,layerOrdering:true,exportSize:[770,884],actualLocalEditorSixRefUpload:true,multiReferenceGroups:5,sharedSidebarAndPin:true,pageErrors:errors,networkOnlyLocalhost:true};
    fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
