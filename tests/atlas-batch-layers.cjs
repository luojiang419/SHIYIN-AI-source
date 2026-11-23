// 正式页面 + 正式文档/生成/图层 HTTP 接口；与 tests/support/atlas_layers_server.py 配套。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1560,height:1050}}),errors=[],requests=[];page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.stack));
    page.on('response',r=>{if(r.url().includes('/api/atlas/')&&r.status()>=400)requests.push({url:r.url(),status:r.status()});});
    const ready=()=>page.waitForFunction(()=>window.AtlasLayers?.snapshot().configs.length>0&&window.atlasLocalEditor?.getState());
    const sidebar=()=>page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
    const saved=()=>page.evaluate(()=>window.AtlasLayers.flush());
    await page.goto(process.env.ATLAS_TEST_URL||'http://127.0.0.1:8950/');await ready();
    assert.equal(await page.evaluate(()=>state.maskMode),'off');assert.equal(await page.locator('#atlasSidebarRail>button').count(),3);assert.equal(await page.locator('#atlasInspector').isVisible(),false);
    for(const id of ['atlasSlotsHandle','atlasLayersHandle']){await page.locator('#'+id).hover();assert.equal(await page.locator('#'+id).evaluate(e=>getComputedStyle(e).outlineWidth),'2px');}
    assert.equal(await page.locator('#atlasInspectorToggle').count(),0);await page.locator('#atlasLayersHandle').click();await sidebar();assert.equal(await page.locator('#atlasLayersDock').isVisible(),true);
    await page.locator('#atlasSlotsHandle').click();await sidebar();await page.locator('#atlasSidebarPin').click();await page.locator('.slot-card').nth(4).locator('.slot-copy').click();
    await page.waitForFunction(()=>document.querySelector('#canvasArea').dataset.atlasViewMoving==='false');await page.locator('#atlasLocalPrompt').fill('正式页面草稿保留');await page.waitForTimeout(750);
    const editorGeometry=await page.evaluate(()=>{const s=slots[state.selected],r=document.querySelector('#artboard').getBoundingClientRect(),p=document.querySelector('#atlasLocalPanel').getBoundingClientRect();return{gap:p.top-(r.top+(s.y+s.h)*r.width/canvas.width)};});assert.ok(editorGeometry.gap>=12&&editorGeometry.gap<=20,JSON.stringify(editorGeometry));
    await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.querySelector('#canvasArea').classList.contains('atlas-focus-active'));
    // 测试夹具经真实文档保存、草稿接口准备24处编辑，不加入任何生产演示入口。
    await page.evaluate(async()=>{
      slots.length=0;state.files={};state.urls={};for(let i=0;i<24;i++)slots.push({id:String(i+1).padStart(2,'0'),key:'SLOT_'+String(i+1).padStart(2,'0'),name:'区域 '+(i+1),meta:'scene',x:Math.floor(canvas.width*(.04+i%4*.245)),y:Math.floor(canvas.height*(.02+Math.floor(i/4)*.16)),w:Math.floor(canvas.width*.19),h:Math.floor(canvas.height*.12),z:i+1,ai:{kind:'scene',style:'保持背景和构图',protected_boxes:[],confidence:1}});
      state.selected=0;build();select(0,false);const doc=await atlasLocalHost.saveDocument();
      for(const s of slots){const response=await fetch('/api/atlas/documents/'+doc.document_id+'/local/drafts/SLOT_'+s.id,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({prompt:'仅调整此处颜色',references:[],target:'region',expected_revision:s.id==='05'?1:0,provider_id:'test-provider',model:'test-image-model'})});if(!response.ok)throw Error(await response.text());}
      await atlasLocalEditor.reload();
    });
    await page.waitForFunction(()=>window.AtlasLayers.snapshot().configs.length===24);await page.locator('#renderBtn').click();
    await page.waitForFunction(()=>atlasLocalEditor.getState().candidates.filter(c=>c.status==='succeeded').length===24,{timeout:45000});
    const data=await page.evaluate(async()=>{const jobs=await fetch('/api/atlas/jobs').then(r=>r.json());return jobs.find(j=>j.document_id===atlasLocalHost.getDocument().document_id);});
    assert.equal(data.groups.length,4);assert.ok(data.groups.every(g=>g.slot_ids.length===6&&g.attempt===1&&g.layer_candidates.length===6));assert.ok(Math.max(...data.groups.map(g=>g.started_at))<Math.min(...data.groups.map(g=>g.finished_at)));
    await page.locator('#atlasLayersHandle').click();await sidebar();assert.equal(await page.locator('#atlasApplyAll').count(),0);await page.waitForFunction(()=>Object.keys(atlasLocalEditor.getState().active).length===24);
    await page.locator('.atlas-edit-layer[data-id="SLOT_01"] .layer-copy').click();await page.waitForFunction(()=>document.querySelector('#canvasArea').dataset.atlasViewMoving==='false');
    await page.locator('.atlas-edit-layer[data-id="SLOT_01"] input').evaluate(el=>{el.value='43';el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));});await saved();
    await page.locator('#atlasEllipse').click();await saved();assert.equal(await page.evaluate(()=>atlasLocalEditor.getState().layers.SLOT_01.mask_kind),'ellipse');
    await page.locator('.atlas-edit-layer[data-id="SLOT_01"] [data-action=up]').click();await saved();await page.locator('.atlas-edit-layer[data-id="SLOT_02"] [data-action=eye]').click();await saved();
    const snapshot=await page.evaluate(()=>({id:atlasLocalHost.getDocument().document_id,revision:atlasLocalEditor.getState().revision,layers:atlasLocalEditor.getState().layers,src:document.querySelector('#artboard>img').src}));
    assert.equal(snapshot.layers.SLOT_01.opacity,43);assert.equal(snapshot.layers.SLOT_02.visible,false);assert.equal(await page.locator('#atlasPixelQA').textContent(),'蒙版外 0 px');
    const downloadPromise=page.waitForEvent('download');await page.locator('#atlasExport').click();const download=await downloadPromise;const png=await fs.readFile(await download.path());assert.equal(png.readUInt32BE(16),770);assert.equal(png.readUInt32BE(20),884);
    await page.reload();await ready();await page.waitForFunction(()=>window.AtlasLayers.snapshot().configs.length===24);
    const restored=await page.evaluate(()=>({id:atlasLocalHost.getDocument().document_id,revision:atlasLocalEditor.getState().revision,layers:atlasLocalEditor.getState().layers,src:document.querySelector('#artboard>img').src}));assert.deepEqual(restored,snapshot);
    await page.locator('#atlasLayersHandle').click();await sidebar();await page.locator('.atlas-queue-handle').click();await sidebar();await page.locator('.atlas-queue-job[data-job-id="'+data.job_id+'--group-01"]').click();await page.waitForFunction(()=>document.querySelector('#atlasVersionViewer').dataset.loading==='false');
    assert.equal(await page.locator('#atlasVersionViewer').isVisible(),true);
    await page.locator('#atlasSidebarHeader .atlas-queue-compare').click();await page.locator('#modal.show').waitFor();
    assert.equal(await page.locator('#resultPreview').getAttribute('src'),data.groups[0].output_url);
    assert.equal(await page.locator('#originalPreview').getAttribute('src'),data.original_url);
    await page.locator('#modalClose').click();await page.locator('#modal').waitFor({state:'hidden'});
    await page.keyboard.press('Escape');await page.locator('#atlasVersionViewer').waitFor({state:'hidden'});
    await page.locator('#atlasSlotsHandle').click();await sidebar();await page.locator('#historyBtn').click();await page.locator('#galleryModal.show').waitFor();await page.waitForFunction(()=>document.querySelector('#galleryModal').dataset.atlasLibraryMoving==='false');
    await page.locator('.work-card').filter({hasText:data.job_id}).locator('.work-thumb').dblclick();await page.locator('#modal.review-page.show').waitFor();await page.waitForFunction(()=>document.querySelector('#modal').dataset.atlasLibraryMoving==='false');await page.locator('#modalDone').click();await page.locator('#galleryModal.show').waitFor();await page.waitForFunction(()=>document.querySelector('#galleryModal').dataset.atlasLibraryMoving==='false');await page.keyboard.press('Escape');await page.locator('#galleryModal').waitFor({state:'hidden'});
    await page.locator('#atlasLayersHandle').click();await sidebar();await page.waitForTimeout(650);await page.screenshot({path:path.resolve('.codex-artifacts/atlas-batch-layers-formal/desktop.png')});
    await page.setViewportSize({width:1050,height:820});await page.waitForTimeout(200);await page.screenshot({path:path.resolve('.codex-artifacts/atlas-batch-layers-formal/compact.png')});
    assert.deepEqual(errors,[]);assert.deepEqual(requests,[]);
    console.log(JSON.stringify({status:'passed',groups:data.groups.map(g=>({ids:g.slot_ids,started:g.started_at,finished:g.finished_at})),persistentLayers:true,exportDimensions:[770,884],threeSidebarButtons:true,editorGap:editorGeometry.gap,versionsAndLibrary:true,pageErrors:errors,apiFailures:requests}));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
