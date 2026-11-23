const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1560,height:1050}}),errors=[];
    page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));
    const source='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="770" height="884"><rect width="770" height="884" fill="#57746d"/><text x="100" y="200" fill="white" font-size="64">Library motion</text></svg>');
    const job={job_id:'library-motion-fixture',status:'succeeded',mode:'quick',created_at:Date.now()/1000,expected_calls:1,groups:[{slot_ids:['SLOT_01'],status:'succeeded'}],original_url:source,output_url:source,annotated_url:source,submission_url:source,manifest_url:source,canvas:{width:770,height:884}};
    await page.route('**/api/atlas/jobs?include_trashed=true',r=>r.fulfill({json:[job]}));
    await page.goto('http://127.0.0.1:8948/');await page.waitForFunction(()=>window.AtlasBatchDemo?.snapshot().layers.length===9);
    await page.locator('#demoSlotsHandle').click();await page.locator('#demoSidebarPin').click();
    await page.locator('.slot-card').nth(4).locator('.slot-copy').click();await page.waitForFunction(()=>document.querySelector('#canvasArea').dataset.demoViewMoving==='false');
    await page.locator('#atlasLocalPrompt').fill('作品管理返回后保留草稿');
    const before=await page.evaluate(()=>({camera:[state.zoom,state.panX,state.panY],pixels:document.querySelector('#demoComposite').toDataURL(),slots:JSON.stringify(slots)}));
    const settled=id=>page.waitForFunction(id=>document.getElementById(id).dataset.demoLibraryMoving==='false',id);
    const middle=id=>page.waitForFunction(id=>{const e=document.getElementById(id),a=+getComputedStyle(e).opacity;return e.dataset.demoLibraryMoving==='true'&&a>0&&a<1;},id);
    await page.locator('#historyBtn').click();await middle('galleryModal');
    const entry=await page.locator('#galleryModal').evaluate(e=>({alpha:+getComputedStyle(e).opacity,easing:e.getAnimations()[0].effect.getTiming().easing}));assert.equal(entry.easing,'cubic-bezier(0.22, 1, 0.36, 1)');
    await settled('galleryModal');assert.equal(await page.locator('#atlasLocalPanel').isVisible(),false);assert.equal(await page.locator('.work-card').count(),1);
    await page.locator('.work-select input').check();assert.equal(await page.locator('#galleryDownload').isEnabled(),true);
    const geometry=await page.locator('#galleryModal').boundingBox();await page.locator('#galleryClose').click();await middle('galleryModal');
    const exit=await page.locator('#galleryModal').evaluate(e=>({alpha:+getComputedStyle(e).opacity,inert:e.inert,show:e.classList.contains('show'),rect:{x:e.getBoundingClientRect().x,y:e.getBoundingClientRect().y,width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height}}));
    assert.equal(exit.inert,true);assert.equal(exit.show,false);for(const key of Object.keys(geometry))assert.ok(Math.abs(geometry[key]-exit.rect[key])<1);
    await settled('galleryModal');assert.equal(await page.locator('#galleryModal').isVisible(),false);assert.equal(await page.locator('#atlasLocalPanel').isVisible(),true);
    // 退出中重开，接续当前透明度，旧动画不得把新页面关闭。
    await page.locator('#historyBtn').click();await page.locator('#galleryModal.show').waitFor();await settled('galleryModal');await page.locator('#galleryClose').click();await page.waitForTimeout(90);
    const alphaBefore=await page.locator('#galleryModal').evaluate(e=>+getComputedStyle(e).opacity);
    await page.evaluate(()=>document.querySelector('#historyBtn').onclick());await page.locator('#galleryModal.show').waitFor();
    const alphaAfter=await page.locator('#galleryModal').evaluate(e=>+getComputedStyle(e).opacity);assert.ok(Math.abs(alphaAfter-alphaBefore)<.3);
    await settled('galleryModal');assert.equal(await page.locator('#galleryModal').evaluate(e=>e.inert),false);
    // 审阅与返回使用原生双击/关闭流程，分别有入场、离场中间帧。
    await page.locator('.work-thumb').dblclick();await middle('modal');await settled('modal');await settled('galleryModal');
    assert.equal(await page.locator('#galleryModal').isVisible(),false);assert.equal(await page.locator('#resultPreview').getAttribute('src'),source);
    await page.locator('#modalDone').click();await middle('galleryModal');await middle('modal');await settled('galleryModal');await settled('modal');
    assert.equal(await page.locator('#galleryModal.show').isVisible(),true);assert.equal(await page.locator('#modal').isVisible(),false);
    await page.keyboard.press('Escape');await middle('galleryModal');await settled('galleryModal');assert.equal(await page.locator('#galleryModal').isVisible(),false);
    assert.deepEqual(await page.evaluate(()=>({camera:[state.zoom,state.panX,state.panY],pixels:document.querySelector('#demoComposite').toDataURL(),slots:JSON.stringify(slots)})),before);assert.equal(await page.locator('#atlasLocalPrompt').inputValue(),'作品管理返回后保留草稿');
    // 入场中关闭、缩小窗口、减少动态效果。
    await page.locator('#historyBtn').click();await middle('galleryModal');await page.evaluate(()=>document.querySelector('#galleryClose').click());await settled('galleryModal');assert.equal(await page.locator('#galleryModal').isVisible(),false);
    await page.setViewportSize({width:1050,height:820});await page.locator('#historyBtn').click();await page.locator('#galleryModal.show').waitFor();await settled('galleryModal');await page.screenshot({path:path.resolve(__dirname,'../../.codex-artifacts/atlas-batch-layers-demo/library-motion-compact.png')});
    await page.keyboard.press('Escape');await settled('galleryModal');await page.emulateMedia({reducedMotion:'reduce'});
    await page.locator('#historyBtn').click();await page.locator('#galleryModal.show').waitFor();await settled('galleryModal');assert.equal(await page.locator('#galleryModal').evaluate(e=>e.getAnimations().length),0);
    await page.keyboard.press('Escape');await settled('galleryModal');assert.equal(await page.locator('.demo-page-leaving').count(),0);assert.equal(await page.locator('body').evaluate(e=>e.classList.contains('demo-library-active')),false);
    assert.deepEqual(errors,[]);console.log(JSON.stringify({status:'passed',entry,exit,reversal:{alphaBefore,alphaAfter},reviewReturn:true,esc:true,draftAndPixelsPreserved:true,compact:true,reducedMotion:true,pageErrors:errors}));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
