// 操作验收只访问专用隔离端口。真实执行按钮在浏览器网络层截获，不调用供应商。
const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
let chromium;
try { ({chromium}=require('playwright')); }
catch { ({chromium}=require(path.join(process.env.USERPROFILE,'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'))); }
const repo=path.resolve(__dirname,'../../..');
const origin='http://127.0.0.1:3041';
const output=process.env.OUTFIT_DEMO_VERIFY_DIR || path.join(repo,'本地资料/产出/验证输出/batch-outfit-interactive-check');
const sample=process.env.OUTFIT_DEMO_SAMPLE_DIR || path.join(repo,'本地资料/产出/验证输出/batch-outfit-action-20261101');
const checks=[];
function check(value,name){if(!value)throw Error(name);checks.push(name);console.log('PASS '+name);}
(async()=>{
 fs.mkdirSync(output,{recursive:true});
 const fixture=path.join(output,'fixture-'+Date.now());
 const env={...process.env};delete env.OUTFIT_DEMO_DESKTOP_TOKEN;
 const service=spawn('python',['-u',path.join(__dirname,'server.py'),'--port','3041','--data-dir',fixture,'--sample-dir',sample],{env,windowsHide:true,stdio:'ignore'});
 let browser;
 try{
  for(let i=0;i<100;i++){try{if((await fetch(origin+'/api/bootstrap')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
  const options={headless:true};
  if(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE)options.executablePath=process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  else if(process.platform==='win32'){
   const cache=path.join(process.env.LOCALAPPDATA,'ms-playwright');
   const installed=fs.readdirSync(cache).filter(n=>/^chromium_headless_shell-\d+$/.test(n)).sort((a,b)=>Number(b.split('-').pop())-Number(a.split('-').pop()));
   if(installed.length)options.executablePath=path.join(cache,installed[0],'chrome-headless-shell-win64/chrome-headless-shell.exe');
  }
  browser=await chromium.launch(options);
  const page=await browser.newPage({viewport:{width:1440,height:1100}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin);await page.waitForFunction(()=>document.querySelectorAll('.task-card').length===1);
  check(await page.locator('#inputs .input-field').count()===9,'九类可操作输入');
  check(await page.locator('#generate-selected').isDisabled(),'未连接正式账号时禁止真实生成');
  await page.locator('#inputs [data-pick="top"]').nth(1).check();
  await page.waitForFunction(()=>document.querySelectorAll('.task-card').length===2);
  await page.locator('#inputs [data-pick="bottom"]').nth(1).check();
  await page.waitForFunction(()=>document.querySelectorAll('.task-card').length===4);
  check(await page.locator('#task-count').innerText()==='4','上装下装全组合');
  await page.locator('#inputs [data-enable="background"]').check();
  await page.locator('[data-detail]').first().click();
  check((await page.locator('#detail-prompt').inputValue()).includes('图3的环境'),'有动作时背景编号为图3');
  check(!(await page.locator('#detail-prompt').inputValue()).includes('保留图1原背景'),'背景替换无保留冲突');
  check(await page.locator('#detail-refs figure').count()===5,'单项展示全部有序附件');
  await page.locator('#close-detail').click();
  await page.locator('button[data-mode="ports"]').click();
  check(await page.locator('[data-source-port]:visible').count()===9,'端口模式显示真实素材节点');
  check(await page.locator('#inputs .upload-grid:visible').count()===0,'端口模式只显示紧凑状态行');
  check(await page.locator('#inputs .input-field').evaluateAll(rows=>rows.every(row=>row.getBoundingClientRect().height<=48)),'端口行高度保持紧凑');
  const head=await page.locator('.node-heading').boundingBox(),toggle=await page.locator('.batch-node .node-input-mode-switch').boundingBox();
  check(toggle.x>head.x+head.width/2,'模式切换统一位于节点标题右上角');
  await page.locator('#sources [data-edit-role="top"]').click();
  check(await page.locator('#input-editor .asset-tile').count()===2,'端口模式可打开素材组编辑');
  await page.locator('#close-input-editor').click();
  await page.locator('#inputs [data-enable="bottom"]').uncheck();
  await page.waitForFunction(()=>document.querySelectorAll('.task-card').length===2);
  const from=await page.locator('[data-source-port="bottom"]').boundingBox();
  const to=await page.locator('[data-input-port="bottom"]').boundingBox();
  await page.mouse.move(from.x+from.width/2,from.y+from.height/2);await page.mouse.down();
  await page.mouse.move(to.x+to.width/2,to.y+to.height/2,{steps:12});await page.mouse.up();
  await page.waitForFunction(()=>document.querySelectorAll('.task-card').length===4);
  check(await page.locator('[data-input-port="bottom"]').evaluate(e=>e.classList.contains('connected')),'鼠标拖线实际连接并重算');
  check(await page.locator('#wires path').count()===5,'连线随角色启用状态绘制');
  await page.locator('#inputs [data-enable="background"]').uncheck();
  await page.locator('[data-source-port="background"]').click();await page.locator('[data-input-port="background"]').click();
  check(await page.locator('#inputs [data-enable="background"]').isChecked(),'点击端口也可连接');
  await page.screenshot({path:path.join(output,'ports.png'),fullPage:true});
  await page.locator('button[data-mode="grid"]').click();
  const uploadFile=path.join(sample,'inputs/top.jpg');
  const chooser=page.waitForEvent('filechooser');await page.locator('#inputs [data-upload="background"]').click();
  await (await chooser).setFiles(uploadFile);
  await page.waitForFunction(()=>document.querySelector('#inputs [data-drop="background"] .asset-name').textContent==='top.jpg');
  check(await page.locator('#inputs [data-drop="background"] .asset-tile').count()===1,'背景单格上传替换原素材');
  check(await page.locator('#task-count').innerText()==='4','动作背景不增加任务数');
  await page.waitForFunction(()=>document.querySelector('#save-status').textContent==='素材与选择已保存');
  await page.reload();await page.waitForFunction(()=>document.querySelectorAll('.task-card').length===4);
  check(await page.locator('#inputs [data-drop="background"] .asset-name').innerText()==='top.jpg','刷新恢复上传文件与选择');
  await page.locator('#simulate').click();
  await page.waitForFunction(()=>document.querySelectorAll('.run-item .run-state').length===4&&[...document.querySelectorAll('.run-state')].every(e=>e.textContent.includes('模拟完成')));
  check(await page.locator('.run-item img').count()===0,'模拟结果明确不冒充生成图片');
  await page.reload();await page.waitForFunction(()=>document.querySelectorAll('.run-state').length===4);
  check((await page.locator('#runs').innerText()).includes('模拟完成'),'刷新恢复运行结果');
  let captured;
  await page.route('**/api/bootstrap',async route=>{const response=await route.fetch();const body=await response.json();body.liveReady=true;body.models=['gemini-3-pro-image-preview'];await route.fulfill({json:body});});
  await page.route('**/api/runs',async route=>{
   captured=route.request().postDataJSON();
   await route.fulfill({json:{id:captured.requestId.replaceAll('-',''),mode:'live',status:'complete',createdAt:Date.now()/1000,tasks:[{name:'验收拦截，未提交供应商',status:'failed',error:'浏览器协议验收：未真实生成'}]}});
  });
  await page.reload();await page.waitForFunction(()=>!document.querySelector('#generate-selected').disabled);
  await page.locator('[data-select-task]').nth(2).check();await page.locator('#generate-selected').click();
  await page.waitForFunction(()=>document.querySelector('#runs').textContent.includes('验收拦截'));
  check(captured.mode==='live'&&captured.taskKeys.length===1&&captured.state.groups.background.selected.length===1,'真实按钮只发送所选单项及当前背景');
  await page.locator('[data-node-view="replicate"]').click();
  await page.waitForSelector('#replicate-node button[data-pose-input-mode="compact"]');
  check(await page.locator('#replicate-node .pose-replicate-input-row:visible').count()===0,'一键复刻简洁模式隐藏端口行');
  const chooserPose=page.waitForEvent('filechooser');await page.locator('[data-pose-replicate-upload-role="target-image"]').click();
  await (await chooserPose).setFiles(path.join(sample,'inputs/top.jpg'));
  await page.waitForSelector('#replicate-node .pose-replicate-target-thumb');
  await page.locator('#replicate-node button[data-pose-input-mode="ports"]').click();
  check(await page.locator('#replicate-node .pose-replicate-input-row:visible').count()===5,'一键复刻端口模式显示五行');
  check(await page.locator('#replicate-node .pose-replicate-inputs:visible').count()===0,'一键复刻两种布局互斥显示');
  await page.locator('#replicate-node button[data-pose-input-mode="compact"]').click();
  check(await page.locator('#replicate-node .pose-replicate-target-thumb').count()===1,'一键复刻切换保留上传素材');
  await page.waitForFunction(()=>document.querySelector('#save-status').textContent==='素材与选择已保存');
  await page.reload();await page.waitForSelector('#replicate-node .pose-replicate-target-thumb');
  check(await page.locator('#replicate-node button[data-pose-input-mode="compact"]').getAttribute('aria-pressed')==='true','一键复刻刷新恢复模式和素材');
  await page.screenshot({path:path.join(output,'replicate-compact.png'),fullPage:true});
  await page.locator('#replicate-node button[data-pose-input-mode="ports"]').click();
  await page.screenshot({path:path.join(output,'replicate-ports.png'),fullPage:true});
  await page.locator('[data-node-view="batch"]').click();
  for(const mode of ['grid','ports']){
   await page.locator('button[data-mode="'+mode+'"]').click();
   for(const width of [390,1440]){await page.setViewportSize({width,height:1100});check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'无横向溢出 '+mode+' '+width);}
  }
  await page.locator('button[data-mode="grid"]').click();await page.screenshot({path:path.join(output,'grid.png'),fullPage:true});
  const cross=await fetch(origin+'/api/plan',{method:'POST',headers:{'Origin':'https://example.org','Content-Type':'application/json'},body:'{}'});
  check(cross.status===403,'外站不能触发本机演示提交');
  check(errors.length===0,'页面脚本异常为零');
  fs.writeFileSync(path.join(output,'verification.json'),JSON.stringify({checks,errors,paidGenerations:0,realButton:'intercepted',fixture},null,2));
 }finally{if(browser)await browser.close();service.kill();}
})().catch(e=>{console.error(e);process.exit(1);});
