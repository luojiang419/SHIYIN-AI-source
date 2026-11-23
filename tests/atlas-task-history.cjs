// 正式 Atlas HTTP 与页面，模型由 atlas_layers_server.py 隔离替身提供，不调用收费服务。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
(async()=>{
  const browser=await chromium.launch({headless:true,channel:'msedge'});
  try{
    const page=await browser.newPage({viewport:{width:1560,height:1050}}),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const base=process.env.ATLAS_TEST_URL||'http://127.0.0.1:8976';
    await page.goto(base+'/');
    await page.waitForFunction(()=>window.atlasLocalHost&&window.atlasLocalEditor&&!templateInput.disabled);
    assert.equal(await page.locator('label[for="templateInput"]').evaluate(el=>el.previousElementSibling.id),'atlasRecentTasks');
    const file=await fs.readFile('atlas-reconstruct-vision/atlas-architecture-package/reference.jpg');
    const add=async name=>{
      const before=await page.evaluate(()=>atlasLocalHost.getDocument()?.document_id);
      await page.locator('#templateInput').setInputFiles({name:name+'.jpg',mimeType:'image/jpeg',buffer:file});
      await page.waitForFunction(id=>atlasLocalHost.getDocument()?.document_id!==id&&!templateInput.disabled,before);
      return page.evaluate(()=>atlasLocalHost.getDocument());
    };
    const generate=async prompt=>page.evaluate(async prompt=>{
      slots.push({id:'01',key:'manual-1',name:'编辑区域',meta:'scene',x:10,y:10,w:120,h:180,z:1,ai:{protected_boxes:[]}});
      state.selected=0;build();select(0,false);const doc=await atlasLocalHost.saveDocument();
      const base='/api/atlas/documents/'+doc.document_id+'/local';
      const req=async(suffix,body,method='POST')=>{const response=await fetch(base+suffix,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});if(!response.ok)throw Error(await response.text());return response.json()};
      const draft=await req('/drafts/SLOT_01',{prompt,target:'region',provider_id:'test-provider',model:'test-image-model',expected_revision:0},'PUT');
      const poll=async(kind,id)=>{for(let i=0;i<200;i++){const value=await fetch(base+'/'+kind+'/'+id).then(r=>r.json());if(!['queued','running'].includes(value.status)){if(value.status!=='succeeded')throw Error(JSON.stringify(value));return value;}await new Promise(r=>setTimeout(r,50));}throw Error('任务超时')};
      const mask=await req('/masks',{slot_id:'SLOT_01',draft_revision:draft.revision});await poll('masks',mask.id);
      const candidate=await req('/candidates',{slot_id:'SLOT_01',draft_revision:draft.revision,mask_id:mask.id,auto_apply:true});await poll('candidates',candidate.id);
      await atlasLocalEditor.reload();await AtlasGenerationQueue.refresh();
      return 'local-'+doc.document_id+'-'+candidate.id;
    },prompt);
    const a=await add('A项目');const av=await generate('A保留蓝色草稿');
    const b=await add('B项目');const bv=await generate('B保留绿色草稿');
    assert.equal(a.source_image_id,b.source_image_id,'相同图片上传为两个项目仍须隔离版本');
    const visible=()=>page.locator('.atlas-queue-job').evaluateAll(items=>items.map(el=>el.dataset.jobId));
    assert.deepEqual(await visible(),[bv]);
    await page.evaluate(async id=>{await atlasLocalHost.openDocument(id);await atlasLocalEditor.reload();await AtlasGenerationQueue.refresh()},a.document_id);
    assert.deepEqual(await visible(),[av]);
    await page.evaluate(async id=>{const response=await fetch('/api/atlas/versions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'clear',document_id:id})});if(!response.ok)throw Error(await response.text());await AtlasGenerationQueue.refresh()},a.document_id);
    assert.deepEqual(await visible(),[]);
    const other=await (await page.request.get(base+'/api/atlas/versions?document_id='+b.document_id)).json();assert.deepEqual(other.hidden,[]);
    await page.evaluate(async()=>{await fetch('/api/atlas/versions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'undo',document_id:atlasLocalHost.getDocument().document_id})});await AtlasGenerationQueue.refresh()});
    assert.deepEqual(await visible(),[av]);
    await page.locator('.design-tab-wrap.active .design-tab-close').click();
    await page.waitForFunction(id=>atlasLocalHost.getDocument()?.document_id===id,b.document_id);
    await page.locator('#atlasRecentTasks').click();
    const dialog=page.locator('#atlasRecentTasksDialog');await dialog.waitFor({state:'visible'});
    await dialog.locator(`[data-document-id="${a.document_id}"]`).click();
    await dialog.waitFor({state:'hidden'});
    await page.waitForFunction(()=>atlasLocalEditor.getState()?.drafts.SLOT_01?.prompt==='A保留蓝色草稿');
    assert.equal(await page.evaluate(()=>atlasLocalHost.getDocument().slots.length),1);
    assert(await page.evaluate(()=>!!atlasLocalEditor.getState().active.SLOT_01));
    await page.reload();
    await page.waitForFunction(()=>atlasLocalEditor.getState()?.drafts.SLOT_01?.prompt==='A保留蓝色草稿');
    await page.evaluate(()=>AtlasGenerationQueue.refresh());assert.deepEqual(await visible(),[av]);
    await page.locator('#atlasRecentTasks').click();await dialog.waitFor({state:'visible'});
    await dialog.locator('img').evaluateAll(images=>Promise.all(images.map(img=>img.decode())));
    const output=process.env.ATLAS_TEST_OUTPUT||'本地资料/测试记录/319-重构视界历史/source';await fs.mkdir(output,{recursive:true});
    await page.screenshot({path:path.join(output,'最近任务.png')});
    await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
    // 新设置真实读写同一账号的 Atlas 接口；既有全局设置脚本另有专项测试。
    const settings=await browser.newPage({viewport:{width:1440,height:1000}});settings.on('pageerror',error=>errors.push(error.message));
    await settings.route('**/static/js/app-settings.js?*',route=>route.fulfill({contentType:'application/javascript',body:''}));
    settings.on('dialog',dialog=>dialog.accept());
    await settings.goto(base+'/static/app-settings.html');
    await settings.locator('#settingsSearch').fill('重构视界');
    const retention=settings.locator('#atlasHistoryRetention');await retention.waitFor({state:'visible'});
    await settings.waitForFunction(()=>!document.querySelector('#atlasHistoryRetention').disabled);
    assert.equal(await retention.inputValue(),'7d');
    for(const value of ['30d','forever','none','7d']){
      await retention.selectOption(value);await settings.waitForFunction(()=>!document.querySelector('#atlasHistoryRetention').disabled);
      assert.equal((await (await settings.request.get(base+'/api/atlas/history/settings')).json()).retention,value);
    }
    await settings.locator('#atlasHistoryRefresh').click();await settings.waitForFunction(()=>!document.querySelector('#atlasHistoryRefresh').disabled);
    assert((await settings.locator('#atlasHistoryCache').textContent()).includes('历史缓存'));
    await settings.locator('#atlasHistoryCleanup').click();await settings.waitForFunction(()=>!document.querySelector('#atlasHistoryCleanup').disabled);
    assert.equal((await settings.request.get(base+'/api/atlas/documents/'+a.document_id)).status(),200,'设置页清理保护其他页面打开任务');
    await settings.screenshot({path:path.join(output,'历史设置.png')});
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({status:'passed',projectVersionIsolation:true,sameImageProjectsIsolated:true,scopedClearUndo:true,recentTaskResume:true,reloadDraftAndLayers:true,settings:['none','7d','30d','forever'],cacheUsage:true,manualCleanupProtectsOpenDocuments:true,pageErrors:errors}));
  }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
