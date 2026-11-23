const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1920,height:1080}}),errors=[];
    page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));
    await page.goto(process.env.ATLAS_TEST_URL||'http://127.0.0.1:8950/');await page.waitForFunction(()=>window.AtlasLayers?.snapshot().configs.length===9);
    await page.waitForTimeout(200);
    const panel=page.locator('#atlasLocalPanel'),area=page.locator('#canvasArea');
    const camera=()=>page.evaluate(()=>[state.zoom,state.panX,state.panY]);
    const active=()=>area.evaluate(el=>el.classList.contains('atlas-focus-active'));
    const settle=()=>page.waitForFunction(()=>document.querySelector('#canvasArea').dataset.atlasViewMoving==='false');
    const focus=async index=>{if(await page.locator('#atlasSlotsHandle').getAttribute('aria-expanded')!=='true')await page.locator('#atlasSlotsHandle').click();await page.locator('.slot-card').nth(index).locator('.slot-copy').click();await panel.waitFor({state:'visible'});await settle();};
    const blank=async()=>{const b=await area.boundingBox();await page.mouse.click(b.x+14,b.y+b.height/2);};
    const done=async()=>{await settle();await panel.waitFor({state:'hidden'});await page.waitForFunction(()=>getComputedStyle(document.querySelector('#atlasFocusVeil .focus-piece')).opacity==='0');assert.deepEqual(await camera(),[1,0,0]);assert.equal(await active(),false);};
    await focus(4);
    const pixels=await page.locator('#artboard > img').evaluate(async img=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await fetch(img.currentSrc).then(r=>r.arrayBuffer())))).join(','));
    await page.locator('#atlasLocalPrompt').fill('退出后保留的草稿');await page.locator('#atlasLocalPrompt').click();
    assert.equal(await active(),true);
    // 拖拽空白平移不是点击，不能误退出。
    const b=await area.boundingBox();await page.mouse.move(b.x+14,b.y+b.height/2);await page.mouse.down();await page.mouse.move(b.x+42,b.y+b.height/2+12,{steps:4});await page.mouse.up();assert.equal(await active(),true);
    const before=await camera();await blank();await page.waitForFunction(()=>{const v=parseFloat(getComputedStyle(document.querySelector('#atlasFocusVeil .focus-piece')).opacity),p=parseFloat(getComputedStyle(document.querySelector('#atlasLocalPanel')).opacity);return v>0&&v<.98&&p>0&&p<.98;});
    const middle=await page.evaluate(()=>({camera:[state.zoom,state.panX,state.panY],veil:parseFloat(getComputedStyle(document.querySelector('#atlasFocusVeil .focus-piece')).opacity),editor:parseFloat(getComputedStyle(document.querySelector('#atlasLocalPanel')).opacity),curve:getComputedStyle(document.querySelector('#atlasFocusVeil .focus-piece')).transitionTimingFunction}));
    assert.ok(middle.veil>0&&middle.veil<1);assert.ok(middle.editor>0&&middle.editor<1);assert.notDeepEqual(middle.camera,before);assert.notDeepEqual(middle.camera,[1,0,0]);assert.equal(middle.curve,'cubic-bezier(0.22, 1, 0.36, 1)');
    await page.screenshot({path:path.resolve(__dirname,'../.codex-artifacts/atlas-batch-layers-formal/focus-exit-middle.png')});
    // 重复点击和Esc不应截断正在执行的返回镜头。
    await blank();await page.keyboard.press('Escape');await done();
    await focus(4);assert.equal(await page.locator('#atlasLocalPrompt').inputValue(),'退出后保留的草稿');
    await page.locator('.atlas-queue-handle').click();await page.keyboard.press('Escape');await done();
    // 退出尚未完成时重新选框，旧计时器不能关闭新编辑框。
    await focus(4);await blank();await page.waitForTimeout(90);await focus(6);await page.waitForTimeout(650);
    assert.equal(await active(),true);assert.equal(await panel.isVisible(),true);assert.equal(await page.evaluate(()=>state.selected),6);
    await page.locator('#atlasLocalPrompt').focus();await page.keyboard.press('Escape');await done();
    // 画布以外的页面空白同样退出。
    await focus(4);await page.locator('.brand').click({position:{x:180,y:16}});await done();
    await page.emulateMedia({reducedMotion:'reduce'});await focus(5);await page.keyboard.press('Escape');await done();
    assert.equal(await page.locator('#artboard > img').evaluate(async img=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await fetch(img.currentSrc).then(r=>r.arrayBuffer())))).join(',')),pixels);assert.deepEqual(errors,[]);
    console.log(JSON.stringify({status:'passed',blankExit:true,escapeExitWithQueue:true,escapeInEditor:true,documentBlankExit:true,bezier:middle.curve,intermediateVeilOpacity:middle.veil,intermediateEditorOpacity:middle.editor,repeatedExitStable:true,reenterCancelsOldClose:true,dragPreservesFocus:true,draftPreserved:true,sourcePixelsUnchanged:true,reducedMotion:true,pageErrors:errors}));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
