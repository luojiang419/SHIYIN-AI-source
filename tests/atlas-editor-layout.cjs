const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs');
const output=path.resolve(__dirname,'../.codex-artifacts/atlas-batch-layers-formal');fs.mkdirSync(output,{recursive:true});
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1920,height:1080}}),errors=[];page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));
    await page.goto(process.env.ATLAS_TEST_URL||'http://127.0.0.1:8950/');await page.waitForFunction(()=>window.AtlasLayers?.snapshot().configs.length===9);
    const check=async index=>{
      if(await page.locator('#atlasSlotsHandle').getAttribute('aria-expanded')!=='true')await page.locator('#atlasSlotsHandle').click();await page.locator('.slot-card').nth(index).locator('.slot-copy').click();await page.locator('#atlasLocalPanel').waitFor({state:'visible'});
      await page.waitForFunction(index=>{
        const area=document.querySelector('#canvasArea'),editor=document.querySelector('#atlasLocalPanel'),target=document.querySelectorAll('.hotspot')[index];
        if(area.dataset.atlasViewMoving!=='false'||!target||editor.hidden)return false;
        const p=editor.getBoundingClientRect(),t=target.getBoundingClientRect();return p.top>=t.bottom+12&&Math.abs((p.left+p.width/2)-(t.left+t.width/2))<2;
      },index).catch(async error=>{console.log(await page.evaluate(()=>({selected:state.selected,area:document.querySelector('#canvasArea').getBoundingClientRect().toJSON(),editor:document.querySelector('#atlasLocalPanel').getBoundingClientRect().toJSON(),target:document.querySelector('.hotspot.active')?.getBoundingClientRect().toJSON(),moving:document.querySelector('#canvasArea').dataset.atlasViewMoving})));await page.screenshot({path:path.join(output,'editor-layout-failure.png')});throw error;});
      const metrics=await page.evaluate(index=>{
        const rect=el=>{const r=el.getBoundingClientRect();return{left:r.left,top:r.top,right:r.right,bottom:r.bottom,width:r.width,height:r.height};};
        return {editor:rect(document.querySelector('#atlasLocalPanel')),target:rect(document.querySelectorAll('.hotspot')[index]),area:rect(document.querySelector('#canvasArea'))};
      },index);
      assert.ok(metrics.editor.bottom<=metrics.area.bottom-56);assert.ok(metrics.target.top>=metrics.area.top+42);return{slot:index+1,gap:Math.round(metrics.editor.top-metrics.target.bottom),height:Math.round(metrics.target.height)};
    };
    const checks=[];
    for(const mode of ['left','bottom']){
      await page.evaluate(mode=>setLayout(mode,false),mode);await page.waitForTimeout(200);
      for(const index of [0,1,4,5,6,8])checks.push({mode,...await check(index)});
    }
    await check(4);
    await page.locator('#atlasLocalPrompt').fill('参数展开与收起后保留编辑内容');
    await page.locator('#atlasLocalParams').click();await page.waitForFunction(()=>document.querySelector('#canvasArea').dataset.atlasViewMoving==='true');await page.waitForFunction(()=>document.querySelector('#canvasArea').dataset.atlasViewMoving==='false');
    const expanded=await page.evaluate(()=>{const p=document.querySelector('#atlasLocalPanel').getBoundingClientRect(),t=document.querySelector('.hotspot.active').getBoundingClientRect(),a=document.querySelector('#canvasArea').getBoundingClientRect();return{gap:p.top-t.bottom,bottom:p.bottom,limit:a.bottom-58};});
    assert.ok(expanded.gap>=12);assert.ok(expanded.bottom<=expanded.limit+1);assert.equal(await page.locator('#atlasLocalGenerate').isVisible(),true);
    await page.locator('#atlasLocalParams').click();await page.waitForFunction(()=>document.querySelector('#canvasArea').dataset.atlasViewMoving==='true');await page.waitForFunction(()=>document.querySelector('#canvasArea').dataset.atlasViewMoving==='false');
    assert.equal(await page.locator('#atlasLocalPrompt').inputValue(),'参数展开与收起后保留编辑内容');
    // 原有手动拖动保留；换框后回到新选区下方。
    const header=await page.locator('#atlasLocalPanel header').boundingBox(),before=await page.locator('#atlasLocalPanel').boundingBox();
    await page.mouse.move(header.x+100,header.y+8);await page.mouse.down();await page.mouse.move(header.x+150,header.y-25,{steps:5});await page.mouse.up();
    assert.notEqual((await page.locator('#atlasLocalPanel').boundingBox()).x,before.x);await check(1);
    await page.screenshot({path:path.join(output,'editor-below-selection.png')});
    await page.setViewportSize({width:1050,height:820});await page.waitForTimeout(200);await check(0);await check(5);
    const reference=Buffer.from(await page.evaluate(()=>{const c=document.createElement('canvas');c.width=c.height=8;const x=c.getContext('2d');x.fillStyle='#98a88a';x.fillRect(0,0,8,8);return c.toDataURL().split(',')[1];}),'base64');
    await page.locator('#atlasLocalPanel input[type=file]').setInputFiles(Array.from({length:6},(_,i)=>({name:`reference-${i}.png`,mimeType:'image/png',buffer:reference})));
    await page.waitForFunction(()=>document.querySelector('#atlasLocalAdd span').textContent==='6/6');
    await page.waitForFunction(()=>{const p=document.querySelector('#atlasLocalPanel').getBoundingClientRect(),t=document.querySelector('.hotspot.active').getBoundingClientRect(),b=document.querySelector('#atlasLocalGenerate').getBoundingClientRect();return document.querySelector('#canvasArea').dataset.atlasViewMoving==='false'&&p.top>=t.bottom+12&&b.bottom<=p.bottom-6;});
    await page.screenshot({path:path.join(output,'editor-below-selection-compact.png')});
    // 图层列表与画布/槽位入口一致：聚焦并打开对应编辑器，保留各框自己的草稿和参考。
    await page.locator('#atlasLocalClose').click();await page.locator('#atlasLayersHandle').click();
    await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
    await page.locator('[data-id="SLOT_05"] .layer-copy').click();
    await page.waitForFunction(()=>!document.querySelector('#atlasLocalPanel').hidden&&document.querySelector('#atlasLocalTitle').textContent.startsWith('05 ')&&document.querySelector('#canvasArea').dataset.atlasViewMoving==='false');
    assert.equal(await page.locator('#atlasLocalPrompt').inputValue(),'参数展开与收起后保留编辑内容');
    const layerGap=await page.evaluate(()=>document.querySelector('#atlasLocalPanel').getBoundingClientRect().top-document.querySelector('.hotspot.active').getBoundingClientRect().bottom);assert.ok(Math.abs(layerGap-16)<1);
    await page.locator('#atlasLocalClose').click();await page.locator('[data-id="SLOT_06"]').focus();await page.keyboard.press('Enter');
    await page.waitForFunction(()=>!document.querySelector('#atlasLocalPanel').hidden&&document.querySelector('#atlasLocalTitle').textContent.startsWith('06 ')&&document.querySelector('#atlasLocalAdd span').textContent==='6/6');
    await page.locator('#atlasLocalClose').click();await page.locator('[data-id="SLOT_06"] [data-action=eye]').click();
    await page.waitForFunction(()=>AtlasLayers.snapshot().pending===0);assert.equal(await page.locator('#atlasLocalPanel').isVisible(),false);
    await page.evaluate(()=>{document.querySelector('[data-id="SLOT_01"] .layer-copy').click();document.querySelector('[data-id="SLOT_09"] .layer-copy').click();});
    await page.waitForFunction(()=>!document.querySelector('#atlasLocalPanel').hidden&&document.querySelector('#atlasLocalTitle').textContent.startsWith('09 ')&&document.querySelector('#canvasArea').dataset.atlasViewMoving==='false');
    assert.equal(await page.evaluate(()=>atlasLocalHost.selectedSlotId()),'SLOT_09');
    await page.screenshot({path:path.join(output,'layer-selected-editor.png')});
    assert.deepEqual(errors,[]);console.log(JSON.stringify({status:'passed',checks,expandedParametersBelow:true,generateButtonVisible:true,draftPreserved:true,manualDragPreserved:true,compact:true,sixReferenceControlsVisible:true,layerClickOpensEditor:true,layerEditorGap:layerGap,layerDraftAndReferencesRestored:true,layerKeyboardOpensEditor:true,layerControlsDoNotOpenEditor:true,rapidLayerSelection:true,pageErrors:errors}));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
