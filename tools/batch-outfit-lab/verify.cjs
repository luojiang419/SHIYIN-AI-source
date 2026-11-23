const fs=require('node:fs');
const path=require('node:path');
let chromium;
try{({chromium}=require('playwright'));}catch{({chromium}=require(path.join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')));}
const origin='http://127.0.0.1:3031';
const out=path.resolve(__dirname,'../../本地资料/产出/验证输出/batch-outfit-lab-verification');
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
 const errors=[],checks=[],external=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('request',r=>{if(/\/api\/(canvas-image-tasks|online-image)/.test(r.url()))external.push(r.url());});
 const check=(name,value)=>{if(!value)throw Error(name);checks.push(name);console.log('PASS '+name);};
 let earlyLegacy=false;
 await page.route('**/batch-outfit-lab/demo.js',async route=>{
  await new Promise(resolve=>setTimeout(resolve,1500));
  earlyLegacy=await page.locator('.node[data-id="outfit-batch"] .bo-body').count()===1&&await page.locator('.node[data-id="outfit-batch"] .bo-role-port').count()===2;
  await route.continue();
 });
 const id='verify-'+Date.now();
 await page.goto(origin+'/static/canvas.html?id='+id);
 await page.locator('[data-id="outfit-batch"] .bo-body').waitFor({timeout:30000});
 const node=()=>page.locator('.node[data-id="outfit-batch"]');
 check('演示晚加载前正式节点已经支持双输入',earlyLegacy&&await node().locator('.bo-body').count()===1);
 await page.unroute('**/batch-outfit-lab/demo.js');
 const getPlan=()=>page.evaluate(()=>BatchOutfitDemo.plan(nodes.find(n=>n.id==='outfit-batch')));
 let p=await getPlan();check('真实双输入5项与4/4/4/4/3附件',p.taskCount===5&&p.tasks.map(t=>t.reference_images.length).join(',')==='4,4,4,4,3');
 const cardRefs=()=>node().locator('.bo-task-list button').evaluateAll(cards=>cards.map(card=>[...card.querySelectorAll('.bo-task-input img')].map(img=>img.getAttribute('src'))));
 check('列表显示全部输入且顺序与最终请求一致',JSON.stringify(await cardRefs())===JSON.stringify(p.tasks.map(t=>t.reference_images.map(r=>r.url))));
 check('缩略图标明图号与角色',await node().locator('[data-detail="0"] .bo-task-input small').allTextContents().then(items=>items.join('|')==='图1 · 人物|图2 · 上衣|图3 · 裙装 / 下装|图4 · 鞋靴'));
 const list=()=>node().locator('.bo-task-list');
 const changeView=async view=>{await node().locator('button[data-task-view="'+view+'"]').click();await page.waitForFunction(()=>document.querySelector('.bo-task-list')?.style.maxHeight);};
 const rowState=()=>list().evaluate(el=>{
  const cards=[...el.children],tops=[...new Set(cards.map(c=>c.offsetTop))].sort((a,b)=>a-b);
  const third=tops[Math.min(2,tops.length-1)];
  const bottom=Math.max(...cards.filter(c=>c.offsetTop===third).map(c=>c.offsetTop+c.offsetHeight));
  return {rows:tops.length,height:el.clientHeight,cap:bottom-tops[0],overflow:el.scrollHeight>el.clientHeight+1,widthFits:el.scrollWidth<=el.clientWidth+1};
 });
 await page.waitForFunction(()=>document.querySelector('.bo-task-list')?.style.maxHeight);
 let rows=await rowState();check('列表5项仅显示3行且可滚动',rows.rows===5&&Math.abs(rows.height-rows.cap)<2&&rows.overflow&&rows.widthFits);
 await page.evaluate(()=>{viewport={x:-700,y:0,scale:.8};applyViewport();const top=document.querySelector('.bo-task-preview').getBoundingClientRect().top;viewport.y+=100-top;applyViewport();});
 const beforeWheel=await page.evaluate(()=>JSON.stringify(viewport));
 const listBox=await list().boundingBox();await page.mouse.move(listBox.x+listBox.width/2,listBox.y+listBox.height/2);await page.mouse.wheel(0,600);await page.waitForTimeout(120);
 check('滚轮仅滚动任务列表不缩放或移动画布',await list().evaluate(el=>el.scrollTop>0)&&await page.evaluate(()=>JSON.stringify(viewport))===beforeWheel);
 await node().locator('[data-detail="4"]').click();check('滚动后可打开第5项例外',await page.locator('[data-task-ref="boots"]').isChecked()===false);await page.locator('[data-close]').click();
 await list().evaluate(el=>el.scrollTop=0);
 await node().locator('.bo-task-preview').screenshot({path:path.join(out,'task-view-list.png')});
 await changeView('thumbnails');rows=await rowState();
 check('缩略图5项分两列共3行',rows.rows===3&&!rows.overflow&&rows.widthFits);
 check('两种视图均显示实际全部附件',JSON.stringify(await cardRefs())===JSON.stringify(p.tasks.map(t=>t.reference_images.map(r=>r.url))));
 await page.evaluate(()=>{
  for(let i=6;i<=8;i++){
   nodes.push({id:'view-extra-'+i,type:'image',url:'/batch-outfit-lab/assets/person-01.png?view='+i,name:'人物'+i,x:3000,y:180+i*260,w:240,h:240});
   connections.push({id:'view-edge-'+i,from:'view-extra-'+i,to:'outfit-batch',inputRole:'batch-targets'});
  }
  refreshNodes(['outfit-batch']);
 });
 await page.waitForFunction(()=>document.querySelector('.bo-task-list')?.style.maxHeight);
 rows=await rowState();check('缩略图8项超过3行时内部滚动',rows.rows===4&&Math.abs(rows.height-rows.cap)<2&&rows.overflow&&rows.widthFits);
 await page.evaluate(()=>applyTheme('dark'));
 await node().locator('.bo-task-preview').screenshot({path:path.join(out,'task-view-thumbnails.png')});
 await page.evaluate(()=>{applyTheme('light');nodes=nodes.filter(n=>!n.id.startsWith('view-extra-'));connections=connections.filter(c=>!c.id.startsWith('view-edge-'));refreshNodes(['outfit-batch']);});
 await changeView('list');
 check('两个真实端口',await node().locator('.bo-role-port').count()===2);
 for(const scale of [.4,.8,1.2]){
  await page.evaluate(scale=>{viewport={x:200-1100*scale,y:45-180*scale,scale};applyViewport();},scale);
  await page.waitForTimeout(80);
  const ports=await node().evaluate(el=>{
   const edge=el.getBoundingClientRect().left;
   return [...el.querySelectorAll('.bo-role-port')].map(port=>{
    const label=port.querySelector('.bo-port-label').getBoundingClientRect(),hit=port.getBoundingClientRect();
    const row=el.querySelector(`[data-bo-input="${port.dataset.inputRole}"] > .bo-row`).getBoundingClientRect();
    const marker=getComputedStyle(port,'::after');
    return {outside:label.right<edge,separate:label.right<hit.left,aligned:Math.abs((hit.top+hit.bottom-row.top-row.bottom)/2)<1,dot:marker.content==='""'&&marker.width==='14px'&&marker.height==='14px'};
   });
  });
  check('端口标签外置分离且对齐 '+scale,ports.every(p=>p.outside&&p.separate&&p.aligned&&p.dot));
 }
 await page.evaluate(()=>{viewport={x:-600,y:20,scale:.8};applyViewport();});
 await node().locator('[data-detail="4"]').click();
 check('第5项默认排除鞋靴',await page.locator('[data-task-ref="boots"]').isChecked()===false);
 check('最终提示词无鞋靴指令',!(await page.locator('[data-final-prompt]').innerText()).includes('鞋靴'));
 await page.locator('[data-task-ref="boots"]').check();
 check('启用靴子立即变4附件',(await getPlan()).tasks[4].reference_images.length===4);
 check('启用单品同步更新列表缩略图',(await cardRefs())[4].length===4);
 await page.locator('[data-task-ref="boots"]').uncheck();
 check('排除单品同步移除列表缩略图',(await cardRefs())[4].length===3);
 await page.locator('[data-task-note]').fill('只保留这张的白墙');await page.locator('[data-framing]').focus();
 check('逐项补充只作用第五项',(await getPlan()).tasks[4].prompt.includes('白墙')&&!(await getPlan()).tasks[0].prompt.includes('白墙'));
 await page.screenshot({path:path.join(out,'fifth-task-preview.png'),fullPage:true});
 await page.locator('[data-close]').click();
 await node().locator('[data-role="skirt"]').selectOption('top');
 check('重复角色禁用执行',await node().locator('[data-run]').isDisabled());
 await node().locator('[data-role="skirt"]').selectOption('bottom');
 await changeView('thumbnails');
 await page.evaluate(async()=>{await saveCanvas();});await page.reload();await page.waitForFunction(()=>typeof canvas!=='undefined'&&canvas&&nodes.some(n=>n.id==='outfit-batch'));
 await page.evaluate(()=>{viewport={x:-600,y:20,scale:.8};applyViewport();render();});await node().locator('.bo-body').waitFor();
 check('刷新恢复逐项例外',(await getPlan()).tasks[4].reference_images.length===3&&(await getPlan()).tasks[4].prompt.includes('白墙'));
 check('刷新记住任务预览视图',await node().locator('button[data-task-view="thumbnails"]').getAttribute('aria-pressed')==='true');
 await changeView('list');
 // Use actual mouse drag to detach and reconnect B from the garment group.
 await page.evaluate(()=>{viewport={x:30,y:70,scale:.5};applyViewport();});
 let port=await node().locator('[data-input-role="batch-shared"]').boundingBox();
 await page.mouse.move(port.x+port.width/2,port.y+port.height/2);await page.mouse.down();await page.mouse.move(1500,800,{steps:10});await page.mouse.up();
 await page.waitForTimeout(250);
 check('B端口拖离断开不影响A目标',(await getPlan()).targets.length===5&&(await getPlan()).shared.length===0);
 let source=await page.locator('[data-id="garments"] > .port.out').boundingBox();port=await node().locator('[data-input-role="batch-shared"]').boundingBox();
 await page.mouse.move(source.x+source.width/2,source.y+source.height/2);await page.mouse.down();await page.mouse.move(port.x+port.width/2,port.y+port.height/2,{steps:20});await page.mouse.up();
 await page.waitForTimeout(250);
 check('真实拖线重新连接B恢复5项',(await getPlan()).taskCount===5&&(await getPlan()).shared.length===3);
 // Additional image can connect to the same B port without replacing the existing group.
 await page.evaluate(()=>{const n={id:'extra-shared',type:'image',url:'/batch-outfit-lab/assets/top.png?extra',name:'额外参考',x:300,y:1800,w:240,h:240,preserveOutputThumbnailSize:true};addNode(n);});
 await page.evaluate(()=>{viewport={x:20,y:-300,scale:.5};applyViewport();});
 source=await page.locator('[data-id="extra-shared"] > .port.out').boundingBox();port=await node().locator('[data-input-role="batch-shared"]').boundingBox();
 await page.mouse.move(source.x+source.width/2,source.y+source.height/2);await page.mouse.down();await page.mouse.move(port.x+port.width/2,port.y+port.height/2,{steps:20});await page.mouse.up();await page.waitForTimeout(200);
 check('B支持多条入线不替换原组',(await getPlan()).shared.length===4);
 await page.evaluate(()=>{connections=connections.filter(c=>c.from!=='extra-shared');nodes=nodes.filter(n=>n.id!=='extra-shared');render();scheduleSave();});
 // Scrambled completion must retain target order and only retry failures.
 await page.evaluate(async()=>{await BatchOutfitDemo.run(nodes.find(n=>n.id==='outfit-batch'));});
 await page.waitForFunction(()=>document.querySelector('[data-id="outfit-batch"] fieldset')?.disabled);
 check('执行期间配置冻结',await node().locator('[data-role="top"]').isDisabled());
 const frozenRunId=await page.evaluate(()=>nodes.find(n=>n.id==='outfit-batch').batchDemoRun.id);
 await page.evaluate(async()=>{await saveCanvas();});await page.reload();
 await page.waitForFunction(()=>typeof canvas!=='undefined'&&canvas&&nodes.some(n=>n.id==='outfit-batch'));
 await page.evaluate(()=>{viewport={x:-600,y:20,scale:.8};applyViewport();render();});
 await page.waitForFunction(()=>nodes.find(n=>n.id==='outfit-batch').batchDemoRun?.status==='complete');
 let run=await page.evaluate(()=>nodes.find(n=>n.id==='outfit-batch').batchDemoRun);
 check('运行中刷新恢复原任务不重复创建',run.id===frozenRunId&&run.tasks.every(t=>t.attempt===1));
 check('快照包含实际size与最终参考请求',run.tasks.every(t=>typeof t.payload.size==='string'&&t.payload.size&&t.payload.reference_images.length===t.reference_images.length));
 check('部分失败4成功1失败',run.tasks.filter(t=>t.status==='succeeded').length===4&&run.tasks[2].status==='failed');
 check('乱序完成仍保留输入顺序',run.tasks.map(t=>t.target.id).join(',')==='person-01,person-02,person-03,person-04,person-05');
 await page.evaluate(async()=>{await BatchOutfitDemo.retry(nodes.find(n=>n.id==='outfit-batch'));});
 await page.waitForFunction(()=>nodes.find(n=>n.id==='outfit-batch').batchDemoRun?.status==='complete');
 run=await page.evaluate(()=>nodes.find(n=>n.id==='outfit-batch').batchDemoRun);
 check('只失败项增加attempt',run.tasks.every((t,i)=>t.status==='succeeded'&&t.attempt===(i===2?2:1)));
 await page.evaluate(async()=>{await saveCanvas();});await page.reload();await page.waitForFunction(()=>typeof canvas!=='undefined'&&canvas&&nodes.some(n=>n.id==='outfit-batch'));
 await page.evaluate(()=>{viewport={x:-600,y:20,scale:.8};applyViewport();render();});await node().locator('.bo-body').waitFor();
 check('刷新保留执行结果与快照',(await page.evaluate(()=>nodes.find(n=>n.id==='outfit-batch').batchDemoRun.tasks[2].attempt))===2);
 await page.evaluate(()=>fitAllNodesViewport());await page.screenshot({path:path.join(out,'canvas-overview.png'),fullPage:true});
 await page.evaluate(()=>{viewport={x:-620,y:30,scale:.75};applyViewport();});await page.screenshot({path:path.join(out,'batch-node-detail.png'),fullPage:true});
 await page.setViewportSize({width:1800,height:1800});
 await node().locator('.bo-task-list').screenshot({path:path.join(out,'task-input-cards.png')});
 await page.evaluate(()=>applyTheme('dark'));
 await node().locator('.bo-task-list').screenshot({path:path.join(out,'task-input-cards-dark.png')});
 await page.evaluate(()=>applyTheme('light'));
 await page.setViewportSize({width:1800,height:1200});
 await node().locator('[data-detail="4"]').click();
 for(const width of [1056,422,352]){await page.setViewportSize({width,height:1000});const bounds=await page.locator('.bo-dialog').evaluate(e=>({left:e.getBoundingClientRect().left,right:e.getBoundingClientRect().right,scroll:e.scrollWidth,client:e.clientWidth}));check('预览适配视口'+width,bounds.left>=0&&bounds.right<=width&&bounds.scroll<=bounds.client+1);}
 await page.setViewportSize({width:1800,height:1200});await page.evaluate(()=>applyTheme('dark'));
 await page.screenshot({path:path.join(out,'fifth-task-dark.png'),fullPage:true});
 check('深色演示使用项目主题色',await page.locator('.bo-dialog').evaluate(e=>getComputedStyle(e).backgroundColor!=='rgb(252, 247, 241)'));
 await page.evaluate(()=>applyTheme('light'));
 await page.locator('[data-close]').click();
 await page.setViewportSize({width:1800,height:1200});await page.goto(origin+'/static/canvas.html?id=legacy-batch');await page.locator('[data-id="outfit-batch"] .batch-input-count').waitFor();
 check('旧节点保持原8张逐图处理',await page.locator('[data-id="outfit-batch"] .batch-input-count strong').innerText()==='8');
 check('无付费生成请求',external.length===0);check('页面脚本异常0',errors.length===0);
 fs.writeFileSync(path.join(out,'verification.json'),JSON.stringify({checks,errors,external,plan:p,run},null,2));
 console.log(JSON.stringify({passed:checks.length,checks,errors,external},null,2));await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
