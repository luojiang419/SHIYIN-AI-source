// 正式页面和草稿/生成HTTP接口；多平台清单由隔离测试服务提供。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs/promises');
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1560,height:1050}}),errors=[],failures=[],calls=[];page.setDefaultTimeout(20000);
    page.on('pageerror',e=>errors.push(e.message));page.on('response',r=>{if(r.url().includes('/api/atlas/')&&r.status()>=400)failures.push([r.url(),r.status()]);});
    page.on('request',r=>{if(r.method()==='POST'&&r.url().endsWith('/jobs/prepare'))calls.push(r.postDataJSON());});
    await page.goto(process.env.ATLAS_TEST_URL||'http://127.0.0.1:8953/');
    await page.waitForFunction(()=>window.atlasLocalHost?.getDocument()&&window.atlasLocalEditor?.getState());
    await page.locator('#templateInput').setInputFiles(path.resolve('atlas-reconstruct-vision/atlas-architecture-package/reference.jpg'));
    await page.waitForFunction(()=>atlasLocalHost.getSlots().length===0&&!document.querySelector('#templateInput').disabled);
    await page.evaluate(async()=>{slots.push({id:'01',name:'平台测试',meta:'scene',x:100,y:100,w:200,h:300,z:1,ai:{protected_boxes:[]}});state.selected=0;build();select(0,false);await atlasLocalHost.saveDocument();await atlasLocalEditor.reload();});
    await page.locator('#exportBtn').click();await page.locator('#generationSettingsDialog').waitFor({state:'visible'});
    const ids=await page.locator('#generationProvider option').evaluateAll(items=>items.map(o=>o.value));
    assert.deepEqual(ids,['shiying','openai','local-qwen-image','codex','mixed','disabled','unconfigured']);
    assert.equal(await page.locator('#generationProvider option[value="disabled"]').evaluate(o=>o.disabled),true);
    assert.equal(await page.locator('#generationProvider option[value="unconfigured"]').evaluate(o=>o.disabled),true);
    assert.equal(await page.locator('#generationProvider option[value="local-qwen-image"]').evaluate(o=>o.disabled),false);
    await page.locator('#generationProvider').selectOption('openai');assert.deepEqual(await page.locator('#generationModel option').allTextContents(),['gpt-image-2','other-image']);
    await page.locator('#generationModel').selectOption('other-image');await page.locator('#generationResolution').selectOption('4K');await page.locator('#generationSave').click();
    await page.evaluate(()=>atlasLocalEditor.open('SLOT_01',450,300));await page.locator('#atlasLocalParams').click();
    await page.waitForFunction(()=>document.querySelector('#atlasLocalProvider').value==='openai');
    assert.equal(await page.locator('#atlasLocalModel').inputValue(),'other-image');assert.equal(await page.locator('#atlasLocalResolution').inputValue(),'4K');
    assert.deepEqual(await page.locator('#atlasLocalProvider option').evaluateAll(items=>items.map(o=>o.value)),ids);
    await page.locator('#atlasLocalProvider').selectOption('mixed');assert.deepEqual(await page.locator('#atlasLocalModel option').allTextContents(),['openai-image','gemini-override']);
    await page.locator('#atlasLocalProvider').selectOption('local-qwen-image');assert.equal(await page.locator('#atlasLocalModel').inputValue(),'qwen-image');
    await page.locator('#atlasLocalTarget').selectOption('region');await page.locator('#atlasLocalPrompt').fill('只改当前范围的颜色');await page.locator('#atlasLocalSave').click();
    await page.waitForFunction(()=>atlasLocalEditor.getState()?.drafts?.SLOT_01?.provider_id==='local-qwen-image');
    // 参数面板再次展开重新获取列表；新增平台不要求刷新整页，保留当前草稿选择。
    await page.locator('#atlasLocalParams').click();let capReads=0;
    await page.route('**/api/atlas/capabilities',async route=>{capReads++;const response=await route.fetch(),cap=await response.json();cap.generation_options.push({id:'newly-configured',name:'新增平台',models:['new-image'],configured:true});await route.fulfill({response,json:cap});});
    await page.locator('#atlasLocalParams').click();await page.locator('#atlasLocalProvider option[value="newly-configured"]').waitFor({state:'attached'});
    assert.ok(capReads>0);assert.equal(await page.locator('#atlasLocalProvider').inputValue(),'local-qwen-image');await page.unroute('**/api/atlas/capabilities');
    await page.locator('#atlasLocalGenerate').click();await page.waitForFunction(()=>atlasLocalEditor.getState()?.candidates.some(c=>c.status==='succeeded'),{timeout:30000});
    const candidate=await page.evaluate(()=>atlasLocalEditor.getState().candidates.find(c=>c.status==='succeeded'));
    assert.equal(candidate.draft.provider_id,'local-qwen-image');assert.equal(candidate.draft.model,'qwen-image');
    assert.equal(candidate.draft.resolution,'4K');await page.keyboard.press('Escape');
    await page.locator('#atlasLayersHandle').click();await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
    await page.locator('#atlasGenerate').click();await page.waitForFunction(()=>atlasLocalEditor.getState()?.candidates.some(c=>c.batch_job_id&&c.status==='succeeded'),{timeout:30000});
    assert.equal(calls.length,1);assert.equal(calls[0].provider_id,'openai');assert.equal(calls[0].model,'other-image');assert.equal(calls[0].resolution,'4K');
    await page.reload();await page.waitForFunction(()=>window.atlasLocalEditor?.getState()?.drafts?.SLOT_01);
    await page.evaluate(()=>atlasLocalEditor.open('SLOT_01',450,300));await page.locator('#atlasLocalParams').click();
    await page.waitForFunction(()=>document.querySelector('#atlasLocalProvider').value==='local-qwen-image');assert.equal(await page.locator('#atlasLocalModel').inputValue(),'qwen-image');
    assert.equal(await page.locator('#atlasLocalPrompt').inputValue(),'只改当前范围的颜色');
    const out=path.resolve('.codex-artifacts/atlas-image-providers');await fs.mkdir(out,{recursive:true});await page.screenshot({path:path.join(out,'providers.png')});
    assert.deepEqual(errors,[]);assert.deepEqual(failures,[]);
    const report={status:'passed',providerIds:ids,unavailableReasons:true,keylessPlatformSelectable:true,modelLinkage:true,refreshWithoutReload:true,localGenerationProvider:candidate.draft.provider_id,batchGenerationProvider:calls[0].provider_id,draftRestored:true,pageErrors:errors,apiFailures:failures};
    await fs.writeFile(path.join(out,'verification.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
