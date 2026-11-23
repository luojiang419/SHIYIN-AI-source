const {chromium}=require('playwright');
const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');
const base=process.env.CANVAS_MENTION_TEST_URL||'http://127.0.0.1:8965';
const out=path.resolve('.codex-artifacts/media-mention-release');fs.mkdirSync(out,{recursive:true});
(async()=>{
 const browser=await chromium.launch();const page=await browser.newPage({viewport:{width:1560,height:1100}});const errors=[],checks=[];page.on('pageerror',e=>errors.push(e.message));
 try{
 await page.goto(base+'/demo/ecommerce-mentions');
 const response=await page.request.post(base+'/api/canvases',{data:{title:'素材引用正式画布隔离验收',kind:'classic'}});const {canvas}=await response.json();
 await page.goto(base+'/static/canvas.html?id='+canvas.id);await page.waitForFunction(()=>typeof render==='function'&&eval('canvas?.id'));
 for(const type of ['generator','batchGenerator','video','film-storyboard','film-video','linkfox-video']){
   await page.evaluate(type=>{const node=type.startsWith('film-')?CanvasFilmNodes.createNode(type,{x:90,y:50}):type==='linkfox-video'?CanvasLinkfoxVideo.createNode({x:90,y:50}):{id:'test-'+type,type,x:90,y:50,w:480,h:0,prompt:'',apiProvider:'shiying',model:'gemini-3-pro-image-preview'};node.id||='test-'+type;node.prompt='';window.currentReferenceTestNode=node;eval('nodes.splice(0,nodes.length);nodes.push(window.currentReferenceTestNode);viewport={x:0,y:0,scale:0.8};render();fitAllNodesViewport();');},type);
   console.log('CHECK',type);const editor=page.locator('.pre-editor').first();await editor.waitFor({state:'visible',timeout:5000});await editor.click();await page.keyboard.insertText('参考@人物');await page.locator('.pre-picker:visible .pre-option').first().waitFor();await page.keyboard.press('Enter');
   assert.equal(await editor.locator('.pre-token').count(),1);
   // 用原生鼠标拖动到中文正文中间，覆盖外层节点 dragstart 拦截与缩放坐标。
   await page.keyboard.insertText(' 的特征，保持服装清晰。');await page.keyboard.press('Enter');await page.keyboard.insertText('第二行的光线自然，背景简洁。');
   const original=await page.evaluate(()=>currentReferenceTestNode.prompt);
   const refId=await editor.locator('.pre-token').getAttribute('data-ref-id'),marker=`⟦ref:${refId}⟧`;
   const dragToText=async(text,index)=>{
    const point=await editor.evaluate((el,{text,index})=>{const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let n;while(n=walker.nextNode()){const found=n.textContent.indexOf(text);if(found<0)continue;const r=document.createRange();r.setStart(n,found+index);r.setEnd(n,found+index+1);const b=r.getBoundingClientRect();return{x:b.left+0.5,y:b.top+b.height/2};}throw new Error('找不到拖放目标文字');},{text,index});
    const box=await editor.locator('.pre-token').first().boundingBox();await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width+15,box.y+10,{steps:6});await page.mouse.move(point.x,point.y,{steps:18});await page.mouse.up();
   };
   await dragToText('第二行的光线自然',4);
   const without=original.replace(marker,''),expected=without.replace('第二行的光线自然','第二行的'+marker+'光线自然');
   assert.equal(await page.evaluate(()=>currentReferenceTestNode.prompt),expected);assert.equal(await editor.locator('.pre-token').count(),1);
   await page.keyboard.press('Control+z');assert.equal(await page.evaluate(()=>currentReferenceTestNode.prompt),original);
   await page.keyboard.press('Control+Shift+z');assert.equal(await page.evaluate(()=>currentReferenceTestNode.prompt),expected);
   await dragToText('保持服装清晰',2);assert.equal(await page.evaluate(()=>currentReferenceTestNode.prompt),without.replace('保持服装清晰','保持'+marker+'服装清晰'));
   checks.push(type+'原生拖放到两行文本中间、反向移动与撤销重做');
   await editor.locator('.pre-token').hover();await page.locator('.pre-preview:visible').waitFor();
   const compiled=await page.evaluate(()=>CanvasPromptReferences.prepare({prompt:currentReferenceTestNode.prompt,reference_images:[]}));assert.equal(compiled.reference_images.length,1);assert.ok(compiled.prompt.includes('图1'));assert.ok(!compiled.prompt.includes('⟦ref:'));
   await page.screenshot({path:path.join(out,type+'.png'),fullPage:true});checks.push(type+'正式节点编辑与编译');
 }
 const payloads=[];await page.route('**/api/canvas-image-tasks',async route=>{payloads.push(route.request().postDataJSON());await route.fulfill({json:{task_id:'reference-contract'}});});
 await page.evaluate(()=>{window.referenceShortcutCount=0;document.querySelector('textarea[data-linkfox-field="prompt"]').addEventListener('keydown',event=>{if(event.ctrlKey&&event.key==='Enter'){referenceShortcutCount++;event.preventDefault();event.stopImmediatePropagation();}},{capture:true});});await page.locator('.pre-editor').click();await page.keyboard.press('Control+Enter');assert.equal(await page.evaluate(()=>referenceShortcutCount),1);checks.push('原提示词Ctrl+Enter快捷键保留');
 await page.evaluate(async()=>{await createCanvasImageTask({prompt:currentReferenceTestNode.prompt,reference_images:[],provider_id:'shiying',model:'gemini-3-pro-image-preview'});});assert.equal(payloads[0].reference_images.length,1);assert.ok(!payloads[0].prompt.includes('⟦ref:'));checks.push('真实图片任务提交边界');
 const models=await page.evaluate(()=>{
  const node=currentReferenceTestNode;return ['seedance2.5','minimax-h3','kling-v3-omni'].map(model=>CanvasPromptReferences.prepare({prompt:node.prompt,images:[],videos:[],model,provider_id:model}));
 });assert.ok(models[0].prompt.includes('图片1'));assert.ok(models[1].prompt.includes('<Picture 1>'));assert.ok(models[2].prompt.includes('<<<image_1>>>'));checks.push('视频三种模型引用标签');
 // 影视图片附件与提示词由同一份映射生成。
 const film=await page.evaluate(()=>{const node=CanvasFilmNodes.createNode('film-storyboard',{x:90,y:50});node.prompt=currentReferenceTestNode.prompt;node.promptMentions=currentReferenceTestNode.promptMentions;eval('nodes.push(node)');return CanvasFilmNodes.buildPrompt(node,[]);});assert.equal(film.refs.length,1);assert.ok(film.prompt.includes('图1'));checks.push('影视素材映射与附件同步');
 await page.evaluate(base=>{window.currentReferenceTestNode={id:'video-reference-test',type:'video',x:90,y:50,w:480,h:0,prompt:'动作参考 ⟦ref:clip_ref⟧',promptMentions:[{id:'clip_ref',url:base+'/static/prototypes/media-mention/motion.mp4',name:'视频参考',kind:'video'}],apiProvider:'minimax-h3',model:'h3'};eval('nodes.splice(0,nodes.length);nodes.push(currentReferenceTestNode);render();fitAllNodesViewport();');},base);
 await page.locator('.pre-token video').waitFor();await page.locator('.pre-token').hover();await page.locator('.pre-preview:visible video').waitFor();await page.waitForFunction(()=>document.querySelector('.pre-preview:not([hidden]) video')?.readyState>=2);checks.push('视频缩略图与真实浮层播放');
 const mixed=await page.evaluate(()=>CanvasPromptReferences.prepare({prompt:currentReferenceTestNode.prompt,model:'h3',provider_id:'minimax-h3',images:[{url:'/first-image'}],videos:['/first-video']}));assert.ok(mixed.prompt.includes('<Video 2>'));assert.equal(mixed.videos.length,2);assert.equal(mixed.images.length,1);checks.push('视频按独立附件分类编号');
 await page.screenshot({path:path.join(out,'video-reference-hover.png'),fullPage:true});
 for(const scale of [0.6,1.25]){
  const initial='动作参考 ⟦ref:clip_ref⟧，镜头从左向右平稳移动。\n第二行保留人物动作。⟦ref:clip_ref⟧';
  await page.evaluate(({initial,scale})=>{window.currentReferenceTestNode={...currentReferenceTestNode,id:'scaled-video-'+scale,prompt:initial};eval('nodes.splice(0,nodes.length,currentReferenceTestNode);render();viewport.scale=scale;applyViewport();');const box=document.querySelector('.pre-editor').getBoundingClientRect(),boardRect=document.querySelector('#board').getBoundingClientRect();eval('viewport.x+=boardRect.left+boardRect.width/2-(box.left+box.width/2);viewport.y+=boardRect.top+boardRect.height/2-(box.top+box.height/2);applyViewport();');},{initial,scale});
  const editor=page.locator('.pre-editor').first(),token=editor.locator('.pre-token').nth(1),box=await token.boundingBox();
  const target=await editor.evaluate(el=>{const n=[...el.childNodes].find(n=>n.nodeType===3&&n.textContent.includes('镜头从左'));const i=n.textContent.indexOf('从左');const r=document.createRange();r.setStart(n,i);r.setEnd(n,i+1);const b=r.getBoundingClientRect();return{x:b.left+0.5,y:b.top+b.height/2};});
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width+20,box.y+10,{steps:6});await page.mouse.move(target.x,target.y,{steps:18});await page.mouse.up();
  const expected=initial.slice(0,-'⟦ref:clip_ref⟧'.length).replace('镜头从左','镜头⟦ref:clip_ref⟧从左');assert.equal(await page.evaluate(()=>currentReferenceTestNode.prompt),expected);assert.equal(await editor.locator('.pre-token video').count(),2);
  await page.keyboard.press('Control+z');assert.equal(await page.evaluate(()=>currentReferenceTestNode.prompt),initial);await page.keyboard.press('Control+Shift+z');assert.equal(await page.evaluate(()=>currentReferenceTestNode.prompt),expected);
  const compiled=await page.evaluate(()=>CanvasPromptReferences.prepare({prompt:currentReferenceTestNode.prompt,model:'h3',images:[],videos:[]}));assert.equal(compiled.videos.length,1);assert.equal(compiled.prompt.match(/<Video 1>/g).length,2);checks.push(scale+'倍缩放下移动重复视频引用、撤销重做及附件去重');
 }
 const smartResponse=await page.request.post(base+'/api/canvases',{data:{title:'历史入口兼容验收',kind:'smart'}});const smart=(await smartResponse.json()).canvas;
 await page.goto(base+'/static/smart-canvas.html?id='+smart.id);await page.waitForURL('**/static/canvas.html?id='+smart.id);await page.waitForFunction(()=>typeof CanvasPromptReferences==='object');checks.push('退役智能画布入口保持跳转统一画布');
 assert.deepEqual(errors,[]);fs.writeFileSync(path.join(out,'canvas-ui-result.json'),JSON.stringify({checks,pageErrors:errors},null,2));console.log('PASS',checks.length,'canvas checks');
 }catch(error){console.log('PAGE ERRORS',errors);await page.screenshot({path:path.join(out,'failure.png'),fullPage:true});console.log(await page.locator('textarea').evaluateAll(items=>items.map(el=>({class:el.className,film:el.dataset.filmField,hidden:el.hidden}))));throw error;}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
