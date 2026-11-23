// 正式页面+真实HTTP；导入确定性补丁，不提交任何模型生成。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs/promises');
(async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1560,height:1050}}),errors=[],failures=[],generations=[];
  page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.message));
  page.on('response',r=>{if(r.url().includes('/api/atlas/')&&r.status()>=400)failures.push([r.url(),r.status()]);});
  page.on('request',r=>{if(r.method()==='POST'&&/\/local\/(masks|candidates)$|\/jobs\/(prepare|run)$/.test(new URL(r.url()).pathname))generations.push(r.url());});
  await page.goto(process.env.ATLAS_TEST_URL||'http://127.0.0.1:8955/');
  await page.waitForFunction(()=>window.atlasLocalEditor?.getState()&&atlasLocalHost.getDocument());
  await page.locator('#templateInput').setInputFiles(path.resolve('atlas-reconstruct-vision/atlas-architecture-package/reference.jpg'));
  await page.waitForFunction(()=>atlasLocalHost.getSlots().length===0&&!document.querySelector('#templateInput').disabled);
  const data=await page.evaluate(async()=>{
   slots.push({id:'01',name:'上层修改',meta:'scene',x:200,y:200,w:200,h:200,z:1,ai:{protected_boxes:[]}},
    {id:'02',name:'下层修改',meta:'scene',x:150,y:150,w:300,h:300,z:2,ai:{protected_boxes:[]}},
    {id:'03',name:'待生成的标定',meta:'scene',x:500,y:500,w:100,h:100,z:3,ai:{protected_boxes:[]}});
   state.selected=0;build();select(0,false);const doc=await atlasLocalHost.saveDocument(),base='/api/atlas/documents/'+doc.document_id+'/local';
   const candidates={};
   for(const [sid,color,size] of [['SLOT_02','#ff0000',300],['SLOT_01','#0000ff',200]]){
    const canvas=document.createElement('canvas');canvas.width=canvas.height=size;const ctx=canvas.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,size,size);
    const body=new FormData();body.append('image',await new Promise(r=>canvas.toBlob(r,'image/png')),'result.png');body.append('expected_revision','0');
    const r=await fetch(base+'/layers/'+sid+'/import',{method:'POST',body});if(!r.ok)throw Error(await r.text());candidates[sid]=(await r.json()).id;
   }
   await atlasLocalEditor.reload();return {id:doc.document_id,base,candidates};
  });
  async function applied(sid){await page.evaluate(async({id,cid})=>atlasLocalEditor.showOutput({local_document_id:id,local_candidate_id:cid}),{id:data.id,cid:data.candidates[sid]});await page.locator('#atlasLocalCompare [data-apply]').click();await page.waitForFunction(sid=>!!atlasLocalEditor.getState().active[sid],sid);}
  await applied('SLOT_02');await applied('SLOT_01');
  await page.waitForFunction(()=>AtlasLayers.snapshot().preview.ready);
  async function pixel(x=260,y=260){return page.evaluate(async({x,y})=>{const r=await fetch(atlasLocalEditor.getState().export_url),image=await createImageBitmap(await r.blob()),c=document.createElement('canvas');c.width=image.width;c.height=image.height;c.getContext('2d').drawImage(image,0,0);return [...c.getContext('2d').getImageData(x,y,1,1).data];},{x,y});}
  assert.deepEqual(await pixel(),[0,0,255,255]);assert.deepEqual(await pixel(170,170),[255,0,0,255]);
  await page.locator('#atlasLayersHandle').click();await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
  const upper=()=>page.locator('.atlas-edit-layer[data-id="SLOT_01"]');
  assert.equal(await upper().locator('.layer-row>*').first().getAttribute('data-action'),'eye');
  await upper().locator('[data-action=eye]').click();await page.waitForFunction(()=>atlasLocalEditor.getState().layers.SLOT_01.visible===false);
  assert.deepEqual(await pixel(),[255,0,0,255]);
  await upper().locator('[data-action=eye]').click();await page.waitForFunction(()=>atlasLocalEditor.getState().layers.SLOT_01.visible===true);
  assert.deepEqual(await pixel(),[0,0,255,255]);
  // 独立蒙版挖孔，上层孔洞处显示下层效果。
  const mask=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=c.height=200;const x=c.getContext('2d');x.fillStyle='white';x.fillRect(0,0,200,200);x.fillStyle='black';x.fillRect(50,50,20,20);return c.toDataURL().split(',')[1];});
  const chooser=page.waitForEvent('filechooser');await page.locator('#atlasImportMask').click();await (await chooser).setFiles({name:'mask.png',mimeType:'image/png',buffer:Buffer.from(mask,'base64')});
  await page.waitForFunction(()=>!!atlasLocalEditor.getState().layers.SLOT_01.mask_id);
  assert.deepEqual(await pixel(),[255,0,0,255]);assert.deepEqual(await pixel(230,230),[0,0,255,255]);
  await upper().locator('input').evaluate(el=>{el.value='50';el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));});
  await page.waitForFunction(()=>atlasLocalEditor.getState().layers.SLOT_01.opacity===50&&AtlasLayers.snapshot().pending===0);
  assert.deepEqual(await pixel(230,230),[127,0,128,255]);
  const sample=await page.evaluate(()=>{const c=document.querySelector('#atlasLayerPreview'),x=document.createElement('canvas');x.width=c.width;x.height=c.height;x.getContext('2d').drawImage(c,0,0);return [...x.getContext('2d').getImageData(230,230,1,1).data];});
  assert.ok(sample.every((v,i)=>Math.abs(v-[127,0,128,255][i])<=1),JSON.stringify(sample));
  assert.equal(await page.locator('.atlas-edit-layer[data-id="SLOT_03"]').count(),0,'空标定只在槽位中显示');
  await page.locator('#atlasSlotsHandle').click();await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
  await page.locator('.slot-card[data-index="2"] .slot-delete').click();
  await page.waitForFunction(()=>!slots.some(s=>s.id==='03'));
  assert.equal(await page.locator('.atlas-edit-layer[data-id="SLOT_03"]').count(),0);
  await page.locator('#atlasLayersHandle').click();await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
  // 删除最后一个框后，新框不复用其编号；撤销删除仍保留后来创建的框。
  await page.locator('#atlasShowComposite').click();await page.locator('#cutBtn').click();const r=await page.locator('#artboard').boundingBox();
  await page.mouse.move(r.x+r.width*.65,r.y+r.height*.65);await page.mouse.down();await page.mouse.move(r.x+r.width*.8,r.y+r.height*.8,{steps:4});await page.mouse.up();
  await page.locator('#confirmCutBtn').click();assert.equal(await page.locator('#cutModal').count(),0);
  await page.waitForFunction(()=>slots.some(s=>s.id==='04'));await page.evaluate(()=>atlasLocalHost.saveDocument());
  await page.locator('#undoBtn').click();await page.waitForFunction(()=>slots.some(s=>s.id==='03')&&slots.some(s=>s.id==='04'));
  await page.locator('#atlasLayersHandle').click();await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
  if(await page.locator('#atlasLayers').isVisible()===false)await page.locator('#atlasLayersHandle').click();
  // 标定删除/刷新撤销后，原先绑定的参考素材也要恢复，后续保存不得丢绑定。
  const bound=await page.evaluate(async()=>{const i=slots.findIndex(s=>s.id==='01'),response=await fetch('/reference.jpg'),file=new File([await response.blob()],'reference.jpg',{type:'image/jpeg'});putFile(i,file);const doc=await atlasLocalHost.saveDocument();return doc.reference_bindings.SLOT_01;});
  assert.ok(bound);
  const before=await pixel(230,230);
  await upper().locator('[data-action=delete]').click();await page.waitForFunction(()=>!slots.some(s=>s.id==='01'));
  assert.deepEqual(await pixel(230,230),[255,0,0,255]);
  await page.reload();await page.waitForFunction(()=>window.atlasLocalEditor?.getState()?.removed_slots?.SLOT_01);
  await page.locator('#undoBtn').click();await page.waitForFunction(()=>slots.some(s=>s.id==='01')&&atlasLocalEditor.getState().active.SLOT_01);
  assert.deepEqual(await pixel(230,230),before);assert.equal(await page.evaluate(()=>atlasLocalEditor.getState().layers.SLOT_01.opacity),50);
  await page.waitForFunction(()=>!!state.files[slots.findIndex(s=>s.id==='01')]);
  assert.equal(await page.evaluate(async()=>(await atlasLocalHost.saveDocument()).reference_bindings.SLOT_01),bound);
  await page.locator('#redoBtn').click();await page.waitForFunction(()=>!slots.some(s=>s.id==='01'));
  await page.locator('#undoBtn').click();await page.waitForFunction(()=>slots.some(s=>s.id==='01'));
  await page.locator('#atlasLayersHandle').click();await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
  await page.route('**/local/layers/SLOT_04/delete',route=>route.fulfill({status:503,json:{detail:'测试删除失败'}}));
  await page.locator('#atlasSlotsHandle').click();await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
  await page.locator('.slot-card').filter({has:page.locator('[aria-label="删除 SLOT_04"]')}).locator('.slot-delete').click();await page.waitForFunction(()=>document.querySelector('#toast').textContent.includes('测试删除失败'));
  assert.equal(await page.evaluate(()=>slots.some(s=>s.id==='04')),true);await page.unroute('**/local/layers/SLOT_04/delete');
  await page.locator('#atlasLayersHandle').click();await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
  await page.locator('#atlasShowComposite').click();assert.equal(await page.locator('#canvasArea').evaluate(e=>e.classList.contains('atlas-focus-active')),false);
  const output=path.resolve('.codex-artifacts/atlas-layer-stack-deletion');await fs.mkdir(output,{recursive:true});await page.screenshot({path:path.join(output,'stack.png')});
  await page.setViewportSize({width:1050,height:820});await page.waitForTimeout(200);await page.screenshot({path:path.join(output,'compact.png')});
  assert.deepEqual(errors,[]);assert.equal(failures.length,1);assert.equal(failures[0][1],503);assert.deepEqual(generations,[]);
  const report={status:'passed',singleApplyOverlap:true,eyeBeforeThumbnail:true,maskHoleRevealsLowerLayer:true,opacityPreviewAndExport:true,deleteUnappliedAnnotation:true,deletedIdsNotReused:true,undoPreservesNewAnnotations:true,deleteAppliedLayer:true,undoAfterReloadRestoresMaskOpacityAndPixels:true,referenceBindingRestored:true,redo:true,failedDeletePreservesAnnotation:true,showAllComposite:true,pageErrors:errors,expectedApiFailures:1,externalModelCalls:0};
  await fs.writeFile(path.join(output,'verification.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
