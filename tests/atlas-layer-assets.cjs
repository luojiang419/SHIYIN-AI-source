const {chromium}=require('playwright');
const assert=require('node:assert/strict');
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1560,height:1050}}),errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(15000);
    await page.goto('http://127.0.0.1:8950/');await page.waitForFunction(()=>window.AtlasLayers?.snapshot().configs.length===9);
    await page.locator('#atlasSlotsHandle').click();await page.locator('#atlasSidebarPin').click();await page.locator('.slot-card').nth(4).locator('.slot-copy').click();await page.waitForFunction(()=>document.querySelector('#canvasArea').dataset.atlasViewMoving==='false');
    await page.locator('#atlasLayersHandle').click();await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
    await page.locator('#atlasBrush').click();await page.waitForFunction(()=>window.AtlasLayers.isPainting());
    const point=await page.evaluate(()=>{const s=slots[state.selected],r=document.querySelector('#artboard').getBoundingClientRect(),scale=r.width/canvas.width;return{x:r.left+(s.x+s.w/2)*scale,y:r.top+(s.y+s.h/2)*scale};});
    await page.mouse.move(point.x,point.y);await page.mouse.down();await page.mouse.move(point.x+6,point.y+4,{steps:3});await page.mouse.up();
    await page.waitForFunction(()=>atlasLocalEditor.getState().layers?.SLOT_05?.mask_id);await page.locator('#atlasBrush').click();
    const mask=await page.evaluate(async()=>{const cfg=atlasLocalEditor.getState().layers.SLOT_05,img=new Image();img.src=cfg.mask_url;await img.decode();const s=slots[4],c=document.createElement('canvas');c.width=img.width;c.height=img.height;c.getContext('2d').drawImage(img,0,0);return c.getContext('2d').getImageData(Math.floor(s.x+s.w/2),Math.floor(s.y+s.h/2),1,1).data[0];});assert.equal(mask,0);
    const payload=await page.evaluate(()=>{const s=slots[4],c=document.createElement('canvas');c.width=s.w;c.height=s.h;const x=c.getContext('2d');x.fillStyle='#df8b40';x.fillRect(0,0,c.width,c.height);return c.toDataURL().split(',')[1];});
    const chooser=page.waitForEvent('filechooser');await page.locator('#atlasImportResult').click();await (await chooser).setFiles({name:'region.png',mimeType:'image/png',buffer:Buffer.from(payload,'base64')});
    await page.waitForFunction(()=>atlasLocalEditor.getState().candidates.length===1);assert.deepEqual(await page.evaluate(()=>atlasLocalEditor.getState().active),{});
    await page.locator('.atlas-edit-layer[data-id="SLOT_05"] [data-action=apply]').click();await page.waitForFunction(()=>!!atlasLocalEditor.getState().active.SLOT_05);
    const pixels=await page.evaluate(async()=>{const doc=atlasLocalHost.getDocument(),value=atlasLocalEditor.getState(),s=slots[4];async function pixel(uri,x,y){const img=new Image();img.src=uri;await img.decode();const c=document.createElement('canvas');c.width=img.width;c.height=img.height;c.getContext('2d').drawImage(img,0,0);return [...c.getContext('2d').getImageData(x,y,1,1).data];}const x=Math.floor(s.x+s.w/2),y=Math.floor(s.y+s.h/2);return{original:await pixel(doc.base_url,x,y),hole:await pixel(value.output_url,x,y),changed:await pixel(value.output_url,s.x+12,s.y+12),qa:value.qa};});
    assert.deepEqual(pixels.hole,pixels.original);assert.deepEqual(pixels.changed,[223,139,64,255]);assert.equal(pixels.qa.changed_outside,0);
    const protection=await page.evaluate(async()=>{const s=slots[4];slots[1].ai.protected_boxes=[[s.x+12,s.y+12,2,2]];await atlasLocalHost.saveDocument();const value=atlasLocalEditor.getState();async function sample(uri){const img=new Image();img.src=uri;await img.decode();const c=document.createElement('canvas');c.width=img.width;c.height=img.height;c.getContext('2d').drawImage(img,0,0);return [...c.getContext('2d').getImageData(s.x+12,s.y+12,1,1).data];}return{original:await sample(atlasLocalHost.getDocument().base_url),protected:await sample(value.output_url)};});assert.deepEqual(protection.protected,protection.original);
    const revision=await page.evaluate(()=>atlasLocalEditor.getState().revision);await page.reload();await page.waitForFunction(()=>!!atlasLocalEditor?.getState()?.active.SLOT_05);assert.equal(await page.evaluate(()=>atlasLocalEditor.getState().revision),revision);assert.ok(await page.evaluate(()=>atlasLocalEditor.getState().layers.SLOT_05.mask_url));
    assert.deepEqual(errors,[]);console.log(JSON.stringify({status:'passed',realBrushUpload:true,maskHole:mask,importRequiresApply:true,protectedHoleRetainsOriginal:true,actualRegionColor:pixels.changed,changedOutside:0,changedGlobalProtectionRefreshesOutput:true,persistedAfterReload:true,pageErrors:errors}));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
