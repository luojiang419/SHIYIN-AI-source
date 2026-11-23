// 正式设置页 + Atlas：配置录入、广播同步、五项派发、清空/重载与防误触。
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {chromium}=require('playwright');
(async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const context=await browser.newContext({viewport:{width:1560,height:1050},reducedMotion:'reduce'}),errors=[];
  let settings={shortcut_bindings:{}},writes=0;
  context.on('page',page=>page.on('pageerror',e=>errors.push(e.message)));
  await context.route('**/api/**',async route=>{
   const url=new URL(route.request().url());
   if(url.pathname.startsWith('/api/atlas/'))return route.continue();
   if(url.pathname==='/api/app-settings'){
    if(route.request().method()==='PUT'){settings={...settings,...route.request().postDataJSON()};writes++;}
    return route.fulfill({json:settings});
   }
   if(url.pathname==='/api/account/me')return route.fulfill({json:{account:{id:'shortcut-check',is_admin:true,role:'admin'}}});
   return route.fulfill({json:{}});
  });
  const base=process.env.ATLAS_TEST_BASE||'http://127.0.0.1:8957';
  const atlas=await context.newPage();await atlas.goto(base+'/');
  await atlas.waitForFunction(()=>window.atlasLocalHost&&!document.getElementById('templateInput').disabled);
  await atlas.locator('#templateInput').setInputFiles('atlas-reconstruct-vision/atlas-architecture-package/reference.jpg');
  await atlas.waitForFunction(()=>window.atlasLocalHost?.getDocument()&&document.getElementById('scanBtn').disabled===false);
  const config=await context.newPage();await config.goto(base+'/static/app-settings.html');
  await config.locator('[data-settings-category="keys"]').click();
  await config.locator('#shortcutCategory').selectOption('重构视界');
  assert.equal(await config.locator('[data-shortcut-record]').count(),5);
  const ids=['atlas.manualSelect','atlas.toggleMask','atlas.toggleLabels','atlas.toggleOutput','atlas.recognize'];
  for(let index=0;index<ids.length;index++){
   await config.locator(`[data-shortcut-record="${ids[index]}"]`).click();await config.keyboard.press(`Alt+${index+1}`);
   await config.waitForFunction(({id,binding})=>JSON.parse(localStorage.getItem(ShortcutActions.storageKey)||'{}')[id]===binding,{id:ids[index],binding:`Alt+${index+1}`});
   assert.equal(settings.shortcut_bindings[ids[index]],`Alt+${index+1}`);
  }
  // 同一上下文的冲突应被拒绝，不覆盖已保存配置。
  await config.locator('[data-shortcut-record="atlas.toggleLabels"]').click();await config.keyboard.press('Alt+2');
  await config.locator('#shortcutConflict').waitFor({state:'visible'});assert.equal(settings.shortcut_bindings['atlas.toggleLabels'],'Alt+3');
  await config.locator('[data-shortcut-record="atlas.toggleLabels"]').click();
  await fs.mkdir('.codex-tmp/atlas-shortcuts',{recursive:true});
  await config.locator('.app-settings-shortcuts-card').screenshot({path:'.codex-tmp/atlas-shortcuts/settings.png'});
  await atlas.waitForFunction(()=>document.getElementById('scanBtn').title.includes('Alt+5'));
  await atlas.bringToFront();await atlas.locator('body').click({position:{x:4,y:4}});
  assert.equal(await atlas.locator('#cutBtn kbd').textContent(),'Alt+1');
  await atlas.keyboard.press('m');assert.equal(await atlas.evaluate(()=>state.cutMode),false);
  await atlas.keyboard.press('Alt+1');assert.equal(await atlas.evaluate(()=>state.cutMode),true);
  await atlas.keyboard.press('Alt+1');assert.equal(await atlas.evaluate(()=>state.cutMode),false);
  await atlas.keyboard.press('Alt+2');assert.equal(await atlas.locator('#maskMenu').evaluate(el=>el.classList.contains('open')),true);
  await atlas.keyboard.press('Alt+2');assert.equal(await atlas.locator('#maskMenu').evaluate(el=>el.classList.contains('open')),false);
  const labels=await atlas.evaluate(()=>state.showLabels);await atlas.keyboard.press('Alt+3');assert.equal(await atlas.evaluate(()=>state.showLabels),!labels);
  const output=await atlas.evaluate(()=>state.clean);await atlas.keyboard.press('Alt+4');assert.equal(await atlas.evaluate(()=>state.clean),!output);
  // 拦截按钮事件，核验快捷键进入真实 AI 识别入口，避免发出模型请求。
  await atlas.evaluate(()=>{window.shortcutScanClicks=0;document.getElementById('scanBtn').addEventListener('click',e=>{window.shortcutScanClicks++;e.stopImmediatePropagation();},true);});
  await atlas.keyboard.press('Alt+5');assert.equal(await atlas.evaluate(()=>shortcutScanClicks),1);
  await atlas.evaluate(()=>{const input=document.createElement('textarea');input.id='shortcutTypingCheck';document.body.append(input);input.focus();});
  await atlas.keyboard.press('Alt+3');assert.equal(await atlas.evaluate(()=>state.showLabels),!labels);
  await atlas.evaluate(()=>document.getElementById('shortcutTypingCheck').remove());
  await atlas.locator('body').click({position:{x:4,y:4}});
  await atlas.evaluate(()=>document.getElementById('generationSettingsDialog').showModal());
  await atlas.keyboard.press('Alt+3');assert.equal(await atlas.evaluate(()=>state.showLabels),!labels);
  await atlas.evaluate(()=>document.getElementById('generationSettingsDialog').close());
  await atlas.evaluate(()=>{const scan=document.getElementById('scanBtn');scan.disabled=true;});
  await atlas.keyboard.press('Alt+5');assert.equal(await atlas.evaluate(()=>shortcutScanClicks),1);
  await atlas.evaluate(()=>{document.getElementById('scanBtn').disabled=false;window.dispatchEvent(new KeyboardEvent('keydown',{code:'Digit5',key:'5',altKey:true,repeat:true}));window.dispatchEvent(new KeyboardEvent('keydown',{code:'Digit5',key:'5',altKey:true,isComposing:true}));});
  assert.equal(await atlas.evaluate(()=>shortcutScanClicks),1);
  // 清空应立即失效，刷新仍保留其他配置。
  await config.locator('[data-shortcut-clear="atlas.toggleLabels"]').click();
  await atlas.waitForFunction(()=>!document.getElementById('labelBtn').hasAttribute('aria-keyshortcuts'));
  await atlas.keyboard.press('Alt+3');assert.equal(await atlas.evaluate(()=>state.showLabels),!labels);
  await atlas.reload();await atlas.waitForFunction(()=>document.getElementById('cutBtn').title.includes('Alt+1'));
  assert.equal(await atlas.locator('#labelBtn').getAttribute('aria-keyshortcuts'),null);
  // 恢复默认（未分配）与新增的其他分类互不干扰。
  await config.locator('[data-shortcut-reset="atlas.toggleMask"]').click();
  await atlas.waitForFunction(()=>!document.getElementById('maskBtn').hasAttribute('aria-keyshortcuts'));
  assert.equal(settings.shortcut_bindings['atlas.toggleMask'],undefined);
  // 桌面壳拥有键盘焦点时仍可操作活动 Atlas，隐藏页面和壳输入框不能触发。
  await context.route(base+'/shortcut-shell',route=>route.fulfill({contentType:'text/html',body:'<button id="shellFocus">壳焦点</button><input id="shellInput"><iframe id="frame-atlas" data-route-active="1" src="/" style="width:1200px;height:850px"></iframe>'}));
  const shell=await context.newPage();await shell.goto(base+'/shortcut-shell');
  const frame=shell.frames().find(frame=>frame!==shell.mainFrame());
  await frame.waitForFunction(()=>document.getElementById('cutBtn')?.title.includes('Alt+1'));
  await shell.locator('#shellFocus').click();
  const before=await frame.evaluate(()=>state.cutMode);
  await shell.keyboard.press('Alt+1');assert.equal(await frame.evaluate(()=>state.cutMode),!before);
  await shell.locator('#frame-atlas').evaluate(el=>el.dataset.routeActive='0');
  await shell.keyboard.press('Alt+1');assert.equal(await frame.evaluate(()=>state.cutMode),!before);
  await shell.locator('#frame-atlas').evaluate(el=>{el.dataset.routeActive='1';el.style.display='none';});
  await shell.keyboard.press('Alt+1');assert.equal(await frame.evaluate(()=>state.cutMode),!before);
  await shell.locator('#frame-atlas').evaluate(el=>el.style.display='');
  await shell.locator('#shellInput').focus();await shell.keyboard.press('Alt+1');
  assert.equal(await frame.evaluate(()=>state.cutMode),!before);
  // 清空矩形快捷键后 M 不旁路触发；恢复默认后壳焦点也沿用 M。
  await config.locator('[data-shortcut-clear="atlas.manualSelect"]').click();
  await frame.waitForFunction(()=>!document.getElementById('cutBtn').hasAttribute('aria-keyshortcuts'));
  await shell.locator('#shellFocus').click();await shell.keyboard.press('m');
  assert.equal(await frame.evaluate(()=>state.cutMode),!before);
  assert.equal(await frame.locator('#cutBtn kbd').isVisible(),false);
  await config.locator('[data-shortcut-reset="atlas.manualSelect"]').click();
  await frame.waitForFunction(()=>document.getElementById('cutBtn').getAttribute('aria-keyshortcuts')==='M');
  await shell.locator('#shellFocus').click();await shell.keyboard.press('m');
  assert.equal(await frame.evaluate(()=>state.cutMode),before);
  assert.deepEqual(errors,[]);console.log(JSON.stringify({passed:true,writes,actions:ids,errors}));
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
