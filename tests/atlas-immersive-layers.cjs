// 正式页面+真实HTTP：自动显示、撤销重做、版本标题对比、导入与刷新。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
(async()=>{
 const browser=await chromium.launch({headless:true});
 const errors=[],failures=[],requests=[];
 try{
  const page=await browser.newPage({viewport:{width:1560,height:1050}});page.setDefaultTimeout(20000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('response',r=>{if(r.url().includes('/api/atlas/')&&r.status()>=400&&!(r.status()===409&&r.url().endsWith('/local/layers')))failures.push([r.status(),r.url()]);});
  page.on('request',r=>{if(r.method()==='POST')requests.push({url:new URL(r.url()).pathname,body:r.headers()['content-type']?.includes('application/json')?r.postDataJSON():null});});
  const out=path.resolve('.codex-artifacts/atlas-immersive-layers-20261017');await fs.mkdir(out,{recursive:true});
  await page.goto(process.env.ATLAS_TEST_URL||'http://127.0.0.1:8956/');
  await page.waitForFunction(()=>window.atlasLocalHost?.getDocument()&&window.atlasLocalEditor?.getState());
  await page.locator('#templateInput').setInputFiles(path.resolve('atlas-reconstruct-vision/atlas-architecture-package/reference.jpg'));
  await page.waitForFunction(()=>atlasLocalHost.getSlots().length===0&&!document.querySelector('#templateInput').disabled);
  await page.evaluate(async()=>{
   slots.push({id:'01',name:'左侧',meta:'scene',x:70,y:80,w:200,h:250,z:1,ai:{protected_boxes:[]}},
    {id:'02',name:'右侧',meta:'scene',x:430,y:100,w:220,h:300,z:2,ai:{protected_boxes:[]}});
   build();select(0,false);await atlasLocalHost.saveDocument();await atlasLocalEditor.reload();
   await atlasLocalEditor.open('SLOT_01',400,300);
  });
  assert.equal(await page.locator('#atlasInspectorToggle').count(),0);
  assert.equal(await page.locator('#atlasInspector').isVisible(),false);
  assert.equal(await page.locator('#atlasSidebarRail>button').count(),3);
  assert.equal(await page.locator('#atlasApplyAll,[data-action=apply]').count(),0);
  await page.locator('#atlasLocalParams').click();await page.locator('#atlasLocalTarget').selectOption('region');await page.locator('#atlasLocalParams').click();
  const generate=async(prompt,previous)=>{
   await page.locator('#atlasLocalPrompt').fill(prompt);await page.locator('#atlasLocalGenerate').click();
   await page.waitForFunction(old=>{const s=atlasLocalEditor.getState();return !!s?.active.SLOT_01&&s.active.SLOT_01!==old;},previous);
   await page.waitForFunction(()=>!document.querySelector('#atlasLocalGenerate').disabled);
   assert.equal(await page.locator('.atlas-queue-preview.show,dialog[open],#atlasVersionViewer.show').count(),0);
   return page.evaluate(()=>atlasLocalEditor.getState().active.SLOT_01);
  };
  const first=await generate('此处改成蓝色',null);
  assert.equal(await page.locator('#atlasInspector .atlas-local-card').count(),0);
  await page.locator('#atlasLayersHandle').click();await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
  await page.locator('#atlasLayerUndo').click();await page.waitForFunction(()=>!atlasLocalEditor.getState().active.SLOT_01);
  await page.locator('#atlasLayerRedo').click();await page.waitForFunction(cid=>atlasLocalEditor.getState().active.SLOT_01===cid,first);
  const second=await generate('此处改成绿色',first);
  // 自动显示带来的修订变化可在配置保存中重试一次，不丢失当前拖动值。
  let conflicts=0;
  await page.route('**/local/layers',async route=>{if(route.request().method()==='PUT'&&conflicts===0){conflicts++;return route.fulfill({status:409,json:{detail:'测试：生成完成导致修订变化'}});}await route.continue();});
  await page.locator('.atlas-edit-layer[data-id="SLOT_01"] input[type=range]').evaluate(el=>{el.value='43';el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));});
  await page.waitForFunction(()=>AtlasLayers.snapshot().pending===0&&atlasLocalEditor.getState().layers.SLOT_01.opacity===43);
  assert.equal(conflicts,1);await page.unroute('**/local/layers');
  await page.locator('.atlas-queue-handle').click();await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
  const compare=page.locator('#atlasSidebarHeader .atlas-queue-compare');assert.equal(await compare.isEnabled(),true);
  const titleBox=await page.locator('#atlasSidebarTitle').boundingBox(),compareBox=await compare.boundingBox();
  assert.ok(compareBox.x>=titleBox.x+titleBox.width,'对比入口位于生成版本标题右侧');
  await compare.click();await page.locator('#atlasLocalCompare[open]').waitFor();
  const current=await page.evaluate(()=>atlasLocalEditor.getState().candidates.find(c=>c.id===atlasLocalEditor.getState().active.SLOT_01));
  assert.equal(await page.locator('#atlasLocalCompare [data-candidate]').getAttribute('src'),current.preview_url);
  assert.equal(await page.locator('#atlasLocalCompare [data-apply]').isVisible(),false);
  await page.waitForFunction(()=>document.querySelector('#atlasLocalCompare [data-candidate]').complete);
  await page.screenshot({path:path.join(out,'compare-desktop.png')});
  await page.locator('#atlasLocalCompare .local-result-history button').last().click();
  assert.equal(await page.evaluate(()=>atlasLocalEditor.getState().active.SLOT_01),second,'只对比历史版本不改变画布');
  await page.locator('#atlasLocalCompare [data-close]').first().click();
  await page.locator('#atlasLayersHandle').click();await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
  assert.equal(await page.locator('.atlas-edit-layer[data-id="SLOT_02"]').count(),0,'未生成标定不进入图层列表');
  await page.evaluate(()=>select(slots.findIndex(s=>s.id==='02'),false));
  const chooser=page.waitForEvent('filechooser');await page.locator('#atlasImportResult').click();await (await chooser).setFiles(path.resolve('atlas-reconstruct-vision/atlas-architecture-package/reference.jpg'));
  await page.waitForFunction(()=>!!atlasLocalEditor.getState().active.SLOT_02);
  const active=await page.evaluate(()=>atlasLocalEditor.getState().active);
  for(const size of [{width:1050,height:820},{width:600,height:860}]){
   await page.setViewportSize(size);await page.locator('.atlas-queue-handle').click();
   await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
   assert.ok(await page.locator('#atlasSidebarHeader').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
   await page.screenshot({path:path.join(out,'versions-'+size.width+'.png')});
  }
  await page.reload();await page.waitForFunction(()=>window.atlasLocalEditor?.getState()?.active?.SLOT_02);
  assert.deepEqual(await page.evaluate(()=>atlasLocalEditor.getState().active),active);
  assert.equal(await page.locator('#atlasInspectorToggle,#atlasApplyAll,[data-action=apply]').count(),0);
  const generations=requests.filter(r=>r.url.endsWith('/candidates'));
  assert.equal(generations.length,2);assert.ok(generations.every(r=>r.body.auto_apply===true));
  assert.equal(requests.filter(r=>r.url.endsWith('/apply')).length,0);
  assert.deepEqual(errors,[]);assert.deepEqual(failures,[]);
  const result={status:'passed',retiredProperties:true,automaticDisplay:true,undoRedo:true,versionHeaderCompare:true,
   comparisonDoesNotChangeCanvas:true,automaticImport:true,configConflictRetried:true,reloadRecovery:true,
   generationRequests:generations.length,applyRequests:0,pageErrors:errors,apiFailures:failures};
  await fs.writeFile(path.join(out,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
