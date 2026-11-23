// 正式页面+HTTP接口，测试数据与本地模型替身由 atlas_layers_server.py 提供。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
(async()=>{
  const browser=await chromium.launch({headless:true}),errors=[],failures=[];
  try{
    const page=await browser.newPage({viewport:{width:1560,height:1050}});page.setDefaultTimeout(20000);
    page.on('pageerror',e=>errors.push(e.message));
    page.on('response',r=>{if(r.url().includes('/api/atlas/')&&r.status()>=400&&r.status()!==409)failures.push([r.url(),r.status()]);});
    await page.goto(process.env.ATLAS_TEST_URL||'http://127.0.0.1:8951/');
    await page.waitForFunction(()=>window.atlasLocalHost?.getDocument()&&window.atlasLocalEditor?.getState());
    await page.locator('#templateInput').setInputFiles(path.resolve('atlas-reconstruct-vision/atlas-architecture-package/reference.jpg'));
    await page.waitForFunction(()=>atlasLocalHost.getSlots().length===0&&!document.querySelector('#templateInput').disabled);
    const data=await page.evaluate(async()=>{
      slots.push({id:'01',name:'测试范围',meta:'scene',x:150,y:160,w:300,h:350,z:1,ai:{protected_boxes:[]}});
      state.selected=0;build();select(0,false);const doc=await atlasLocalHost.saveDocument();
      const base='/api/atlas/documents/'+doc.document_id+'/local';
      const request=async(url,body)=>{const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});if(!r.ok)throw Error(await r.text());return r.json();};
      const draft=await fetch(base+'/drafts/SLOT_01',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({prompt:'调整颜色',target:'region',provider_id:'test-provider',model:'test-image-model',expected_revision:0})}).then(r=>r.json());
      async function poll(kind,id){for(let i=0;i<200;i++){const v=await fetch(base+'/'+kind+'/'+id).then(r=>r.json());if(!['queued','running'].includes(v.status)){if(v.status!=='succeeded')throw Error(JSON.stringify(v));return v;}await new Promise(r=>setTimeout(r,50));}throw Error('生成超时');}
      const m=await request(base+'/masks',{slot_id:'SLOT_01',draft_revision:draft.revision});await poll('masks',m.id);
      const c=await request(base+'/candidates',{slot_id:'SLOT_01',draft_revision:draft.revision,mask_id:m.id});await poll('candidates',c.id);
      await atlasLocalEditor.reload();await AtlasGenerationQueue.refresh();
      return{id:doc.document_id,cid:c.id,base,vid:'local-'+doc.document_id+'-'+c.id,bbox:doc.slots[0].bbox};
    });
    // 真实鼠标1.5px抖动：旧实现会改1~数像素，并把候选标成过期。
    const hot=page.locator('.hotspot[data-index="0"]'),r=await hot.boundingBox(),x=r.x+r.width*.4,y=r.y+r.height*.4;
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+1.5,y+1.5);await page.mouse.up();
    await page.waitForFunction(()=>document.querySelector('#canvasArea').dataset.atlasViewMoving!=='true');
    const afterClick=await page.evaluate(async()=>{const doc=await atlasLocalHost.saveDocument();return doc.slots[0].bbox;});
    assert.deepEqual(afterClick,data.bbox,'普通点击不应改写标定范围');
    const candidateUrl=new URL(data.base+'/candidates/'+data.cid,page.url()).href;
    assert.equal((await page.request.get(candidateUrl)).ok(),true);
    assert.equal((await (await page.request.get(candidateUrl)).json()).stale,false);
    const corner=page.locator('.hotspot.active .resize-handle.se'),c=await corner.boundingBox();
    await page.mouse.move(c.x+c.width/2,c.y+c.height/2);await page.mouse.down();await page.mouse.move(c.x+c.width/2+1,c.y+c.height/2+1);await page.mouse.up();
    assert.deepEqual(await page.evaluate(async()=>(await atlasLocalHost.saveDocument()).slots[0].bbox),data.bbox,'点击缩放角不应改变大小');
    // 触控取消应恢复起始范围，不留下已移动但未确认的坐标。
    const cancelled=await hot.boundingBox(),cx=cancelled.x+cancelled.width*.4,cy=cancelled.y+cancelled.height*.4;
    await page.mouse.move(cx,cy);await page.mouse.down();await page.mouse.move(cx+20,cy+10);
    await hot.dispatchEvent('pointercancel',{pointerId:1});await page.mouse.up();
    assert.deepEqual(await page.evaluate(async()=>(await atlasLocalHost.saveDocument()).slots[0].bbox),data.bbox);
    // 实际拖动应改变范围并继续触发过期保护。
    const moved=await hot.boundingBox();await page.mouse.move(moved.x+moved.width*.4,moved.y+moved.height*.4);await page.mouse.down();await page.mouse.move(moved.x+moved.width*.4+14,moved.y+moved.height*.4+8,{steps:5});await page.mouse.up();
    await page.waitForFunction(()=>document.querySelector('#canvasArea').dataset.atlasViewMoving!=='true');
    await page.evaluate(()=>atlasLocalHost.saveDocument());
    assert.equal((await (await page.request.get(candidateUrl)).json()).stale,true);
    assert.equal((await page.request.post(new URL(data.base+'/apply',page.url()).href,{data:{candidate_id:data.cid,expected_revision:0}})).status(),409);
    // 恢复明确相同的原始几何，候选可再次应用；不放宽后端校验。
    await page.evaluate(async bbox=>{Object.assign(slots[0],{x:bbox[0],y:bbox[1],w:bbox[2],h:bbox[3]});build();await atlasLocalHost.saveDocument();await atlasLocalEditor.reload();},data.bbox);
    const apply=await page.request.post(new URL(data.base+'/apply',page.url()).href,{data:{candidate_id:data.cid,expected_revision:0}});assert.equal(apply.status(),200);
    await page.evaluate(async()=>{await atlasLocalEditor.reload();await AtlasGenerationQueue.refresh();});
    const pixelsBefore=await (await page.request.get(new URL(data.base+'/export?revision=1',page.url()).href)).body();
    if(await page.locator('#atlasLocalClose').isVisible())await page.locator('#atlasLocalClose').click();await page.locator('.atlas-queue-handle').click();
    await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
    const card=()=>page.locator('.atlas-queue-job[data-job-id="'+data.vid+'"]');
    await card().click();await page.waitForFunction(()=>document.querySelector('#atlasVersionViewer').dataset.loading==='false');
    await card().locator('..').locator('.atlas-queue-delete').click();await card().waitFor({state:'detached'});
    await page.locator('#atlasVersionViewer').waitFor({state:'hidden'});
    assert.equal((await page.evaluate(()=>atlasLocalEditor.getState())).active.SLOT_01,data.cid);
    await page.reload();await page.waitForFunction(()=>window.atlasLocalEditor?.getState()?.active?.SLOT_01);
    await page.locator('.atlas-queue-handle').click();await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
    assert.equal(await card().count(),0);await page.locator('.atlas-queue-undo').click();await card().waitFor();
    const pixelsAfter=await (await page.request.get(new URL(data.base+'/export?revision=1',page.url()).href)).body();assert.deepEqual(pixelsAfter,pixelsBefore);
    await page.route('**/api/atlas/versions',async route=>{if(route.request().method()==='POST')return route.fulfill({status:503,json:{detail:'测试保存失败'}});await route.continue();});
    await card().locator('..').locator('.atlas-queue-delete').click();
    await page.waitForFunction(()=>document.querySelector('.atlas-queue-error').textContent.includes('测试保存失败'));
    assert.equal(await card().count(),1,'保存失败应保留版本');await page.unroute('**/api/atlas/versions');
    await page.locator('.atlas-queue-clear').click();await page.waitForFunction(()=>!document.querySelector('.atlas-queue-job'));
    assert.equal(await page.locator('.atlas-queue-handle-count').innerText(),'0');
    await page.reload();await page.waitForFunction(()=>window.atlasLocalEditor?.getState());await page.locator('.atlas-queue-handle').click();
    await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
    await page.locator('.atlas-queue-undo').click();await card().waitFor();
    const dir=path.resolve('.codex-artifacts/atlas-version-management');await fs.mkdir(dir,{recursive:true});
    for(const size of [{width:1560,height:1050},{width:1050,height:820},{width:600,height:860}]){
      await page.setViewportSize(size);await page.waitForTimeout(250);
      const layout=await page.evaluate(()=>{const clear=document.querySelector('.atlas-queue-clear'),header=document.querySelector('#atlasSidebarHeader'),list=document.querySelector('.atlas-queue-list');const a=clear.getBoundingClientRect(),b=header.getBoundingClientRect();return{clearVisible:a.width>0&&a.left>=b.left&&a.right<=b.right,listOverflow:list.scrollWidth>list.clientWidth};});
      assert.equal(layout.clearVisible,true,JSON.stringify({size,layout}));assert.equal(layout.listOverflow,false);
      await page.screenshot({path:path.join(dir,size.width+'.png')});
    }
    assert.deepEqual(errors,[]);assert.deepEqual(failures,[[new URL('/api/atlas/versions',page.url()).href,503]]);
    console.log(JSON.stringify({status:'passed',clickJitterPreservesScope:true,resizeJitterAndCancelPreserveScope:true,realDragStillInvalidates:true,deleteAndClearPersist:true,undoAfterReload:true,failedSaveKeepsVersion:true,appliedExportUnchanged:true,layouts:[1560,1050,600],pageErrors:errors,expectedApiFailures:1,unexpectedApiFailures:0}));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
