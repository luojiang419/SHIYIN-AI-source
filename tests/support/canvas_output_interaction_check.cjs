// 内存fixture与真实画布引擎；在操作中触发输出状态刷新，不调用生成接口。
const {chromium}=require('playwright');
const fs=require('node:fs');
const path=require('node:path');
(async()=>{
 const base=process.argv[2]||'http://127.0.0.1:3055';
 const out=path.resolve(process.argv[3]||'.codex-tmp/output-interaction/check');fs.mkdirSync(out,{recursive:true});
 const browser=await chromium.launch({headless:true});
 const page=await browser.newPage({viewport:{width:1550,height:1080}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  if(process.argv[4]){
   const webRoot=path.resolve(process.argv[4]);
   await page.route('**/static/**',async route=>{
    const file=path.resolve(webRoot,decodeURIComponent(new URL(route.request().url()).pathname).slice('/static/'.length));
    if(!file.startsWith(webRoot+path.sep)||!fs.existsSync(file))return route.fulfill({status:404,body:''});
    await route.fulfill({path:file});
   });
  }
  await page.goto(base+'/static/canvas.html?id=output-interaction-'+Date.now());
  await page.waitForFunction(()=>window.CanvasEngine?.active&&typeof canvas!=='undefined'&&canvas&&!window.canvasEntryOverlay);
  await page.evaluate(()=>{
   nodes=[];connections=[];selected.clear();
   const source=CanvasLookbookNode.createNode({x:0,y:0});Object.assign(source,{id:'source',running:true,runStatus:'running',lookbookPrompt:'保留正在编辑的中文需求',lookbookAgentStage:'正在规划…'});
   nodes.push(source,{id:'out',type:'output',x:600,y:0,w:420,images:[],_pending:[{id:'slot',startedAt:nowMs()-16000,canvasTaskType:'ecommerce-lookbook',lookbookSlotIndex:1,lookbookTotal:1}]},
    {id:'other',type:'prompt',x:0,y:800,w:350,text:'其他节点文字'});
   connections.push({id:'source-output',from:'source',to:'out'});
   viewport={x:80,y:65,scale:.8};render();applyViewport();
   window.statusTick=()=>{const source=nodes.find(n=>n.id==='source'),out=nodes.find(n=>n.id==='out');source.lookbookAgentStage='生成状态 '+Date.now();out._pending[0].testProgress=Date.now();refreshRunNodes(source,out);};
  });
  const results={};
  await page.waitForTimeout(1100);
  const label=await page.locator('.output-time-pill.running').textContent();
  results.stableSlotLabel={passed:label==='镜头 1/1',label};
  const input=page.locator('[data-id="source"] [data-lookbook-field="lookbookPrompt"]');
  await input.focus();await input.evaluate(el=>{el.setSelectionRange(2,7);window.savedInput=el;});
  await page.evaluate(()=>statusTick());
  results.textEditing=await page.evaluate(()=>({passed:savedInput.isConnected&&document.activeElement===savedInput&&savedInput.selectionStart===2&&savedInput.selectionEnd===7,connected:savedInput.isConnected,active:document.activeElement===savedInput}));
  await page.evaluate(()=>document.activeElement.blur());
  await page.locator('[data-lookbook-settings-toggle]').click();
  await page.locator('[data-lookbook-choice-trigger="provider"]').click();
  results.openMenu=await page.evaluate(()=>{const menu=document.querySelector('[data-lookbook-choice="provider"]');window.savedProviderMenu=menu;statusTick();return {passed:menu.isConnected&&menu.classList.contains('open')};});
  await page.locator('[data-lookbook-choice-trigger="provider"]').click();
  // 正在拖动输出节点，状态变化不能把拖拽缓存指向已脱离文档的旧元素。
  let box=await page.locator('.output-node .node-head').boundingBox();
  await page.mouse.move(box.x+60,box.y+15);await page.mouse.down();await page.mouse.move(box.x+85,box.y+30);
  await page.evaluate(()=>{window.savedOutput=document.querySelector('.output-node');statusTick();});
  await page.mouse.move(box.x+155,box.y+55);
  results.outputDrag=await page.evaluate(()=>{const model=nodes.find(n=>n.id==='out'),el=document.querySelector('.output-node');return {passed:savedOutput===el&&dragNode?.el===el&&Math.abs(parseFloat(el.style.left)-model.x)<1,connected:savedOutput.isConnected,modelX:model.x,domX:parseFloat(el.style.left)};});
  await page.mouse.up();
  await page.waitForTimeout(30);
  results.deferredFlush=await page.evaluate(()=>({passed:document.querySelector('.lookbook-research-status')?.textContent.includes('生成状态'),status:document.querySelector('.lookbook-research-status')?.textContent}));
  // 调整输出宽度也不能因状态轮询被替换。
  let resize=await page.locator('.output-node .resize-handle').boundingBox();
  await page.mouse.move(resize.x+4,resize.y+4);await page.mouse.down();await page.mouse.move(resize.x+34,resize.y+4);
  await page.evaluate(()=>{window.savedResizeNode=document.querySelector('.output-node');statusTick();});
  await page.mouse.move(resize.x+74,resize.y+4);
  results.outputResize=await page.evaluate(()=>{const el=document.querySelector('.output-node'),model=nodes.find(n=>n.id==='out');return {passed:savedResizeNode===el&&!!resizeNode&&Math.abs(parseFloat(el.style.width)-model.w)<1,width:model.w};});
  await page.mouse.up();
  // 用引擎公开入口切换手掌工具；后台刷新后仍应按相同工具响应新手势。
  await page.evaluate(()=>{setCanvasToolMode('pan');setCanvasPanButton('primary');});
  await page.mouse.move(1400,540);await page.mouse.down();await page.mouse.move(1360,520);
  await page.evaluate(()=>statusTick());await page.mouse.move(1310,490);
  results.activePan=await page.evaluate(()=>({passed:document.body.style.cursor==='grabbing',cursor:document.body.style.cursor}));
  await page.mouse.up();
  const before=await page.evaluate(()=>({...viewport}));
  await page.mouse.move(1400,620);await page.mouse.down();await page.mouse.move(1300,580);await page.mouse.up();
  const after=await page.evaluate(()=>({...viewport}));
  results.panToolPreserved={passed:Math.abs((after.x-before.x)+100)<2&&Math.abs((after.y-before.y)+40)<2,before,after};
  await page.evaluate(()=>{setCanvasToolMode('select');setCanvasPanButton('middle');viewport={x:80,y:65,scale:.8};applyViewport();});
  await page.mouse.move(1400,580);await page.mouse.down();await page.mouse.move(1320,620);
  await page.evaluate(()=>statusTick());await page.mouse.move(1250,660);
  results.marquee=await page.evaluate(()=>({passed:!!selectDrag&&selectionBox.style.display==='block'&&typeof window.onmousemove==='function'}));
  await page.mouse.up();
  await page.mouse.move(1400,470);await page.mouse.wheel(0,120);
  const scaleBeforeTick=await page.evaluate(()=>viewport.scale);
  await page.evaluate(()=>statusTick());await page.mouse.wheel(0,120);
  const scaleAfterTick=await page.evaluate(()=>viewport.scale);
  results.zoom={passed:scaleAfterTick<scaleBeforeTick&&scaleAfterTick>0,before:scaleBeforeTick,after:scaleAfterTick};
  // 连线起点正在变化的输出节点；mousemove和连线预览在刷新后继续有效。
  const port=await page.locator('.output-node .port.out').boundingBox();
  await page.mouse.move(port.x+port.width/2,port.y+port.height/2);await page.mouse.down();await page.mouse.move(1200,430);
  await page.evaluate(()=>{window.savedLinkOrigin=document.querySelector('.output-node .port.out');statusTick();});await page.mouse.move(1320,470);
  results.portLink=await page.evaluate(()=>({passed:savedLinkOrigin.isConnected&&tempLink?.from==='out'&&typeof window.onmousemove==='function'&&document.querySelector('.link.temp')!==null,from:tempLink?.from,originConnected:savedLinkOrigin.isConnected}));
  await page.mouse.up();
  await page.keyboard.press('Escape');
  // 后台已经完成时仍即时回填图片，正在写的输入与选区不被替换。
  await input.focus();await input.evaluate(el=>{el.setSelectionRange(1,5);window.savedCompletionInput=el;});
  await page.evaluate(()=>{const source=nodes.find(n=>n.id==='source'),out=nodes.find(n=>n.id==='out');source.running=false;source.runStatus='done';out._pending=[];out.images=[{url:'/fixture.png',runMs:32000}];refreshRunNodes(source,out);});
  await page.waitForSelector('.output-node .output-img-wrap[data-output-url]');
  results.completionWhileEditing=await page.evaluate(()=>({passed:savedCompletionInput.isConnected&&document.activeElement===savedCompletionInput&&savedCompletionInput.selectionStart===1&&savedCompletionInput.selectionEnd===5&&!!document.querySelector('.output-node img'),pending:document.querySelectorAll('.output-node [data-pending-id]').length}));
  await page.evaluate(()=>document.activeElement.blur());
  await page.waitForTimeout(30);
  results.finalStateFlushed=await page.evaluate(()=>({passed:document.querySelector('.lookbook-node .node-run-status')?.classList.contains('done')}));
  await page.screenshot({path:path.join(out,'output-state.png')});
  const report={passed:Object.values(results).every(x=>x.passed)&&!errors.length,results,errors};fs.writeFileSync(path.join(out,'verification.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
  if(!report.passed)process.exitCode=1;
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
