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
 const smartResponse=await page.request.post(base+'/api/canvases',{data:{title:'历史入口兼容验收',kind:'smart'}});const smart=(await smartResponse.json()).canvas;
 await page.goto(base+'/static/smart-canvas.html?id='+smart.id);await page.waitForURL('**/static/canvas.html?id='+smart.id);await page.waitForFunction(()=>typeof CanvasPromptReferences==='object');checks.push('退役智能画布入口保持跳转统一画布');
 assert.deepEqual(errors,[]);fs.writeFileSync(path.join(out,'canvas-ui-result.json'),JSON.stringify({checks,pageErrors:errors},null,2));console.log('PASS',checks.length,'canvas checks');
 }catch(error){console.log('PAGE ERRORS',errors);await page.screenshot({path:path.join(out,'failure.png'),fullPage:true});console.log(await page.locator('textarea').evaluateAll(items=>items.map(el=>({class:el.className,film:el.dataset.filmField,hidden:el.hidden}))));throw error;}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
