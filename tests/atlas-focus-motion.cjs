const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const output=path.resolve(__dirname,'../.codex-artifacts/atlas-batch-layers-formal');fs.mkdirSync(output,{recursive:true});
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1920,height:1080}}),errors=[];
    page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));
    await page.goto('http://127.0.0.1:8950/');await page.waitForFunction(()=>window.AtlasLayers?.snapshot().configs.length===9);
    await page.locator('#atlasSlotsHandle').click();await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
    const originalPixels=await page.locator('#artboard > img').evaluate(async img=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await fetch(img.currentSrc).then(r=>r.arrayBuffer())))).join(','));
    await page.evaluate(()=>{
      window.__cameraEvents=[];
      const record=phase=>e=>{const card=e.target.closest('.slot-card');if(card&&!e.target.closest('button'))window.__cameraEvents.push({phase,index:card.dataset.index,zoom:state.zoom,x:state.panX,y:state.panY});};
      document.addEventListener('click',record('before'),true);document.addEventListener('click',record('after'));
    });
    const card=i=>page.locator('.slot-card').nth(i).locator('.slot-copy');
    const settle=()=>page.waitForFunction(()=>document.querySelector('#canvasArea').dataset.atlasViewMoving==='false');
    assert.equal(await page.locator('#canvasArea').evaluate(el=>el.classList.contains('atlas-focus-active')),false);
    await card(4).click();assert.equal(await page.locator('#canvasArea').getAttribute('data-atlas-view-moving'),'true');
    await page.waitForTimeout(80);
    const middle=await page.evaluate(()=>({opacity:parseFloat(getComputedStyle(document.querySelector('#atlasFocusVeil .focus-piece')).opacity),zoom:state.zoom,filter:getComputedStyle(document.querySelector('#atlasFocusVeil .focus-piece')).backdropFilter}));
    assert.ok(middle.opacity>0&&middle.opacity<1);assert.match(middle.filter,/blur/);
    await settle();const finalZoom=await page.evaluate(()=>state.zoom);assert.notEqual(middle.zoom,finalZoom);
    const styles=await page.evaluate(()=>({active:getComputedStyle(document.querySelector('.hotspot.active')).opacity,other:getComputedStyle(document.querySelector('.hotspot:not(.active)')).opacity,mask:getComputedStyle(document.querySelector('.hotspot.active .mask-fill')).opacity,pieces:document.querySelectorAll('#atlasFocusVeil .focus-piece').length}));
    assert.equal(styles.active,'1');assert.equal(styles.other,'0.14');assert.equal(styles.mask,'0');assert.equal(styles.pieces,8);
    await page.screenshot({path:path.join(output,'focus-motion-05.png')});
    await page.locator('#atlasFocusVeil').evaluate(el=>el.style.visibility='hidden');
    await page.screenshot({path:path.join(output,'focus-motion-unfiltered.png')});
    await page.locator('#atlasFocusVeil').evaluate(el=>el.style.visibility='');
    // 快速换框保留当前镜头状态，不先执行原有瞬移。
    await card(6).click();await page.waitForTimeout(90);await card(5).click();await page.waitForTimeout(90);await card(8).click();await settle();
    assert.equal(await page.evaluate(()=>state.selected),8);
    const events=await page.evaluate(()=>window.__cameraEvents);
    for(let i=0;i<events.length;i+=2){const before=events[i],after=events[i+1];assert.equal(before.phase,'before');assert.equal(after.phase,'after');for(const k of ['zoom','x','y'])assert.equal(before[k],after[k]);}
    // 手动滚轮优先，不再被尚未完成的镜头帧拉回。
    await card(0).click();await page.waitForTimeout(80);const bounds=await page.locator('#canvasArea').boundingBox();await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);await page.mouse.wheel(0,-120);await page.waitForTimeout(80);
    assert.equal(await page.locator('#canvasArea').getAttribute('data-atlas-view-moving'),'false');const manual=await page.evaluate(()=>[state.zoom,state.panX,state.panY]);await page.waitForTimeout(620);assert.deepEqual(await page.evaluate(()=>[state.zoom,state.panX,state.panY]),manual);
    await page.locator('#fitViewBtn').click();await settle();assert.equal(await page.evaluate(()=>state.zoom),1);assert.equal(await page.locator('#canvasArea').evaluate(el=>el.classList.contains('atlas-focus-active')),false);assert.equal(await page.locator('#atlasFocusVeil .focus-piece').first().evaluate(el=>getComputedStyle(el).opacity),'0');
    assert.equal(await page.locator('#artboard > img').evaluate(async img=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await fetch(img.currentSrc).then(r=>r.arrayBuffer())))).join(',')),originalPixels);
    // 真实画布会在pointerup重建节点，普通点击仍应启动缓动。
    await page.locator('#atlasLocalPanel').waitFor({state:'hidden'});
    await page.locator('.hotspot').nth(6).click();await page.waitForFunction(()=>document.querySelector('#canvasArea').dataset.atlasViewMoving==='true');await settle();assert.equal(await page.evaluate(()=>state.selected),6);
    // 系统偏好减少动态效果时，镜头与淡化立即完成。
    await page.emulateMedia({reducedMotion:'reduce'});await card(6).click();await settle();assert.equal(await page.locator('#atlasFocusVeil .focus-piece').first().evaluate(el=>getComputedStyle(el).transitionDuration),'0s');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({status:'passed',durationMs:580,bezier:[.22,1,.36,1],fadeIntermediateOpacity:middle.opacity,activeClear:true,backgroundBlurDim:true,rapidSelectionNoJump:true,manualWheelCancels:true,fitClearsFocus:true,exportPixelsUnchanged:true,reducedMotion:true,pageErrors:errors}));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
