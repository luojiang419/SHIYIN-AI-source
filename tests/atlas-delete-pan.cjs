// 正式页面与真实HTTP：Del复用可撤销删除；框选模式中平移不能修改选区或已有标定。
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {chromium}=require('playwright');
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1560,height:1050},reducedMotion:'reduce'});
    const errors=[],failures=[],deletions=[],generations=[];
    page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));
    page.on('response',r=>{if(r.url().includes('/api/atlas/')&&r.status()>=400)failures.push(r.status());});
    page.on('request',r=>{if(r.method()!=='POST')return;const p=new URL(r.url()).pathname;
      if(/\/layers\/SLOT_\d+\/delete$/.test(p))deletions.push(p);
      if(/\/local\/(masks|candidates)$|\/jobs\/(prepare|run)$/.test(p))generations.push(p);
    });
    await page.goto(process.env.ATLAS_TEST_URL||'http://127.0.0.1:8950/');
    await page.waitForFunction(()=>window.atlasLocalEditor?.getState()&&atlasLocalHost.getDocument());
    await page.locator('#templateInput').setInputFiles(path.resolve('atlas-reconstruct-vision/atlas-architecture-package/reference.jpg'));
    await page.waitForFunction(()=>atlasLocalHost.getSlots().length===0&&!document.querySelector('#templateInput').disabled);
    await page.evaluate(async()=>{
      for(const [id,x,y] of [['01',80,100],['02',300,350],['03',500,600]])slots.push({id,key:'shortcut-'+id,name:'快捷键标定 '+id,meta:'scene',x,y,w:120,h:140,z:Number(id),anchor:'中心锚点',ai:{protected_boxes:[]}});
      state.selected=0;build();select(0,false);await atlasLocalHost.saveDocument();await atlasLocalEditor.reload();
    });
    const geometry=()=>page.evaluate(()=>slots.map(s=>[s.id,s.x,s.y,s.w,s.h]));
    const snapshot=()=>page.evaluate(()=>({camera:[state.panX,state.panY],draft:state.draftCut?{...state.draftCut}:null,selected:state.selected,cutMode:state.cutMode}));
    const point=async(x,y)=>page.evaluate(({x,y})=>{const r=document.querySelector('#artboard').getBoundingClientRect();return{x:r.left+x/canvas.width*r.width,y:r.top+y/canvas.height*r.height};},{x,y});
    const before=await geometry();
    await page.locator('#cutBtn').click();
    async function pan(button,ctrl,position,releaseModifier=false){
      const from=await snapshot(),p=position||await point(230,480),dx=34,dy=22;
      if(ctrl)await page.keyboard.down('Control');
      await page.mouse.move(p.x,p.y);await page.mouse.down({button});
      assert.equal(await page.evaluate(()=>state.panning),true);
      await page.mouse.move(p.x+dx/2,p.y+dy/2,{steps:3});
      if(ctrl&&releaseModifier)await page.keyboard.up('Control');
      await page.mouse.move(p.x+dx,p.y+dy,{steps:3});await page.mouse.up({button});
      if(ctrl&&!releaseModifier)await page.keyboard.up('Control');
      const to=await snapshot();
      assert.ok(Math.abs(to.camera[0]-from.camera[0]-dx)<.01&&Math.abs(to.camera[1]-from.camera[1]-dy)<.01,JSON.stringify({from:from.camera,to:to.camera}));
      assert.deepEqual(to.draft,from.draft);assert.equal(to.cutMode,from.cutMode);assert.equal(to.selected,from.selected);
      assert.equal(await page.evaluate(()=>state.panning),false);
    }
    await pan('middle',false);await pan('left',true,undefined,true);
    assert.deepEqual(await geometry(),before);assert.equal(await page.evaluate(()=>state.draftCut),null);
    // 普通左键仍可框选，之后两种临时平移都保留这份草稿。
    const a=await point(450,150),b=await point(650,300);
    await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(b.x,b.y,{steps:5});await page.mouse.up();
    assert.equal(await page.locator('#confirmCutBtn').isEnabled(),true);
    const draft=(await snapshot()).draft;
    await pan('middle',false);await pan('left',true);
    assert.deepEqual((await snapshot()).draft,draft);assert.deepEqual(await geometry(),before);
    await page.locator('#confirmCutBtn').click();
    await page.waitForFunction(()=>slots.length===4);await page.evaluate(()=>atlasLocalHost.saveDocument());
    const fresh=await page.evaluate(()=>slots.at(-1));assert.deepEqual([fresh.x,fresh.y,fresh.w,fresh.h],[draft.x,draft.y,draft.w,draft.h]);
    // 普通模式在标定框上使用中键/Ctrl拖动，也只能平移，不能挪框或触发聚焦。
    const four=await geometry();await pan('middle',false,await point(110,160));await pan('left',true,await point(110,160));
    assert.deepEqual(await geometry(),four);
    // 输入中Del编辑文本；点击另一个框后必须把键盘焦点带回标定。
    await page.evaluate(async()=>{select(0,false);await atlasLocalEditor.open('SLOT_01',600,200);});
    await page.locator('#atlasLocalPrompt').fill('abc');await page.keyboard.press('Home');await page.keyboard.press('Delete');
    assert.equal(await page.locator('#atlasLocalPrompt').inputValue(),'bc');assert.equal(deletions.length,0);
    await page.locator('.hotspot[data-index="2"]').click({position:{x:25,y:40}});
    assert.equal(await page.evaluate(()=>!!document.activeElement.closest('.hotspot')),true);
    await page.evaluate(()=>{
      document.dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',repeat:true,bubbles:true}));
      document.dispatchEvent(new KeyboardEvent('keydown',{key:'Delete',isComposing:true,bubbles:true}));
    });assert.equal(deletions.length,0);
    await page.route('**/local/layers/SLOT_03/delete',async route=>{await new Promise(r=>setTimeout(r,200));await route.continue();});
    await page.keyboard.press('Delete');await page.keyboard.press('Delete');
    await page.waitForFunction(()=>!slots.some(s=>s.id==='03'));
    assert.equal(deletions.length,1);await page.unroute('**/local/layers/SLOT_03/delete');
    await page.locator('#undoBtn').click();await page.waitForFunction(()=>slots.some(s=>s.id==='03'));
    // Del删除已应用框，撤销必须恢复同一效果及像素。
    const applied=await page.evaluate(async()=>{
      const id=atlasLocalHost.getDocument().document_id,base='/api/atlas/documents/'+id+'/local';
      const c=document.createElement('canvas');c.width=120;c.height=140;c.getContext('2d').fillStyle='blue';c.getContext('2d').fillRect(0,0,120,140);
      const body=new FormData();body.append('image',await new Promise(r=>c.toBlob(r,'image/png')),'patch.png');body.append('expected_revision',atlasLocalEditor.getState().revision);
      const candidate=await fetch(base+'/layers/SLOT_01/import',{method:'POST',body}).then(r=>r.json());
      const r=await fetch(base+'/apply',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({candidate_id:candidate.id,expected_revision:atlasLocalEditor.getState().revision})});
      if(!r.ok)throw Error(await r.text());atlasLocalEditor.acceptState(id,await r.json());return candidate.id;
    });
    const exportHash=()=>page.evaluate(async()=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await fetch(atlasLocalEditor.getState().export_url).then(r=>r.arrayBuffer())))).join(','));
    const appliedPixels=await exportHash();
    await page.locator('.hotspot[data-index="0"]').click({position:{x:25,y:40}});await page.keyboard.press('Delete');
    await page.waitForFunction(()=>!slots.some(s=>s.id==='01'));assert.equal(await page.evaluate(()=>atlasLocalEditor.getState().active.SLOT_01),undefined);
    await page.reload();await page.waitForFunction(()=>atlasLocalEditor?.getState()?.removed_slots?.SLOT_01);
    await page.locator('#undoBtn').click();await page.waitForFunction(()=>!!atlasLocalEditor.getState().active.SLOT_01);
    assert.equal(await page.evaluate(()=>atlasLocalEditor.getState().active.SLOT_01),applied);assert.equal(await exportHash(),appliedPixels);
    // 弹窗/版本浏览中不删除标定，失败则保留框与效果。
    await page.locator('#exportBtn').click();await page.locator('#generationSettingsDialog').waitFor({state:'visible'});
    const noDelete=deletions.length;await page.keyboard.press('Delete');assert.equal(deletions.length,noDelete);
    await page.keyboard.press('Escape');await page.locator('#generationSettingsDialog').waitFor({state:'hidden'});
    await page.evaluate(()=>{AtlasGenerationQueue.upsert({job_id:'delete-guard',status:'succeeded',created_at:Date.now()/1000,groups:[{slot_ids:['SLOT_01']}],output_url:'/reference.jpg'});AtlasGenerationQueue.show('delete-guard');});
    await page.locator('#atlasVersionViewer').waitFor({state:'visible'});await page.keyboard.press('Delete');assert.equal(deletions.length,noDelete);
    await page.keyboard.press('Escape');await page.locator('#atlasVersionViewer').waitFor({state:'hidden'});
    await page.route('**/local/layers/SLOT_02/delete',route=>route.fulfill({status:503,json:{detail:'测试删除失败'}}));
    await page.evaluate(()=>select(slots.findIndex(s=>s.id==='02'),false));await page.locator('#canvasArea').click({position:{x:12,y:120}});
    await page.keyboard.press('Delete');await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('测试删除失败'));
    assert.equal(await page.evaluate(()=>slots.some(s=>s.id==='02')),true);assert.equal(await page.evaluate(()=>atlasLocalEditor.getState().active.SLOT_01),applied);
    await page.unroute('**/local/layers/SLOT_02/delete');
    await fs.mkdir('.codex-artifacts/atlas-delete-pan',{recursive:true});
    await page.screenshot({path:'.codex-artifacts/atlas-delete-pan/after-undo.png'});
    assert.deepEqual(errors,[]);assert.deepEqual(failures,[503]);assert.deepEqual(generations,[]);
    const report={status:'passed',middlePanInSelection:true,ctrlPanInSelection:true,modifierReleaseDuringPan:true,selectionDraftPreserved:true,normalSelectionStillWorks:true,panDoesNotMoveAnnotations:true,deleteSelected:true,typingAndImeSafe:true,repeatedDeleteSafe:true,deleteAppliedAndUndoAfterReload:true,undoRestoresPixels:true,dialogAndVersionGuard:true,failedDeleteKeepsFrame:true,externalModelCalls:0,pageErrors:errors};
    await fs.writeFile('.codex-artifacts/atlas-delete-pan/result.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
