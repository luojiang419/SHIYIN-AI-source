/* 共用右侧栏：默认展开、手动收起锁定、点击切换、数据保留和真实鼠标命中。 */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const path=require('node:path');
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1560,height:1050}}),errors=[];
    page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(e.message));
    await page.goto(process.env.ATLAS_TEST_URL||'http://127.0.0.1:8950/');await page.waitForFunction(()=>window.AtlasLayers?.snapshot().configs.length===9);
    const sidebar=page.locator('#atlasSharedSidebar'),body=page.locator('#atlasSidebarBody');
    const cases=[{view:'slots',handle:'#atlasSlotsHandle',pane:'#atlasSlotsPane'},
      {view:'queue',handle:'.atlas-queue-handle',pane:'.atlas-queue-dock'},
      {view:'layers',handle:'#atlasLayersHandle',pane:'#atlasLayersDock'}];
    const layoutFrame=async()=>{await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));};
    const blank=()=>page.locator('#canvasArea').click({position:{x:12,y:110}});
    const glow=async item=>{const b=await page.locator(item.handle).boundingBox(),p={x:b.x+b.width/2,y:b.y+b.height/2};await page.mouse.move(p.x,p.y);const hit=await page.locator(item.handle).evaluate((el,p)=>{const s=getComputedStyle(el);return{own:el.contains(document.elementFromPoint(p.x,p.y)),hover:el.matches(':hover'),outline:[s.outlineWidth,s.outlineStyle,s.outlineColor,s.outlineOffset]};},p);assert.equal(hit.own,true,item.view+'入口被遮挡');assert.equal(hit.hover,true);assert.equal(hit.outline[0],'2px');assert.equal(hit.outline[1],'solid');assert.equal(hit.outline[3],'2px');return hit.outline;};
    const verifyPane=async item=>{assert.equal(await sidebar.getAttribute('data-view'),item.view);for(const c of cases){assert.equal(await page.locator(c.pane).isVisible(),c===item);assert.equal(await page.locator(c.handle).getAttribute('aria-expanded'),String(c===item));}const g=await page.evaluate(()=>{const rect=s=>{const r=document.querySelector(s).getBoundingClientRect();return{left:r.left,right:r.right,top:r.top,bottom:r.bottom}};return{side:rect('#atlasSharedSidebar'),canvas:rect('#canvasArea'),content:rect('#atlasSidebarContent'),pane:rect('#atlasSidebarContent>[class].open')}});assert.ok(g.side.left>=g.canvas.right+8);assert.ok(g.pane.left>=g.content.left-1&&g.pane.right<=g.content.right+1);assert.ok(g.pane.top>=g.content.top-1&&g.pane.bottom<=g.content.bottom+1);};
    await layoutFrame();await verifyPane(cases.find(c=>c.view==='layers'));
    await blank();await page.keyboard.press('Escape');await layoutFrame();assert.equal(await body.isVisible(),true);
    await page.locator('#atlasLayersHandle').click();await layoutFrame();assert.equal(await body.isVisible(),true);
    await page.locator('#atlasSidebarClose').click();await layoutFrame();assert.equal(await body.isVisible(),false);
    const combinations=[];
    for(const size of [{width:1560,height:1050},{width:1050,height:820}]){
      await page.setViewportSize(size);
      for(const layout of ['left','bottom']){
        // 兼容旧版保存的left/bottom偏好；位置开关不再展示。
        await page.evaluate(layout=>setLayout(layout,false),layout);await page.waitForTimeout(200);
        let reference;
        for(const item of cases){const outline=await glow(item);reference??=outline;assert.deepEqual(outline,reference);assert.equal(await body.isVisible(),false);}
        for(const item of cases){await page.locator(item.handle).click();await layoutFrame();await verifyPane(item);await page.locator(item.handle).click();await verifyPane(item);for(const other of cases)await glow(other);assert.equal(await sidebar.getAttribute('data-view'),item.view);}
        await page.locator('#atlasSidebarClose').click();await layoutFrame();assert.equal(await body.isVisible(),false);
        combinations.push({size,layout,exclusivePane:true,noCanvasOverlap:true,allHandlesReachable:true});
      }
    }
    // 切换复用节点、输入与滚动位置，不重建功能。
    await page.evaluate(async()=>{await atlasLocalEditor.open(atlasLocalHost.selectedSlotId(),500,200);});
    await page.locator('#atlasLocalPrompt').fill('侧栏保留局部编辑草稿');await page.evaluate(()=>{window.__originalPrompt=document.querySelector('#atlasLocalPrompt');});
    await page.locator('#atlasLayersHandle').click();await page.locator('#atlasControls summary').click();await page.locator('#atlasConcurrency').selectOption('2');await page.locator('#atlasLayers').evaluate(el=>el.scrollTop=80);const scroll=await page.locator('#atlasLayers').evaluate(el=>el.scrollTop);
    await page.locator('.atlas-queue-handle').click();await page.locator('#atlasSlotsHandle').click();assert.equal(await page.locator('#atlasLocalPrompt').inputValue(),'侧栏保留局部编辑草稿');assert.equal(await page.evaluate(()=>window.__originalPrompt===document.querySelector('#atlasLocalPrompt')),true);
    assert.equal(await page.locator('#atlasInspectorToggle').count(),0);
    await page.locator('#atlasLayersHandle').click();assert.equal(await page.locator('#atlasConcurrency').inputValue(),'2');assert.equal(await page.locator('#atlasLayers').evaluate(el=>el.scrollTop),scroll);
    await blank();await layoutFrame();assert.equal(await body.isVisible(),true);
    await page.locator('#atlasSidebarPin').click();await page.locator('.atlas-queue-handle').click();await blank();await page.keyboard.press('Escape');assert.equal(await sidebar.getAttribute('data-view'),'queue');assert.equal(await body.isVisible(),true);
    await page.locator('#atlasSidebarPin').click();await page.keyboard.press('Escape');await layoutFrame();assert.equal(await body.isVisible(),true);
    await page.locator('#atlasSidebarClose').click();await layoutFrame();assert.equal(await body.isVisible(),false);
    // 自动任务展示、流程和悬停均不能覆盖用户手动收起；右侧按钮才能重新展开。
    await page.evaluate(()=>{AtlasGenerationQueue.upsert({job_id:'collapsed-check',status:'succeeded',created_at:Date.now()/1000,groups:[{slot_ids:['SLOT_01']}],output_url:'/reference.jpg'});AtlasGenerationQueue.show('collapsed-check');AtlasWorkspace.show('layers');document.querySelector('.flow-step[data-flow="2"]').click();});
    await page.locator('#atlasVersionViewer').waitFor({state:'visible'});await layoutFrame();assert.equal(await body.isVisible(),false);assert.equal(await page.locator('.atlas-queue-handle').getAttribute('aria-expanded'),'false');
    await page.keyboard.press('Escape');await page.locator('#atlasVersionViewer').waitFor({state:'hidden'});
    for(const item of cases)await glow(item);assert.equal(await body.isVisible(),false);
    await page.locator('.atlas-queue-handle').click();await layoutFrame();await verifyPane(cases.find(c=>c.view==='queue'));
    // 原任务预览也留在队列侧栏里；API程序化展示走统一入口。
    await page.evaluate(()=>{AtlasGenerationQueue.upsert({job_id:'sidebar-check',status:'succeeded',created_at:Date.now()/1000,groups:[{slot_ids:['SLOT_01']}],output_url:'/reference.jpg'});AtlasGenerationQueue.show('sidebar-check');});
    await layoutFrame();await verifyPane(cases.find(c=>c.view==='queue'));assert.equal(await page.locator('#atlasVersionViewer .atlas-queue-preview.show').isVisible(),true);
    const preview=await page.locator('#atlasVersionViewer').boundingBox(),side=await sidebar.boundingBox();assert.ok(preview.x+preview.width<side.x);
    await page.keyboard.press('Escape');await page.locator('#atlasVersionViewer').waitFor({state:'hidden'});assert.equal(await body.isVisible(),true);await page.keyboard.press('Escape');await layoutFrame();assert.equal(await body.isVisible(),true);
    await page.locator('#atlasSidebarClose').click();await layoutFrame();assert.equal(await body.isVisible(),false);
    await page.locator('#atlasLayersHandle').focus();await page.keyboard.press('Space');assert.equal(await sidebar.getAttribute('data-view'),'layers');await page.keyboard.press('ArrowUp');assert.equal(await page.locator('.atlas-queue-handle').evaluate(el=>el===document.activeElement),true);
    await page.setViewportSize({width:1560,height:1050});await layoutFrame();await page.screenshot({path:path.resolve(__dirname,'../.codex-artifacts/atlas-batch-layers-formal/shared-sidebar-layers.png')});
    assert.deepEqual(errors,[]);console.log(JSON.stringify({status:'passed',combinations,defaultExpanded:true,manualCollapsePreserved:true,railReopens:true,repeatedClickKeepsOpen:true,sharedPanel:true,nodeAndDraftPreserved:true,scrollPreserved:true,blankAndEscapeKeepOpen:true,sharedPin:true,queuePreviewInMainArea:true,keyboard:true,pageErrors:errors}));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
