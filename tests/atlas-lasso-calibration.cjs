const {chromium}=require('playwright');
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs/promises');
(async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1560,height:1050}}),errors=[],modelCalls=[];
  page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.method()==='POST'&&/\/local\/(masks|candidates)$|\/jobs\/(prepare|run)$/.test(new URL(r.url()).pathname))modelCalls.push(r.url());});
  await page.goto(process.env.ATLAS_TEST_URL||'http://127.0.0.1:8975/');
  await page.waitForFunction(()=>window.atlasLocalHost&&!document.querySelector('#templateInput').disabled);
  const upload=async()=>{const before=await page.evaluate(()=>atlasLocalHost.getDocument()?.document_id);await page.locator('#templateInput').setInputFiles(path.resolve('atlas-reconstruct-vision/atlas-architecture-package/reference.jpg'));await page.waitForFunction(id=>atlasLocalHost.getDocument()?.document_id!==id&&!document.querySelector('#templateInput').disabled,before);};
  await upload();
  const at=async(x,y)=>page.evaluate(({x,y})=>{const r=document.querySelector('#artboard').getBoundingClientRect(),d=atlasLocalHost.getDocument();return {x:r.left+x/d.width*r.width,y:r.top+y/d.height*r.height};},{x,y});
  const markTool=process.env.ATLAS_CALIBRATION_TOOL||'lasso';
  const waitMark=()=>page.waitForFunction(t=>state.cutMode&&AtlasLayers.maskTools.snapshot().tool===t,markTool);
  const draw=async points=>{await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');if(markTool==='ellipse'){const xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);points=[[Math.max(...xs),Math.max(...ys)],[Math.min(...xs),Math.min(...ys)]];}const ps=await Promise.all(points.map(([x,y])=>at(x,y)));await page.mouse.move(ps[0].x,ps[0].y);await page.mouse.down();for(const p of ps.slice(1))await page.mouse.move(p.x,p.y,{steps:5});await page.mouse.up();};
  const lasso=page.locator('[data-tool='+markTool+']');
  await lasso.click();await waitMark();
  await draw([[100,100],[300,120],[250,330],[100,100]]);
  assert.equal(await page.locator('#confirmCutBtn').isEnabled(),true);
  assert.equal(await page.locator('#atlasMaskProperties').isVisible(),false);
  await page.evaluate(()=>AtlasLayers.maskTools.sync(null));assert.equal(await lasso.getAttribute('aria-pressed'),'true');
  const out=process.env.ATLAS_TEST_OUTPUT||'本地资料/测试记录/20261104-Atlas套索标定';await fs.mkdir(out,{recursive:true});await page.screenshot({path:path.join(out,markTool+'-region.png')});
  await page.keyboard.press('Enter');await page.waitForFunction(()=>slots.length===1&&!state.cutMode);
  let slot=await page.evaluate(()=>slots[0]);assert.ok(Math.abs(slot.x-100)<=1&&Math.abs(slot.y-100)<=1&&Math.abs(slot.w-200)<=2&&Math.abs(slot.h-230)<=2,JSON.stringify(slot));
  await page.evaluate(()=>atlasLocalHost.saveDocument());
  await page.evaluate(()=>atlasHistory.undo());await page.waitForFunction(()=>slots.length===0);
  await page.evaluate(()=>atlasHistory.redo());await page.waitForFunction(()=>slots.length===1);
  await page.evaluate(()=>atlasLocalHost.saveDocument());await page.reload();
  await page.waitForFunction(()=>window.atlasLocalHost?.getSlots().length===1&&!document.querySelector('#templateInput').disabled);
  await page.locator('body').click({position:{x:4,y:4}});if(markTool==='lasso')await page.keyboard.press('l');else await lasso.click();
  await waitMark();
  await draw([[450,450],[550,450],[550,550],[450,550]]);
  await page.locator('#resetCutBtn').click();assert.equal(await page.locator('#atlasMaskSelection').isVisible(),false);assert.equal(await page.locator('#confirmCutBtn').isDisabled(),true);
  await draw([[450,450],[550,450],[550,550],[450,550]]);await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(()=>state.cutMode),false);assert.equal(await page.evaluate(()=>slots.length),1);
  await lasso.click();await draw([[100,100],[103,101],[105,105]]);assert.equal(await page.locator('#confirmCutBtn').isDisabled(),true);
  await page.locator('#cutBtn').click();await page.waitForFunction(()=>state.cutMode&&AtlasLayers.maskTools.snapshot().tool==='rect');
  await lasso.click();await waitMark();
  await page.evaluate(()=>setZoom(state.zoom*1.2));await draw([[420,400],[530,400],[510,520],[420,400]]);
  await page.locator('#confirmCutBtn').click();await page.waitForFunction(()=>slots.length===2&&!state.cutMode);
  slot=await page.evaluate(()=>slots[1]);assert.ok(Math.abs(slot.x-420)<=1&&Math.abs(slot.w-110)<=2&&Math.abs(slot.h-120)<=2);
  await lasso.click();await draw([[200,200],[300,200],[300,300],[200,200]]);
  await upload();await page.waitForFunction(()=>slots.length===0&&!state.cutMode);
  assert.equal(await page.locator('#atlasMaskSelection').isVisible(),false);
  // 输入焦点下L不能切工具。
  await page.evaluate(()=>{const t=document.createElement('textarea');t.id='typing';document.body.append(t);t.focus();});await page.keyboard.press('l');assert.equal(await page.evaluate(()=>state.cutMode),false);
  await page.evaluate(()=>document.querySelector('#typing').remove());
  // 指针取消不创建标定，也不能留下可误确认的草稿。
  await lasso.click();const p=await at(100,100);await page.mouse.move(p.x,p.y);await page.mouse.down();await page.mouse.move(p.x+50,p.y+50,{steps:3});
  await page.evaluate(()=>document.querySelector('#canvasArea').dispatchEvent(new PointerEvent('pointercancel',{pointerId:1,bubbles:true})));await page.mouse.up();
  assert.equal(await page.locator('#confirmCutBtn').isDisabled(),true);assert.equal(await page.evaluate(()=>slots.length),0);
  await page.screenshot({path:path.join(out,'lasso.png')});
  assert.deepEqual(errors,[]);assert.deepEqual(modelCalls,[]);console.log(JSON.stringify({passed:true,tool:markTool,errors,modelCalls,createsBeforeGeneration:true,confirmAndReload:true,escapeAndReset:true,zoomCoordinates:true,switchDocumentClears:true,pointerCancel:true}));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
