// 正式页面与HTTP接口：新建框、慢速保存、草稿/图层操作与刷新持久化。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
(async()=>{
  const browser=await chromium.launch({headless:true}),failures=[],errors=[];
  try{
    const page=await browser.newPage({viewport:{width:1560,height:1050}});
    page.setDefaultTimeout(15000);page.on('pageerror',error=>errors.push(error.message));
    page.on('response',async response=>{if(response.url().includes('/api/atlas/')&&response.status()>=400)failures.push({url:response.url(),status:response.status(),body:await response.text()});});
    await page.goto(process.env.ATLAS_TEST_URL||'http://127.0.0.1:8950/');
    await page.waitForFunction(()=>window.AtlasLayers?.snapshot().configs.length===9);
    await page.locator('#templateInput').setInputFiles(path.resolve('atlas-reconstruct-vision/atlas-architecture-package/reference.jpg'));
    await page.waitForFunction(()=>atlasLocalHost.getSlots().length===0&&!document.querySelector('#templateInput').disabled);
    // 模拟慢磁盘/网络，保证草稿防抖比标定文档保存更早到期。
    await page.route('**/api/atlas/documents/*',async route=>{
      if(route.request().method()==='PUT')await new Promise(resolve=>setTimeout(resolve,950));
      await route.continue();
    });
    async function addBox(){
      await page.locator('#cutBtn').click();
      const r=await page.locator('#artboard').boundingBox();
      await page.mouse.move(r.x+r.width*.2,r.y+r.height*.2);await page.mouse.down();
      await page.mouse.move(r.x+r.width*.55,r.y+r.height*.55,{steps:5});await page.mouse.up();
      await page.locator('#confirmCutBtn').click();await page.locator('#bindCutBtn').click();
    }
    await addBox();
    await page.evaluate(()=>atlasLocalEditor.open('SLOT_01',500,250));
    const draftSaved=page.waitForResponse(response=>response.url().endsWith('/local/drafts/SLOT_01')&&response.request().method()==='PUT');
    await page.locator('#atlasLocalPrompt').fill('保留五官，调整背景颜色');
    assert.equal((await draftSaved).status(),200);
    await page.evaluate(()=>atlasLocalEditor.reload());
    assert.equal(await page.locator('#atlasLocalPrompt').inputValue(),'保留五官，调整背景颜色');
    await page.locator('#atlasLocalClose').click();await page.locator('#fitViewBtn').click();
    await page.waitForFunction(()=>document.querySelector('#canvasArea').dataset.atlasViewMoving!=='true');
    await addBox();
    await page.locator('#atlasLayersHandle').click();
    await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
    await page.locator('[data-id="SLOT_02"] [data-action=eye]').click();
    await page.waitForFunction(()=>atlasLocalEditor.getState()?.layers?.SLOT_02?.visible===false);
    await page.waitForFunction(()=>AtlasLayers.snapshot().pending===0);
    const before=await page.evaluate(async()=>{
      const id=atlasLocalHost.getDocument().document_id;
      return await fetch('/api/atlas/documents/'+id).then(response=>response.json());
    });
    assert.deepEqual(before.slots.map(slot=>slot.slot_id),['SLOT_01','SLOT_02']);
    await page.reload();
    await page.waitForFunction(()=>atlasLocalHost?.getSlots().length===2&&atlasLocalEditor?.getState()?.layers?.SLOT_02?.visible===false);
    assert.equal(await page.evaluate(()=>atlasLocalEditor.getState().drafts.SLOT_01.prompt),'保留五官，调整背景颜色');
    const autoSaved=page.waitForResponse(response=>response.request().method()==='PUT'&&/\/api\/atlas\/documents\/[^/]+$/.test(new URL(response.url()).pathname));
    await addBox();assert.equal((await autoSaved).status(),200);
    await page.reload();await page.waitForFunction(()=>atlasLocalHost?.getSlots().length===3);
    // 真正不存在的框仍由后端拒绝；不得通过放宽校验掩盖同步错误。
    const id=await page.evaluate(()=>atlasLocalHost.getDocument().document_id);
    const missing=await page.request.put(new URL('/api/atlas/documents/'+id+'/local/drafts/SLOT_99',page.url()).href,{data:{prompt:'不存在的标定',expected_revision:0}});
    assert.equal(missing.status(),409);
    assert.deepEqual(errors,[]);assert.deepEqual(failures,[]);
    console.log(JSON.stringify({status:'passed',newBoxDraft:true,slowDocumentSave:true,newBoxLayerVisibility:true,autoSavedWithoutEditing:true,persistedAfterReload:true,missingSlotRejected:true,pageErrors:errors,apiFailures:failures}));
  }catch(error){console.error(error);console.error(JSON.stringify({pageErrors:errors,apiFailures:failures}));process.exitCode=1;}
  finally{await browser.close();}
})();
