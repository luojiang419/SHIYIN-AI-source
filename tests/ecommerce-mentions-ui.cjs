const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');
const out=path.resolve('.codex-artifacts/ecommerce-mentions');fs.mkdirSync(out,{recursive:true});
(async()=>{
 const browser=await chromium.launch();const page=await browser.newPage({viewport:{width:1500,height:1000}});const errors=[],modelRequests=[],checks=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.method()==='POST'&&/\/api\/(ecommerce\/tasks|canvas\/pose-replicate-tasks|.*estimate)/.test(r.url()))modelRequests.push(r.url());});
 const editor=()=>page.locator('.pre-editor:visible').first();
 const mention=async name=>{await page.keyboard.insertText('@'+name);await page.locator('.pre-picker:visible .pre-option').first().waitFor();await page.keyboard.press('Enter');};
 try{
 await page.goto('http://127.0.0.1:8965/demo/ecommerce-mentions');await page.waitForFunction(()=>window.EcommerceStudio?.state.initializing===false);await editor().waitFor();
 // 同步主题/语言会重绘业务控件，必须保持同一编辑器及任意位置的候选框。
 await page.evaluate(()=>RuntimeSync.setPreference('language','zh'));
 for(const mode of ['universal','try_on','pose_transfer','batch_outfit']){
  await page.locator(`[data-operation="${mode}"]`).click();await editor().fill('穿着黑色背心的女人穿着图二的服装，带着图3的头饰。\n在一扇古典屏风前，优雅的全身肖像照。');
  await page.keyboard.press('Control+Home');for(let i=0;i<8;i++)await page.keyboard.press('ArrowRight');await page.keyboard.press('Shift+Digit2');
  await page.locator('.pre-picker:visible .pre-option').first().waitFor();
  const before=await editor().evaluate(el=>{window.referenceIdentity=el;return{html:el.innerHTML,offset:getSelection().anchorOffset};});
  await page.evaluate(()=>RuntimeSync.setPreference('theme',RuntimeSync.state.values.theme||'dark'));
  assert.deepEqual(await editor().evaluate(el=>({html:el.innerHTML,offset:getSelection().anchorOffset})),before);
  assert.equal(await editor().evaluate(el=>el===window.referenceIdentity&&document.activeElement===el),true);
  await page.locator('.pre-picker:visible .pre-option').first().waitFor();
  if(mode==='universal')await page.screenshot({path:path.join(out,'bugfix-picker-after-sync.png'),fullPage:true});
  await page.keyboard.insertText('服装');await page.locator('.pre-picker:visible .pre-option').first().click();
  assert.match(await editor().innerHTML(),/^穿着黑色背心的女<span/);
  await page.keyboard.insertText('继续');assert.match(await editor().innerHTML(),/继续人穿着图二/);
  await page.keyboard.press('Control+z');assert.ok(!(await editor().innerText()).includes('继续'));checks.push(mode+'：同步重绘保留中间光标、候选、鼠标选择与撤销');
 }
 for(const mode of ['universal','try_on','pose_transfer','batch_outfit']){
  await page.locator(`[data-operation="${mode}"]`).click();await editor().click();await page.keyboard.press('Control+a');await page.keyboard.insertText(mode+' 使用');await mention('服装');await page.keyboard.insertText(' 的细节；参考');await mention('街景');
  assert.equal(await editor().locator('.pre-token').count(),2);
  await editor().locator('.pre-token').first().hover();await page.locator('.pre-preview:visible img').waitFor();await page.waitForFunction(()=>document.querySelector('.pre-preview:not([hidden]) img')?.naturalWidth>0);
  await page.mouse.move(5,5);await page.locator('#mentionsDemoCompile').click();await page.locator('#mentionsDemoResult[open]').waitFor();
  const result=JSON.parse(await page.locator('#mentionsDemoResult pre').innerText());assert.ok(result.prompt.includes('Image'));assert.ok(!result.prompt.includes('⟦ref:'));assert.ok(result.references.some(r=>r.name==='街景色光'));assert.ok(result.references.some(r=>r.name==='服装参考'));
  await page.locator('#mentionsDemoResult button').click();await page.screenshot({path:path.join(out,mode+'.png'),fullPage:true});checks.push(mode+'：真实页面插入、悬浮、实际编译');
 }
 await page.locator('[data-operation="universal"]').click();assert.equal(await editor().locator('.pre-token').count(),2);await editor().click();await page.keyboard.press('Control+End');await mention('服装');
 await page.locator('#mentionsDemoCompile').click();const duplicate=JSON.parse(await page.locator('#mentionsDemoResult pre').innerText());assert.equal(duplicate.references.filter(r=>r.name==='服装参考').length,1);await page.locator('#mentionsDemoResult button').click();checks.push('重复引用去重');
 // 使用真实鼠标把第二个素材移动到描述开头。
 const token=editor().locator('.pre-token').nth(1),box=await token.boundingBox();const drop=await editor().evaluate(el=>{const r=document.createRange();r.setStart(el.firstChild,0);r.setEnd(el.firstChild,1);const b=r.getBoundingClientRect();return{x:b.x+1,y:b.y+b.height/2};});
 await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+60,box.y+40,{steps:6});await page.mouse.move(drop.x,drop.y,{steps:15});await page.mouse.up();
 assert.equal(await editor().evaluate(el=>el.firstElementChild?.dataset.refId),await editor().locator('.pre-token').first().getAttribute('data-ref-id'));
 assert.equal(await editor().evaluate(el=>el.firstChild.nodeType),1);assert.equal(await editor().locator('.pre-token').count(),3);
 await page.keyboard.press('Control+z');assert.equal(await editor().evaluate(el=>el.firstChild.nodeType),3);await page.keyboard.press('Control+Shift+z');assert.equal(await editor().evaluate(el=>el.firstChild.nodeType),1);checks.push('真实拖动、撤销重做');
 await page.reload();await page.waitForFunction(()=>EcommerceStudio.state.initializing===false);await editor().waitFor();assert.equal(await editor().locator('.pre-token').count(),3);checks.push('刷新恢复结构化引用');
 await page.locator('[data-operation="batch_outfit"]').click();await editor().click();await page.keyboard.press('Control+End');await page.keyboard.insertText(' 重绘时保留光标');
 const before=await editor().innerHTML();await page.evaluate(()=>EcommerceBatchOutfit.render());assert.equal(await editor().innerHTML(),before);assert.equal(await editor().evaluate(el=>document.activeElement===el),true);await page.keyboard.insertText('继续输入');assert.match(await editor().innerText(),/继续输入$/);checks.push('批量页刷新任务状态不打断编辑');
 await page.reload();await page.waitForFunction(()=>EcommerceStudio.state.initializing===false);await editor().waitFor();assert.match(await editor().innerText(),/继续输入$/);checks.push('批量草稿刷新恢复');
 await page.locator('#addBatchOutfit').click();await page.locator('#batchOutfitStyleName').fill('独立第二组-'+Date.now());await page.locator('#batchOutfitForm button[type="submit"]').click();
 const second=page.locator('[data-batch-group].is-selected .pre-editor');await second.click();await page.keyboard.insertText('第二组');await mention('街景');assert.equal(await second.locator('.pre-token').count(),1);
 const groups=await page.evaluate(()=>EcommerceBatchOutfit.snapshot().groups);assert.ok(groups[0].instruction.includes('继续输入'));assert.equal(groups.at(-1).instruction_mentions.length,1);checks.push('不同换款组独立草稿');
 // 所有输入通过正式上传接口和素材库读取；安全粘贴与IME使用浏览器事件验证。
 await editor().click();await page.keyboard.press('Control+End');await page.keyboard.press('Enter');await mention('人物');assert.ok(await editor().evaluate(el=>el.textContent.includes('\n')));checks.push('末尾换行后插入');
 await editor().evaluate(el=>{const data=new DataTransfer();data.setData('text/plain','<script>不会执行</script>');el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));});assert.equal(await editor().locator('script').count(),0);checks.push('剪贴板HTML保持纯文字');
 await editor().evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true})));await page.keyboard.insertText('@人物');assert.equal(await page.locator('.pre-picker:visible').count(),0);await editor().evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'人物'})));await page.locator('.pre-picker:visible .pre-option').first().waitFor();await page.keyboard.press('Enter');checks.push('中文组合输入完成后再选素材');
 for(const width of [1050,390,320]){
  await page.setViewportSize({width,height:950});await editor().scrollIntoViewIfNeeded();await editor().click();await page.keyboard.press('Control+End');await page.keyboard.insertText('@');await page.locator('.pre-picker:visible .pre-option').first().waitFor();
  const popup=await page.locator('.pre-picker:visible').boundingBox();assert.ok(popup.x>=0&&popup.x+popup.width<=width&&popup.y>=0&&popup.y+popup.height<=950);
  await page.keyboard.press('Escape');await page.screenshot({path:path.join(out,`viewport-${width}.png`),fullPage:true});checks.push(width+'px候选可达');
 }
 assert.deepEqual(errors,[]);assert.deepEqual(modelRequests,[]);fs.writeFileSync(path.join(out,'ui-result.json'),JSON.stringify({checks,pageErrors:errors,modelRequests},null,2));console.log('PASS',checks.length,'checks');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
