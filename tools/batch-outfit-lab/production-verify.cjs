const fs=require('node:fs');
const path=require('node:path');
let chromium;
try{({chromium}=require('playwright'));}catch{({chromium}=require(path.join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')));}
const origin=process.env.OUTFIT_PRODUCTION_ORIGIN||'http://127.0.0.1:3032';
const out=process.env.OUTFIT_PRODUCTION_VERIFY_DIR||path.resolve(__dirname,'../../本地资料/产出/验证输出/batch-outfit-production-verification');
(async()=>{
 fs.mkdirSync(out,{recursive:true});
 const browserOptions={headless:true};
 if(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE)browserOptions.executablePath=process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
 else if(process.platform==='win32'){
  const cache=path.join(process.env.LOCALAPPDATA,'ms-playwright');
  const installed=fs.readdirSync(cache).filter(n=>/^chromium_headless_shell-\d+$/.test(n)).sort((a,b)=>Number(b.split('-').pop())-Number(a.split('-').pop()));
  if(installed.length)browserOptions.executablePath=path.join(cache,installed[0],'chrome-headless-shell-win64/chrome-headless-shell.exe');
 }
 const browser=await chromium.launch(browserOptions);
 const page=await browser.newPage({viewport:{width:1800,height:1200}});
 const checks=[],errors=[],requests=[];let interrupt=false,unknownId='';
 const check=(name,value)=>{if(!value)throw Error(name);checks.push(name);console.log('PASS '+name);};
 page.on('pageerror',error=>errors.push(error.message));
 page.on('request',request=>{
  if(request.method()==='POST'&&request.url().endsWith('/api/canvas-image-tasks')){
   const body=request.postDataJSON();requests.push(body);
   if(interrupt&&body.prompt_context.batch_index===0)unknownId='canvas_img_'+body.prompt_context.batch_outfit_request_id;
  }
 });
 const id='native-'+Date.now();await page.goto(origin+'/static/canvas.html?id='+id);
 const node=()=>page.locator('.node[data-id="outfit-batch"]');
 await node().locator('.bo-body').waitFor();
 const plan=()=>page.evaluate(()=>CanvasBatchOutfit.plan(nodes.find(n=>n.id==='outfit-batch')));
 const state=()=>page.evaluate(()=>nodes.find(n=>n.id==='outfit-batch').batchOutfitRun);
 check('原生源码渲染批量换装而非注入演示',await node().locator('.node-title').innerText()==='批量换装'&&await page.locator('script[src="/batch-outfit-lab/demo.js"]').count()===0);
 check('5张目标共享3件衣物，附件4/4/4/4/3',(await plan()).tasks.map(t=>t.reference_images.length).join(',')==='4,4,4,4,3');
 check('两个原生角色输入端口',await node().locator('.bo-role-port').count()===2);
 check('保留范围为4个小开关',await node().locator('[role="switch"]').count()===4);
 const created=await page.evaluate(()=>{const n=addBatchGeneratorNode({x:3500,y:0});return {id:n.id,mode:n.batchMode,title:n.title};});
 check('新建批量节点默认换装模式与名称',created.mode==='shared-outfit'&&created.title==='批量换装');
 const futureLink=await page.evaluate(id=>{
  const accepts=canConnect(id,'outfit-batch','batch-targets');connections.push({id:'future-link',from:id,to:'outfit-batch',inputRole:'batch-targets'});
  const cycleBlocked=!canConnect('outfit-batch',id,'batch-targets');connections=connections.filter(c=>c.id!=='future-link');return accepts&&cycleBlocked;
 },created.id);
 check('支持未生成的上游图片节点并阻止循环连线',futureLink);
 await page.evaluate(id=>{nodes=nodes.filter(n=>n.id!==id);render();},created.id);
 const quick=await page.evaluate(()=>{
  const source={id:'quick-fixture',type:'image',url:'/batch-outfit-lab/assets/person-01.png',x:3500,y:3000,w:240,h:240};nodes.push(source);
  const created=addQuickActionNode(source,'batchGenerator'),role=connections.find(c=>c.to===created.id)?.inputRole;
  nodes=nodes.filter(n=>![created.id,source.id].includes(n.id));connections=connections.filter(c=>c.to!==created.id);render();
  return role;
 });
 check('快捷批量换装明确绑定A目标端口',quick==='batch-targets');
 await page.evaluate(()=>{viewport={x:30,y:70,scale:.5};applyViewport();});
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 await node().locator('[data-input-role="batch-shared"]').waitFor({state:'visible'});
 let port=await node().locator('[data-input-role="batch-shared"]').boundingBox();
 await page.mouse.move(port.x+port.width/2,port.y+port.height/2);await page.mouse.down();await page.mouse.move(1550,850,{steps:10});await page.mouse.up();
 check('拖离B只断开共享衣物',(await plan()).shared.length===0&&(await plan()).targets.length===5);
 let source=await page.locator('.node[data-id="garments"] > .port.out').boundingBox();port=await node().locator('[data-input-role="batch-shared"]').boundingBox();
 await page.mouse.move(source.x+source.width/2,source.y+source.height/2);await page.mouse.down();await page.mouse.move(port.x+port.width/2,port.y+port.height/2,{steps:20});await page.mouse.up();
 check('真实拖线接回B恢复计划',(await plan()).valid&&(await plan()).taskCount===5);
 await page.evaluate(()=>{viewport={x:-600,y:15,scale:.8};applyViewport();});
 await node().locator('[data-detail="4"]').click();
 check('第5项只发送人物上衣裙装',!(await page.locator('[data-final-prompt]').innerText()).includes('鞋靴'));
 await page.locator('[data-close]').click();
 const waitComplete=()=>page.waitForFunction(()=>nodes.find(n=>n.id==='outfit-batch').batchOutfitRun?.status!=='running'&&nodes.find(n=>n.id==='outfit-batch').batchOutfitRun?.tasks.every(t=>['succeeded','failed','unknown'].includes(t.status)),{timeout:20000});
 await node().locator('[data-run]').click();
 await page.waitForFunction(()=>nodes.find(n=>n.id==='outfit-batch').batchOutfitRun?.tasks.length===5);
 await page.waitForFunction(async()=>{const d=await(await fetch('/api/canvases/'+canvas.id)).json();return !!d.canvas.nodes.find(n=>n.id==='outfit-batch')?.batchOutfitRun;});
 await page.waitForFunction(async()=>{const d=await(await fetch('/outfit-fixture/requests')).json();const ids=nodes.find(n=>n.id==='outfit-batch').batchOutfitRun.tasks.map(t=>t.taskId);return d.requests.filter(r=>ids.includes(r.id)).length===5;});
 const first=await state();check('提交前冻结完整参数和确定性任务ID',first.tasks.every(t=>t.payload.prompt&&t.payload.reference_images.length>=3&&/^canvas_img_[0-9a-f]{32}$/.test(t.taskId)));
 check('执行中衣物与参数配置禁用',await node().locator('[data-role="top"]').isDisabled());
 await page.reload();await node().locator('.bo-body').waitFor();await waitComplete();
 let run=await state();
 check('执行中刷新续查同一轮且没有重发',run.id===first.id&&requests.length===5);
 check('并发乱序完成4成功1失败',run.tasks.filter(t=>t.status==='succeeded').length===4&&run.tasks[2].status==='failed');
 const sorted=()=>page.evaluate(()=>{const owner=nodes.find(n=>n.id==='outfit-batch'),out=nodes.find(n=>n.id===owner.batchOutfitRun.outputId);return out.images.filter(i=>i.outfitBatchId===owner.batchOutfitRun.id).map(i=>i.outfitIndex);});
 check('正式输出组保持目标顺序',JSON.stringify(await sorted())==='[0,1,3,4]');
 check('请求按最终顺序发多图且关闭额外润色',requests.every((r,i)=>r.reference_images.length===[4,4,4,4,3][i]&&r.auto_optimize_prompt===false&&r.quality==='auto'));
 await page.evaluate(()=>{const n=nodes.find(n=>n.id==='outfit-batch');n.batchOutfit.instruction='下一轮使用不同要求';refreshNodes([n.id]);});
 await node().locator('[data-retry]').click();await page.waitForFunction(()=>nodes.find(n=>n.id==='outfit-batch').batchOutfitRun.tasks[2].attempt===2);await waitComplete();
 run=await state();
 check('只重试失败一项且固定原参数',requests.length===6&&requests[5].prompt===requests[2].prompt&&run.tasks.every((t,i)=>t.attempt===(i===2?2:1)));
 check('重试后原输出组按5项顺序保存',JSON.stringify(await sorted())==='[0,1,2,3,4]'&&run.tasks.every(t=>t.status==='succeeded'));
 // 模拟原任务GET中断。必须进入待确认状态，禁止自动新建任务。
 interrupt=true;
 await page.route('**/api/canvas-image-tasks/*',async route=>{
  if(unknownId&&route.request().url().endsWith(unknownId))return route.fulfill({status:404,contentType:'application/json',body:'{"detail":"查询中断测试"}'});
  return route.continue();
 });
 await node().locator('[data-run]').click();await page.waitForFunction(old=>nodes.find(n=>n.id==='outfit-batch').batchOutfitRun?.id!==old,run.id);await waitComplete();
 run=await state();check('查询中断只标记待确认，不重发',run.tasks[0].status==='unknown'&&requests.length===11&&await node().locator('[data-run]').isDisabled());
 await page.unroute('**/api/canvas-image-tasks/*');interrupt=false;
 await node().locator('[data-recheck]').click();await page.waitForFunction(()=>nodes.find(n=>n.id==='outfit-batch').batchOutfitRun.tasks.every(t=>t.status==='succeeded'));
 check('查询原任务恢复成片且无新增POST',requests.length===11);
 // 服务已接受但POST响应丢失：预存的确定性ID仍能查询，不能补发。
 await page.route('**/api/canvas-image-tasks',async route=>{
  if(route.request().postDataJSON().prompt_context.batch_index===1){await route.fetch();return route.abort('failed');}
  return route.continue();
 });
 const secondId=(await state()).id;await node().locator('[data-run]').click();
 await page.waitForFunction(old=>nodes.find(n=>n.id==='outfit-batch').batchOutfitRun?.id!==old,secondId);await waitComplete();
 run=await state();check('提交响应丢失保留原ID并进入待确认',run.tasks[1].status==='unknown'&&/^canvas_img_[0-9a-f]{32}$/.test(run.tasks[1].taskId)&&requests.length===16);
 await page.unroute('**/api/canvas-image-tasks');await node().locator('[data-recheck]').click();
 await page.waitForFunction(()=>nodes.find(n=>n.id==='outfit-batch').batchOutfitRun.tasks.every(t=>t.status==='succeeded'));
 check('响应丢失后查询原任务成功且无重复扣费请求',requests.length===16);
 // 配置冻结及预览限高沿用已确认交互。
 await node().locator('button[data-task-view="thumbnails"]').click();
 await page.evaluate(()=>fitAllNodesViewport());await page.screenshot({path:path.join(out,'native-overview.png'),fullPage:true});
 await page.evaluate(()=>{viewport={x:-620,y:10,scale:.8};applyViewport();});await page.screenshot({path:path.join(out,'native-node.png'),fullPage:true});
 await page.evaluate(async()=>await saveCanvas());await page.reload();await node().locator('.bo-body').waitFor();
 check('刷新恢复结果与视图',await node().locator('button[data-task-view="thumbnails"]').getAttribute('aria-pressed')==='true'&&(await state()).tasks.every(t=>t.status==='succeeded'));
 await page.route('**/api/canvases/*',async route=>route.request().method()==='PUT'?route.fulfill({status:503,contentType:'application/json',body:'{"detail":"保存失败测试"}'}):route.continue());
 await page.evaluate(()=>CanvasBatchOutfitTasks.run(nodes.find(n=>n.id==='outfit-batch')));
 check('保存未确认时零生成请求且解除运行锁',requests.length===16&&(await state()).tasks.every(t=>t.status==='failed')&&await page.evaluate(()=>!nodes.find(n=>n.id==='outfit-batch').running));
 await page.unroute('**/api/canvases/*');
 await page.goto(origin+'/static/canvas.html?id=legacy-batch');await page.locator('.batch-input-count strong').waitFor();
 check('历史批量节点仍为8图逐图处理',await page.locator('.batch-input-count strong').innerText()==='8');
 check('页面脚本无异常',errors.length===0);
 fs.writeFileSync(path.join(out,'native-verification.json'),JSON.stringify({checks,errors,requests,run},null,2));
 console.log(JSON.stringify({passed:checks.length,checks,errors},null,2));await browser.close();
})().catch(error=>{console.error(error);process.exit(1)});
