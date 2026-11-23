// 正式画布分类换装验收；仅连接production_server.py隔离供应商，不访问付费平台。
const fs=require('node:fs');
const path=require('node:path');
let chromium;
try{({chromium}=require('playwright'));}catch{({chromium}=require(path.join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')));}
const origin=process.env.OUTFIT_PRODUCTION_ORIGIN||'http://127.0.0.1:3043';
const out=process.env.OUTFIT_CATEGORIES_VERIFY_DIR||path.resolve(__dirname,'../../本地资料/产出/验证输出/batch-outfit-categories-check');
(async()=>{
 fs.mkdirSync(out,{recursive:true});
 const options={headless:true};
 if(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE)options.executablePath=process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
 else if(process.platform==='win32'){
  const cache=path.join(process.env.LOCALAPPDATA,'ms-playwright');
  const installed=fs.readdirSync(cache).filter(n=>/^chromium_headless_shell-\d+$/.test(n)).sort((a,b)=>Number(b.split('-').pop())-Number(a.split('-').pop()));
  if(installed.length)options.executablePath=path.join(cache,installed[0],'chrome-headless-shell-win64/chrome-headless-shell.exe');
 }
 const browser=await chromium.launch(options);
 try{
 const page=await browser.newPage({viewport:{width:1800,height:1250}}),checks=[],errors=[],requests=[];
 page.on('pageerror',error=>errors.push(error.message));
 page.on('request',request=>{if(request.method()==='POST'&&request.url().endsWith('/api/canvas-image-tasks'))requests.push(request.postDataJSON());});
 const check=(name,value)=>{if(!value)throw Error(name);checks.push(name);console.log('PASS '+name);};
 const id='categories-'+Date.now();
 await page.goto(origin+'/static/canvas.html?id='+id);
 await page.waitForFunction(()=>typeof CanvasBatchOutfit==='object'&&typeof canvas==='object'&&!!canvas?.id);
 const ownerId=await page.evaluate(()=>{
  nodes=[];connections=[];
  const owner=addBatchGeneratorNode({x:700,y:100});
  let sourceIndex=0;
  const inputs=[['person','batch-targets',2,'person-01'],['top','batch-top',2,'top'],['bottom','batch-bottom',3,'skirt'],['pose','batch-pose',1,'person-03'],['background','batch-background',1,'boots']];
  for(const[key,role,count,file]of inputs)for(let i=0;i<count;i++){
   const image={id:key+i,type:'image',x:30+(sourceIndex%2)*280,y:80+Math.floor(sourceIndex/2)*280,w:240,h:240,preserveOutputThumbnailSize:true,url:'/batch-outfit-lab/assets/'+file+'.png?category='+key+i,name:key+i};sourceIndex++;
   nodes.push(image);connections.push({id:'category-link-'+key+i,from:image.id,to:owner.id,inputRole:role});
  }
  render();viewport={x:20,y:20,scale:.85};applyViewport();scheduleSave();return owner.id;
 });
 const node=()=>page.locator(`.node[data-id="${ownerId}"]`);
 const plan=()=>page.evaluate(key=>CanvasBatchOutfit.plan(nodes.find(n=>n.id===key)),ownerId);
 const run=()=>page.evaluate(key=>nodes.find(n=>n.id===key).batchOutfitRun,ownerId);
 const waitCount=number=>page.waitForFunction(([key,count])=>CanvasBatchOutfit.plan(nodes.find(n=>n.id===key)).taskCount===count,[ownerId,number]);
 await node().locator('.bo-category-inputs').waitFor();
 check('正式新建节点默认分类组合与简洁模式',await node().getAttribute('data-outfit-input-mode')==='compact'&&(await plan()).schema==='batch-outfit-plan.v2');
 check('九类正式端口与九类启用开关',await node().locator('.bo-role-port').count()===9&&await node().locator('[data-outfit-enabled][role="switch"]').count()===9);
 check('2目标2上装3下装展开12项',(await plan()).valid&&(await plan()).taskCount===12);
 check('附件有序包含人物动作背景上下装',JSON.stringify((await plan()).tasks[0].reference_roles)==='["目标人物","参考动作","背景参考","上装","下装"]');
 check('参考动作与背景接入后原姿态和原背景保留开关禁用',await node().locator('[data-preserve="pose"]').isDisabled()&&await node().locator('[data-preserve="scene"]').isDisabled());
 check('参考背景主导全组合重打光并清除旧背景',(await plan()).tasks.every(t=>t.prompt.includes('图3是本项唯一的背景与环境光依据')&&t.prompt.includes('彻底移除原背景')&&t.prompt.includes('不沿用图1或衣物参考图的原始打光')&&t.prompt.includes('禁止抠图粘贴')));
 check('有参考背景时禁用原构图并使用自动景别',await node().locator('[data-preserve="frame"]').isDisabled()&&(await node().locator('[data-preserve="frame"]').locator('..').innerText()).includes('自动景别')&&(await plan()).tasks.every(t=>t.framing==='scene-auto'&&t.prompt.includes('以同一景深位置的门窗')));
 await node().locator('[data-outfit-enabled="background"]').uncheck();
 check('背景开关不增加任务且恢复保留约束',(await plan()).taskCount===12&&(await plan()).tasks[0].prompt.includes('保留图1原背景'));
 check('停用背景后恢复原构图开关与原景别',!(await node().locator('[data-preserve="frame"]').isDisabled())&&(await plan()).tasks.every(t=>t.framing==='original'&&!t.prompt.includes('自动景别：')));
 await node().locator('[data-outfit-enabled="background"]').check();
 await node().locator('[data-outfit-mode="ports"]').click();
 await node().locator('.bo-category-inputs[data-input-mode="ports"]').waitFor();
 check('标题右上角分段切换与紧凑端口行',await node().locator('.node-head-actions .bo-input-mode-switch').count()===1&&await node().locator('.bo-category-materials:visible').count()===0);
 for(const scale of [.5,1.1]){
  await page.evaluate(value=>{viewport.scale=value;applyViewport();nodes.filter(n=>n.batchOutfit?.schema==='categories-v2').forEach(n=>refreshNodes([n.id]));},scale);
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  check('端口按实际输入行居中 scale='+scale,await node().evaluate(el=>[...el.querySelectorAll('.bo-role-port')].every(port=>{const row=el.querySelector(`[data-bo-input="${port.dataset.inputRole}"]>.bo-row`).getBoundingClientRect(),rect=port.getBoundingClientRect();return Math.abs(rect.top+rect.height/2-row.top-row.height/2)<2;})));
 }
 await page.evaluate(()=>{viewport={x:20,y:20,scale:.85};applyViewport();});
 check('分类端口连接校验及单一动作多线输入待检查',await page.evaluate(key=>canConnect('top0',key,'batch-top')&&!canConnect('top0',key,'invalid')&&!canConnect(key,key,'batch-top'),ownerId));
 await page.evaluate(key=>{connections=connections.filter(c=>!(c.to===key&&c.inputRole==='batch-top'));render();},ownerId);
 let source=await page.locator('.node[data-id="top0"]>.port.out').boundingBox(),target=await node().locator('[data-input-role="batch-top"]').boundingBox();
 await page.mouse.move(source.x+source.width/2,source.y+source.height/2);await page.mouse.down();await page.mouse.move(target.x+target.width/2,target.y+target.height/2,{steps:15});await page.mouse.up();
 await page.waitForFunction(key=>CanvasBatchOutfit.plan(nodes.find(n=>n.id===key)).groups.top.length===1,ownerId);
 check('真实拖线接入分类端口并重算组合',(await plan()).valid&&(await plan()).groups.top.length===1);
 await page.evaluate(key=>{connections.push({id:'second-top',from:'top1',to:key,inputRole:'batch-top'});syncGeneratorInputs();render();},ownerId);
 await waitCount(12);
 await page.screenshot({path:path.join(out,'ports.png'),fullPage:true});
 await node().locator('[data-outfit-mode="compact"]').click();
 const chooser=page.waitForEvent('filechooser');await node().locator('[data-outfit-upload="shared"]').click();
 await(await chooser).setFiles(path.join(__dirname,'assets/boots.png'));
 await page.waitForFunction(key=>CanvasBatchOutfit.plan(nodes.find(n=>n.id===key)).tasks[0].reference_images.length===6,ownerId);
 check('手动上传持久素材且共享参考不倍增',(await plan()).taskCount===12&&(await plan()).groups.shared.length===1);
 // drop使用真实File与DataTransfer，验证分类单图上传替换和手动优先。
 const png=fs.readFileSync(path.join(__dirname,'assets/top.png')).toString('base64');
 await node().locator('[data-outfit-drop="background"]').evaluate((section,base64)=>{
  const bytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0)),transfer=new DataTransfer();transfer.items.add(new File([bytes],'background-drop.png',{type:'image/png'}));
  section.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
 },png);
 await page.waitForFunction(key=>CanvasBatchOutfit.plan(nodes.find(n=>n.id===key)).groups.background[0]?.name==='background-drop.png',ownerId);
 check('背景格子拖入上传并覆盖连线参考',(await plan()).groups.background.length===1&&(await plan()).taskCount===12);
 await page.evaluate(async()=>await saveCanvas());
 await page.reload();await node().locator('.bo-category-inputs').waitFor();
 check('刷新保留分类模式、手动素材和所有连线',(await plan()).valid&&(await plan()).taskCount===12&&(await plan()).groups.background[0].name==='background-drop.png'&&await node().getAttribute('data-outfit-input-mode')==='compact');
 await node().locator('[data-detail="0"]').click();
 check('有背景的单项构图默认显示自动景别',(await page.locator('.bo-dialog [data-framing] option:checked').innerText())==='自动景别 · 匹配参考背景');
 await page.locator('.bo-dialog [data-task-note]').fill('仅第一套保留袖口细节');await page.locator('.bo-dialog [data-framing]').focus();
 await page.locator('.bo-dialog [data-framing]').selectOption('close');
 check('组合级例外不影响同一人物的其他搭配',(await plan()).tasks[0].prompt.includes('仅第一套保留袖口细节')&&!(await plan()).tasks[1].prompt.includes('仅第一套保留袖口细节'));
 const task=(await plan()).tasks[0];
 check('正式请求预览与最终有序附件匹配',await page.locator('.bo-dialog .bo-attachments>span').count()===6&&(await page.locator('[data-final-prompt]').innerText())===task.prompt);
 await page.locator('[data-confirm-task]').click();
 const waitComplete=()=>page.waitForFunction(key=>{const n=nodes.find(n=>n.id===key);return n.batchOutfitRun&&n.batchOutfitRun.status!=='running';},ownerId,{timeout:30000});
 await waitComplete();
 check('仅生成本项只提交一项正式协议',requests.length===1&&(await run()).tasks.length===1&&(await run()).plan.selectedOnly===true&&requests[0].n===1&&requests[0].auto_optimize_prompt===false);
 check('实际提交提示词保留背景重打光及局部边界',requests[0].prompt===task.prompt&&requests[0].prompt.includes('不为落地补出画外身体')&&requests[0].prompt.includes('最终背景约束'));
 const firstId=(await run()).id;
 await node().locator('[data-run]').click();
 await page.waitForFunction(([key,old])=>nodes.find(n=>n.id===key).batchOutfitRun?.id!==old,[ownerId,firstId]);
 await page.waitForFunction(key=>nodes.find(n=>n.id===key).running,ownerId);
 check('执行中分类上传与开关禁用',await node().locator('[data-outfit-enabled="top"]').isDisabled());
 const snapshot=await run();
 await page.reload();await node().locator('.bo-category-inputs').waitFor();await waitComplete();
 check('12项冻结刷新续查不重复提交',requests.length===13&&(await run()).id===snapshot.id&&(await run()).tasks.length===12);
 check('全组合每项附件包含共用动作背景和指定单品',requests.slice(1).every(r=>r.reference_images.length===6&&r.prompt.includes('只作为动作参考')&&r.prompt.includes('将目标背景替换为')));
 check('模拟供应商明确失败仅一项',(await run()).tasks.filter(t=>t.status==='failed').length===1);
 await node().locator('[data-retry]').click();await waitComplete();
 await page.waitForFunction(key=>nodes.find(n=>n.id===key).batchOutfitRun.tasks.every(t=>t.status==='succeeded'),ownerId);
 check('分类任务只重试失败且参数保持原快照',requests.length===14&&requests.at(-1).prompt===requests[3].prompt);
 check('12项输出按组合索引排序且保留之前单项输出',await page.evaluate(key=>{const r=nodes.find(n=>n.id===key).batchOutfitRun,o=nodes.find(n=>n.id===r.outputId);const current=o.images.filter(i=>i.outfitBatchId===r.id);return JSON.stringify(current.map(i=>i.outfitIndex))===JSON.stringify(Array.from({length:12},(_,i)=>i))&&o.images.length===13;},ownerId));
 await node().locator('[data-outfit-mode="ports"]').click();
 for(const theme of ['dark','light','pure-white']){
  await page.evaluate(mode=>StudioTheme.apply(mode),theme);
  check('正式节点继承软件主题 '+theme,await node().evaluate(el=>getComputedStyle(el.querySelector('.bo-body')).getPropertyValue('--bo-text').trim()===getComputedStyle(el).getPropertyValue('--text').trim()));
 }
 await page.evaluate(()=>StudioTheme.apply('dark'));
 await node().locator('[data-outfit-mode="compact"]').click();await page.screenshot({path:path.join(out,'compact.png'),fullPage:true});
 check('页面脚本异常0',errors.length===0);
 fs.writeFileSync(path.join(out,'verification.json'),JSON.stringify({checks,errors,requests,run:await run(),paidGenerations:0},null,2));
 console.log('PASSED '+checks.length);
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exit(1);});
