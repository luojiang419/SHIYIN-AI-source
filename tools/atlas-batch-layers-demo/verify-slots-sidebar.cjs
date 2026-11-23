const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1920,height:1080}}),errors=[];
    page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));
    await page.goto('http://127.0.0.1:8948/');await page.waitForFunction(()=>window.AtlasBatchDemo?.snapshot().layers.length===9);
    assert.equal(await page.locator('#demoSidebarRail>button').count(),4);assert.equal(await page.locator('.layout-switch').isVisible(),false);
    const frames=[];
    for(const size of [{width:1920,height:1080},{width:1050,height:820}]){
      await page.setViewportSize(size);await page.waitForTimeout(180);
      for(const preference of ['left','bottom']){
        await page.evaluate(mode=>setLayout(mode,false),preference);await page.waitForTimeout(50);
        for(const expanded of [false,true]){
          if((await page.locator('#demoSlotsHandle').getAttribute('aria-expanded')==='true')!==expanded)await page.locator('#demoSlotsHandle').click();
          await page.waitForFunction(()=>document.querySelector('#demoSharedSidebar').dataset.moving!=='true');await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
          const g=await page.evaluate(()=>{const rect=s=>{const r=document.querySelector(s).getBoundingClientRect();return{x:r.x,right:r.right,bottom:r.bottom,height:r.height}};return{workspace:rect('#workspace'),canvas:rect('#canvasArea'),sidebar:rect('#demoSharedSidebar'),directSlotPanels:document.querySelectorAll('#workspace>.slot-panel').length};});
          assert.equal(g.directSlotPanels,0);assert.ok(g.canvas.x<=16);assert.ok(g.canvas.bottom>=g.workspace.bottom-16);assert.ok(g.sidebar.x>=g.canvas.right+8);assert.ok(g.canvas.height>size.height*.65);
          frames.push({size,preference,expanded,canvasWidth:Math.round(g.canvas.right-g.canvas.x),canvasHeight:Math.round(g.canvas.height)});
        }
        await page.locator('#demoInspectorClose').click();
      }
    }
    await page.setViewportSize({width:1920,height:1080});await page.locator('#demoSlotsHandle').click();await page.locator('#demoSidebarPin').click();
    await page.locator('.slot-card').nth(4).locator('.slot-copy').click();await page.waitForFunction(()=>document.querySelector('#canvasArea').dataset.demoViewMoving==='false');assert.equal(await page.evaluate(()=>state.selected),4);
    const camera=await page.evaluate(()=>[state.zoom,state.panX,state.panY]);
    const data=Buffer.from(await page.evaluate(()=>{const c=document.createElement('canvas');c.width=c.height=8;const x=c.getContext('2d');x.fillStyle='#a4b8a4';x.fillRect(0,0,8,8);return c.toDataURL().split(',')[1];}),'base64');
    const chooserPromise=page.waitForEvent('filechooser');await page.locator('.slot-card').nth(4).locator('.slot-upload').click();const chooser=await chooserPromise;await chooser.setFiles({name:'slot-reference.png',mimeType:'image/png',buffer:data});
    await page.waitForFunction(()=>document.querySelectorAll('.slot-card')[4].classList.contains('filled')&&document.querySelector('#demoSlotsCount').textContent==='1/9');
    assert.deepEqual(await page.evaluate(()=>[state.zoom,state.panX,state.panY]),camera);assert.equal(await page.locator('.slot-card').nth(4).locator('.slot-upload img').count(),1);
    await page.evaluate(()=>{window.__slotList=document.querySelector('#slotList');});await page.locator('#slotList').evaluate(el=>el.scrollTop=50);const scroll=await page.locator('#slotList').evaluate(el=>el.scrollTop);
    await page.locator('#demoLayersHandle').click();await page.locator('#demoSlotsHandle').click();assert.equal(await page.locator('#demoSlotsCount').textContent(),'1/9');assert.equal(await page.evaluate(()=>window.__slotList===document.querySelector('#slotList')),true);assert.equal(await page.locator('#slotList').evaluate(el=>el.scrollTop),scroll);
    await page.locator('#historyBtn').click();await page.locator('#galleryModal.show').waitFor({state:'visible'});await page.locator('#galleryClose').click();assert.equal(await page.locator('#demoSlotsPane').isVisible(),true);
    await page.locator('.atlas-queue-handle').click();await page.locator('.flow-step').nth(3).click();assert.equal(await page.locator('#demoSlotsPane').isVisible(),true);
    await page.locator('#fitViewBtn').click();await page.waitForFunction(()=>document.querySelector('#canvasArea').dataset.demoViewMoving==='false');
    await page.screenshot({path:path.resolve(__dirname,'../../.codex-artifacts/atlas-batch-layers-demo/slots-in-shared-sidebar.png')});
    await page.setViewportSize({width:1050,height:820});await page.waitForTimeout(180);await page.screenshot({path:path.resolve(__dirname,'../../.codex-artifacts/atlas-batch-layers-demo/slots-in-shared-sidebar-compact.png')});
    assert.deepEqual(errors,[]);console.log(JSON.stringify({status:'passed',frames,fourTools:true,noLeftOrBottomSlotArea:true,oldPositionSwitchHidden:true,cardFocus:true,realUpload:true,uploadDoesNotZoom:true,countUpdated:true,nodeAndUploadPreserved:true,scrollPreserved:true,galleryWorks:true,pageErrors:errors}));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
