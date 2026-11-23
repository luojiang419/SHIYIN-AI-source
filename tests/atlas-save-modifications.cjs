// 正式页面+HTTP：只保存不生成，逐框草稿持久化，再由图层入口按十框合并分组。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1560,height:1050}}),errors=[],failures=[];
    const calls={masks:0,candidates:0,prepare:0,run:0};let expectedFailure=false,prepared;
    page.setDefaultTimeout(20000);page.on('pageerror',error=>errors.push(error.message));
    page.on('request',request=>{
      if(request.method()!=='POST')return;const pathname=new URL(request.url()).pathname;
      if(pathname.endsWith('/local/masks'))calls.masks++;
      if(pathname.endsWith('/local/candidates'))calls.candidates++;
      if(pathname.endsWith('/jobs/prepare')){calls.prepare++;prepared=request.postDataJSON();}
      if(/\/jobs\/[^/]+\/run$/.test(pathname))calls.run++;
    });
    page.on('response',response=>{if(response.url().includes('/api/atlas/')&&response.status()>=400&&!(expectedFailure&&response.status()===503))failures.push([response.status(),response.url()]);});
    await page.goto(process.env.ATLAS_TEST_URL||'http://127.0.0.1:8950/');await page.waitForFunction(()=>window.atlasLocalEditor&&window.atlasLocalHost&&!document.querySelector('#templateInput').disabled);await page.locator('#templateInput').setInputFiles(require('node:path').resolve('atlas-reconstruct-vision/atlas-architecture-package/reference.jpg'));await page.waitForFunction(()=>atlasLocalHost.getSlots().length===0&&!document.querySelector('#templateInput').disabled);
    await page.evaluate(async()=>{
      slots.length=0;state.files={};state.urls={};
      for(let i=0;i<8;i++)slots.push({id:String(i+1).padStart(2,'0'),key:'manual-'+i,name:'手动切割元素 '+(i+1),meta:'scene',x:5+i%4*185,y:5+Math.floor(i/4)*380,w:160,h:300,z:i+1,ai:{protected_boxes:[]}});
      state.selected=0;build();select(0,false);await atlasLocalHost.saveDocument();
    });
    assert.equal(await page.locator('.atlas-edit-layer').count(),8);assert.equal(await page.locator('#atlasLayerCount').textContent(),'8');
    assert.equal(await page.locator('#atlasGenerate').textContent(),'立即生成');
    assert.deepEqual(await page.locator('#atlasSidebarRail > button').evaluateAll(nodes=>nodes.map(n=>n.id||n.className)),['atlasSlotsHandle','atlasLayersHandle','atlas-queue-handle atlas-layers-handle']);
    const open=async index=>{await page.evaluate(async i=>{select(i,false);await atlasLocalEditor.open('SLOT_'+slots[i].id,500,250);},index);await page.locator('#atlasLocalPanel').waitFor({state:'visible'});};
    const save=async()=>{await page.locator('#atlasLocalSave').click();await page.waitForFunction(()=>!document.querySelector('#atlasLocalSave').disabled&&document.querySelector('#atlasLocalNotice').textContent.includes('修改已保存'));};
    let reference;
    for(let i=0;i<8;i++){
      await open(i);await page.locator('#atlasLocalPrompt').fill('只修改第'+(i+1)+'处颜色，保留其他区域');await page.evaluate(()=>{document.querySelector('#atlasLocalTarget').value='region';document.querySelector('#atlasLocalTarget').dispatchEvent(new Event('change'));});
      if(i===0){
        const chooser=page.waitForEvent('filechooser');await page.locator('#atlasLocalAdd').click();
        await (await chooser).setFiles({name:'reference.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=','base64')});
        await page.waitForFunction(()=>document.querySelector('#atlasLocalAdd span').textContent==='1/10'&&!document.querySelector('#atlasLocalSave').disabled);
        await page.locator('#atlasLocalParams').click();await page.locator('#atlasLocalProvider').selectOption('test-provider');await page.locator('#atlasLocalResolution').selectOption('4K');await page.locator('#atlasLocalTarget').selectOption('region');await page.locator('#atlasLocalFeather').selectOption('4');
        await page.locator('#atlasLocalParams').click();
      }
      await save();
    }
    assert.deepEqual(calls,{masks:0,candidates:0,prepare:0,run:0});
    const saved=await page.evaluate(()=>atlasLocalEditor.getState().drafts);reference=saved.SLOT_01.references[0];
    assert.equal(saved.SLOT_01.resolution,'4K');assert.equal(saved.SLOT_01.target,'region');assert.equal(saved.SLOT_01.feather,4);assert.equal(saved.SLOT_01.references.length,1);
    // 保存失败保留输入，可直接重试；错误提示不能伪装为保存成功。
    await open(6);await page.locator('#atlasLocalPrompt').fill('只修改第7处颜色，保留所有文字');expectedFailure=true;
    const failedDraft='**/local/drafts/SLOT_07';await page.route(failedDraft,route=>route.fulfill({status:503,json:{detail:'保存测试失败'}}));
    await page.locator('#atlasLocalSave').click();await page.waitForFunction(()=>document.querySelector('#atlasLocalNotice').textContent==='保存测试失败');
    assert.equal(await page.locator('#atlasLocalPrompt').inputValue(),'只修改第7处颜色，保留所有文字');
    await page.unroute(failedDraft);expectedFailure=false;await save();
    // 已删除框的旧编辑记录不能混入分组。
    const deleted=page.waitForResponse(response=>response.request().method()==='PUT'&&/\/documents\/[^/]+$/.test(new URL(response.url()).pathname));
    await page.evaluate(()=>document.dispatchEvent(new CustomEvent('slot-delete',{detail:{index:7}})));assert.equal((await deleted).status(),200);
    await open(0);await save();
    const layout=await page.evaluate(()=>{
      const gen=document.querySelector('#atlasLocalGenerate').getBoundingClientRect(),save=document.querySelector('#atlasLocalSave').getBoundingClientRect();return {right:save.left>=gen.right,sameRow:Math.abs(gen.top-save.top)<1};
    });assert.deepEqual(layout,{right:true,sameRow:true});
    await fs.mkdir('.codex-artifacts/atlas-save-modifications',{recursive:true});await page.locator('#atlasLocalPanel').screenshot({path:'.codex-artifacts/atlas-save-modifications/editor.png',animations:'disabled'});
    await page.locator('#atlasLocalClose').click();await page.locator('#atlasLayersHandle').click();await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
    assert.equal(await page.locator('.atlas-edit-layer').count(),7);assert.match(await page.locator('.atlas-edit-layer[data-id=SLOT_01] .layer-copy small').textContent(),/待生成/);
    assert.equal(await page.locator('#atlasControls,#atlasPlan').count(),0);
    await page.locator('#atlasSharedSidebar').screenshot({path:'.codex-artifacts/atlas-save-modifications/layers.png'});
    await page.setViewportSize({width:600,height:860});await open(0);await save();
    await page.waitForFunction(()=>{const panel=document.querySelector('#atlasLocalPanel').getBoundingClientRect(),button=document.querySelector('#atlasLocalSave').getBoundingClientRect();return button.bottom<panel.bottom;});
    await page.waitForFunction(()=>{const panel=document.querySelector('#atlasLocalPanel');return panel.scrollHeight<=panel.clientHeight+1;});
    await page.waitForFunction(()=>{const panel=document.querySelector('#atlasLocalPanel').getBoundingClientRect();return panel.top>=0&&panel.bottom<=innerHeight;});
    const compact=await page.locator('#atlasLocalPanel').evaluate(el=>{const panel=el.getBoundingClientRect(),a=el.querySelector('#atlasLocalGenerate').getBoundingClientRect(),b=el.querySelector('#atlasLocalSave').getBoundingClientRect(),reference=el.querySelector('#atlasLocalAdd').getBoundingClientRect(),parameters=el.querySelector('#atlasLocalParams').getBoundingClientRect();return {noOverflow:el.scrollWidth<=el.clientWidth&&el.scrollHeight<=el.clientHeight+1,right:b.left>=a.right,sameRow:Math.abs(a.top-b.top)<1,buttonsVisible:b.top>=panel.top&&b.bottom<panel.bottom&&b.bottom<=innerHeight,twoRows:Math.abs(reference.top-parameters.top)<1&&reference.bottom<a.top,equalWidths:Math.abs(a.width-b.width)<1&&Math.abs(reference.width-parameters.width)<1};});
    assert.deepEqual(compact,{noOverflow:true,right:true,sameRow:true,buttonsVisible:true,twoRows:true,equalWidths:true});
    await page.screenshot({path:'.codex-artifacts/atlas-save-modifications/compact-viewport.png'});
    await page.screenshot({path:'.codex-artifacts/atlas-save-modifications/compact.png',clip:await page.locator('#atlasLocalPanel').boundingBox()});
    await page.setViewportSize({width:1560,height:1050});await page.reload();
    await page.waitForFunction(()=>atlasLocalEditor?.getState()?.drafts.SLOT_07?.prompt==='只修改第7处颜色，保留所有文字');
    assert.equal(await page.evaluate(()=>atlasLocalEditor.getState().drafts.SLOT_01.references[0]),reference);
    assert.deepEqual(calls,{masks:0,candidates:0,prepare:0,run:0});
    await page.locator('#atlasLayersHandle').click();await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
    // 延缓准备响应以检查真实提交链路中缩略图的动画、计时和防重复点击。
    await page.route('**/jobs/prepare',async route=>{await new Promise(resolve=>setTimeout(resolve,2200));await route.continue();});
    await page.locator('#atlasGenerate').click();
    await page.waitForFunction(()=>document.querySelectorAll('.layer-generating').length===7);
    assert.equal(await page.locator('#atlasGenerate').isDisabled(),true);
    await page.waitForFunction(()=>[...document.querySelectorAll('.layer-generating time')].every(t=>t.textContent!=='0:00'));
    await page.locator('#atlasSharedSidebar').screenshot({path:'.codex-artifacts/atlas-save-modifications/generating.png'});
    await page.waitForFunction(()=>atlasLocalEditor.getState().candidates.filter(c=>c.status==='succeeded').length===7,null,{timeout:45000});
    assert.deepEqual(Object.keys(prepared.bindings).sort(),Array.from({length:7},(_,i)=>'SLOT_0'+(i+1)));
    assert.deepEqual(prepared.bindings.SLOT_01,[reference]);assert.deepEqual(prepared.bindings.SLOT_07,[]);
    const job=await page.evaluate(async()=>{const id=atlasLocalHost.getDocument().document_id;return (await fetch('/api/atlas/jobs').then(r=>r.json())).find(j=>j.document_id===id);});
    assert.deepEqual(job.groups.map(g=>g.slot_ids.length),[7]);assert.deepEqual(job.groups[0].reference_images.map(ref=>ref.slot_id),['SLOT_01']);
    assert.deepEqual(calls,{masks:7,candidates:0,prepare:1,run:1});
    await page.waitForFunction(()=>document.querySelectorAll('.layer-generating').length===0&&[...document.querySelectorAll('.layer-copy small')].every(n=>n.textContent==='已显示'));
    await page.locator('#atlasSharedSidebar').screenshot({path:'.codex-artifacts/atlas-save-modifications/completed.png'});
    const candidates=await page.evaluate(()=>atlasLocalEditor.getState().candidates);
    assert.ok(candidates.every(c=>c.draft.prompt.includes('第'+Number(c.slot_id.slice(5))+'处颜色')));assert.equal(Object.keys(await page.evaluate(()=>atlasLocalEditor.getState().active)).length,7);
    // 从局部面板继续修改时，同图已有的七处要求统一提交，不再逐框生成。
    await page.waitForFunction(()=>!document.querySelector('#renderBtn').disabled);
    await open(0);await page.locator('#atlasLocalPrompt').fill('只修改第1处颜色并保持裤脚连续');
    await page.locator('#atlasLocalGenerate').click();
    await page.waitForFunction(()=>atlasLocalEditor.getState().candidates.filter(c=>c.status==='succeeded').length===14,null,{timeout:45000});
    await page.waitForFunction(()=>!document.querySelector('#renderBtn').disabled);
    assert.deepEqual(calls,{masks:8,candidates:0,prepare:2,run:2});
    assert.equal(Object.keys(prepared.mask_ids).length,7);
    // 按区域更新任务状态，其他文档的生成状态不能串入当前图层。
    await page.locator('#atlasLocalClose').click();
    await page.evaluate(()=>{
      const id=atlasLocalHost.getDocument().document_id,created_at=Date.now()/1000+1;
      for(const [sid,status] of [['SLOT_01','running'],['SLOT_02','failed'],['SLOT_03','succeeded']])AtlasGenerationQueue.upsert({job_id:'ui-check-'+sid,document_id:id,status,created_at,groups:[{slot_ids:[sid]}]});
      AtlasGenerationQueue.upsert({job_id:'other-document',document_id:'other-document',status:'running',created_at:created_at+1,groups:[{slot_ids:['SLOT_02']}]});
    });
    assert.equal(await page.locator('.layer-generating').count(),1);
    assert.match(await page.locator('[data-id=SLOT_02] .layer-copy small').textContent(),/生成失败/);
    assert.equal(await page.locator('[data-id=SLOT_03] .layer-copy small').textContent(),'已显示');
    assert.equal(await page.locator('[data-id=SLOT_01] .layer-spinner').evaluate(el=>getComputedStyle(el).animationName),'atlas-layer-spin');
    await page.evaluate(()=>AtlasGenerationQueue.refresh());
    await page.reload();
    await page.waitForFunction(()=>document.querySelectorAll('.atlas-edit-layer').length===7&&document.querySelectorAll('.layer-done').length===7);
    assert.equal(await page.locator('.layer-generating').count(),0);
    // 准备失败可恢复，尚未发出生图请求。
    const beforeFailure={...calls};
    await page.route('**/jobs/prepare',route=>route.fulfill({status:503,json:{detail:'准备失败测试'}}));expectedFailure=true;
    await page.locator('#atlasGenerate').click();
    await page.waitForFunction(()=>document.querySelector('#atlasLayerNotice').textContent==='准备失败测试'&&!document.querySelector('#atlasGenerate').disabled);
    assert.equal(await page.locator('.layer-generating').count(),0);
    assert.equal(calls.run,beforeFailure.run);
    assert.match(await page.locator('[data-id=SLOT_01] .layer-copy small').textContent(),/生成失败/);
    await page.unroute('**/jobs/prepare');expectedFailure=false;
    await open(0);await page.locator('#atlasLocalPrompt').fill('失败后保存新的编辑要求');await save();
    assert.match(await page.locator('[data-id=SLOT_01] .layer-copy small').textContent(),/待生成/);
    assert.deepEqual(errors,[]);assert.deepEqual(failures,[]);
    console.log(JSON.stringify({status:'passed',saveDoesNotGenerate:true,sevenLayersGroups:[7],referencesAndParametersPersist:true,retryKeepsInput:true,deletedDraftExcluded:true,saveToRightOfGenerate:true,compact,reloadRecovery:true,automaticDisplay:true,calls,pageErrors:errors,apiFailures:failures}));
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
