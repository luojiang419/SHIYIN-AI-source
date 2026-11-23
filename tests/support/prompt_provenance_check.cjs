// 真冻结后端、SQLite、导出/重导入与真实浏览器；所有生成只调用本机模拟供应商。
const {chromium}=require('playwright');
const {spawn,spawnSync}=require('node:child_process');
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'),output=path.join(root,'.codex-tmp/prompt-provenance');
(async()=>{
 fs.mkdirSync(output,{recursive:true});
 const installed=process.argv.includes('--installed'),port=3074,base='http://127.0.0.1:'+port;
 const web=installed?'D:/Program Files/SHIYIN AI/app/web':path.join(root,'static');
 const exe=installed?'D:/Program Files/SHIYIN AI/app/backend/canvas-backend/canvas-backend.exe':path.join(output,'canvas-backend-v8.exe');
 const data=path.join(output,(installed?'installed-':'source-')+Date.now());fs.mkdirSync(data,{recursive:true});
 let fail=false,upstreamCalls=0;
 const image=fs.readFileSync(path.join(root,'static/images/logo.png'));
 const upstream=http.createServer((req,res)=>{
  const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{
   upstreamCalls++;res.setHeader('content-type','application/json');
   if(fail){res.statusCode=500;return res.end(JSON.stringify({error:{message:'local fixture failure'}}));}
   res.end(JSON.stringify({created:Math.floor(Date.now()/1000),data:[{b64_json:image.toString('base64')}]}));
  });
 });
 await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
 const stdout=fs.openSync(path.join(output,'backend.stdout.log'),'a'),stderr=fs.openSync(path.join(output,'backend.stderr.log'),'a');
 let backend,browser;
 async function start(){
  backend=spawn(exe,['--host','127.0.0.1','--port',String(port),'--data-dir',data,'--app-root','D:/Program Files/SHIYIN AI/app','--portable-root','D:/Program Files/SHIYIN AI','--runtime-mode','smoke'],{cwd:'D:/Program Files/SHIYIN AI',windowsHide:true,stdio:['ignore',stdout,stderr]});
  for(let i=0;i<200;i++){if(backend.exitCode!==null)throw new Error('backend exited '+backend.exitCode);try{if((await fetch(base+'/api/health')).ok)return;}catch{}await new Promise(r=>setTimeout(r,100));}
  throw new Error('backend health timeout');
 }
 function stop(){if(backend)spawnSync('taskkill',['/PID',String(backend.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});backend=null;}
 try{
  await start();browser=await chromium.launch({headless:true});const ctx=await browser.newContext({viewport:{width:1500,height:1000},permissions:['clipboard-read','clipboard-write']});
  let response=await ctx.request.post(base+'/api/account/register',{data:{account:'ProvenanceSmoke',password:'REDACTED_SECRET'}});assert.ok(response.ok(),await response.text());
  const exports=path.join(data,'test-exports'),batch=path.join(data,'test-batch');fs.mkdirSync(exports);fs.mkdirSync(batch);
  response=await ctx.request.put(base+'/api/app-settings',{data:{generated_output_dir:exports,batch_outfit_output_dir:batch,image_node_prompt_optimization:false}});assert.ok(response.ok(),await response.text());
  const provider={id:'local-provenance',name:'本机模拟图像',protocol:'openai',base_url:`http://127.0.0.1:${upstream.address().port}/v1`,enabled:true,api_key:'fixture-never-embed-key',image_models:['gpt-image-1'],chat_models:[],video_models:[]};
  response=await ctx.request.put(base+'/api/providers/cards/local-provenance',{data:provider});assert.ok(response.ok(),await response.text());
  const original='复古豹纹长裤，侧面口袋与车线保持一致。';
  const request={prompt:original,provider_id:provider.id,model:'gpt-image-1',size:'1024x1024',quality:'high',n:1,reference_images:[],auto_optimize_prompt:false};
  response=await ctx.request.post(base+'/api/online-image',{data:request,timeout:60000});assert.ok(response.ok(),await response.text());
  const result=await response.json();assert.ok(result.prompt_record_id);assert.equal(result.generation_metadata_embedded,true);assert.ok(result.images.length);
  const records=async context=>(await (await context.request.get(base+'/api/canvas-preview/prompt-records')).json()).items;
  let rows=await records(ctx);assert.equal(rows.filter(r=>r.original_prompt===original).length,1);assert.equal(rows[0].status,'succeeded');assert.ok(!JSON.stringify(rows).includes(provider.api_key));
  const info=await (await ctx.request.get(base+'/api/canvas-preview/metadata',{params:{url:result.images[0]}})).json();assert.equal(info.source,'图片内嵌元信息');assert.equal(info.generation.run.prompt,original);assert.equal(info.generation.run.image_request.model,'gpt-image-1');
  const downloaded=await ctx.request.get(base+result.images[0]),bytes=await downloaded.body();
  const renamed=path.join(data,'renamed-export.png');fs.writeFileSync(renamed,bytes);
  const exported=fs.readdirSync(exports,{recursive:true}).filter(n=>n.endsWith('.png'));assert.ok(exported.length,'自动导出没有生成图片');
  assert.deepEqual(fs.readFileSync(path.join(exports,exported[0])),bytes,'自动导出必须在元信息写入之后复制');
  // 不依赖原文件名、原画布或当前节点快照。
  response=await ctx.request.post(base+'/api/ai/upload',{multipart:{files:{name:'用户重新导入.png',mimeType:'image/png',buffer:bytes}}});assert.ok(response.ok(),await response.text());const imported=(await response.json()).files[0].url;
  assert.notEqual(imported,result.images[0]);const recovered=await (await ctx.request.get(base+'/api/canvas-preview/metadata',{params:{url:imported}})).json();assert.equal(recovered.source,'图片内嵌元信息');assert.equal(recovered.generation.run.prompt,original);
  const asyncPrompt='异步生成的完整提示词，浅色衬衫。';response=await ctx.request.post(base+'/api/canvas-image-tasks',{data:{...request,prompt:asyncPrompt,prompt_context:{batch_outfit:{group_id:'trace-group',style_name:'trace-style'}}}});assert.ok(response.ok(),await response.text());const task=await response.json();
  let completed;
  for(let i=0;i<100;i++){completed=await (await ctx.request.get(base+'/api/canvas-image-tasks/'+task.task_id)).json();if(['succeeded','failed'].includes(completed.status))break;await new Promise(r=>setTimeout(r,150));}
  assert.equal(completed.status,'succeeded',JSON.stringify(completed));rows=await records(ctx);assert.equal(rows.filter(r=>r.original_prompt===asyncPrompt).length,1);assert.equal(rows.find(r=>r.original_prompt===asyncPrompt).task_id,task.task_id);
  assert.ok(completed.result.batch_outfit_archive?.length,'批量归档不存在');
  const batchFile=completed.result.batch_outfit_archive[0].path;assert.ok(path.resolve(batchFile).startsWith(path.resolve(batch)+path.sep));
  assert.deepEqual(fs.readFileSync(batchFile),await (await ctx.request.get(base+completed.result.images[0])).body(),'批量归档必须携带元信息');
  fail=true;response=await ctx.request.post(base+'/api/online-image',{data:{...request,prompt:'供应商失败也要保留提示词'},timeout:60000});assert.ok(!response.ok());fail=false;
  response=await ctx.request.post(base+'/api/canvas-video-tasks',{data:{prompt:'视频校验失败也要记录',duration:'invalid'}});assert.equal(response.status(),422);
  rows=await records(ctx);assert.equal(rows.find(r=>r.original_prompt==='供应商失败也要保留提示词').status,'failed');assert.equal(rows.find(r=>r.original_prompt==='视频校验失败也要记录').status,'failed');
  const bob=await browser.newContext();response=await bob.request.post(base+'/api/account/register',{data:{account:'OtherSmoke',password:'REDACTED_SECRET'}});assert.ok(response.ok(),await response.text());
  assert.equal((await records(bob)).length,0);
  // 新账号没有原 SQLite 记录，只靠导入文件也能恢复生成信息。
  response=await bob.request.post(base+'/api/ai/upload',{multipart:{files:{name:'共享图片.png',mimeType:'image/png',buffer:bytes}}});assert.ok(response.ok(),await response.text());const otherUrl=(await response.json()).files[0].url;
  assert.equal((await (await bob.request.get(base+'/api/canvas-preview/metadata',{params:{url:otherUrl}})).json()).generation.run.prompt,original);assert.equal((await records(bob)).length,0);
  await bob.close();
  response=await ctx.request.post(base+'/api/canvases',{data:{title:'图片提示词追溯隔离验证',kind:'classic'}});const id=(await response.json()).canvas.id;
  if(!installed)await ctx.route('**/static/**',route=>{const file=path.resolve(web,decodeURIComponent(new URL(route.request().url()).pathname).slice(8));return route.fulfill(file.startsWith(path.resolve(web)+path.sep)&&fs.existsSync(file)?{path:file}:{status:404,body:''});});
  const page=await ctx.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base+'/static/canvas.html?id='+id);await page.waitForFunction(()=>window.CanvasEngine?.active&&typeof canvas!=='undefined'&&canvas&&!window.canvasEntryOverlay);
  await page.evaluate(url=>{nodes=[{id:'reimported',type:'image',x:0,y:0,url,name:'重新导入的图片.png'}];connections=[];selected.clear();viewport={x:100,y:100,scale:.8};render();applyViewport();},imported);
  await page.locator('[data-id="reimported"] .image-preview-wrap img').dblclick();await page.locator('#outputLightbox.open').waitFor();
  await page.waitForFunction(prompt=>document.getElementById('outputPromptText').textContent===prompt,original);
  assert.equal(await page.locator('#outputCopyPromptBtn').isDisabled(),false);await page.locator('#outputCopyPromptBtn').click();assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),original);
  await page.locator('#outputPromptHistoryBtn').click();await page.locator('.fullscreen-prompt-record').first().waitFor();
  assert.match(await page.locator('#outputPromptHistory').innerText(),/供应商失败也要保留提示词/);
  await page.locator('.fullscreen-history-search').fill('异步生成');await page.waitForFunction(()=>document.querySelectorAll('.fullscreen-prompt-record').length===1);
  await page.screenshot({path:path.join(output,(installed?'installed-':'')+'prompt-history.png')});
  await page.keyboard.press('Escape');assert.equal(await page.locator('#outputPromptHistory').isVisible(),false);assert.equal(await page.locator('#outputLightbox').isVisible(),true);
  await page.screenshot({path:path.join(output,(installed?'installed-':'')+'recovered-preview.png')});
  assert.equal(await page.evaluate(url=>nodes.find(n=>n.id==='reimported').generation_asset_url===url,imported),true);
  let release,received;const gate=new Promise(resolve=>release=resolve),got=new Promise(resolve=>received=resolve);
  await page.route(url=>url.pathname==='/api/canvas-preview/metadata'&&url.searchParams.get('url')===imported,async route=>{received();await gate;await route.continue();},{times:1});
  await page.evaluate(url=>openOutputLightbox(url,{id:'race-a',type:'image',url}),imported);await got;
  await page.evaluate(url=>openOutputLightbox(url,{id:'race-b',type:'image',url}),completed.result.images[0]);
  await page.waitForFunction(text=>document.getElementById('outputPromptText').textContent===text,asyncPrompt);
  const lateResponse=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/canvas-preview/metadata'&&new URL(r.url()).searchParams.get('url')===imported);release();await (await lateResponse).finished();
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));assert.equal(await page.locator('#outputPromptText').textContent(),asyncPrompt);
  await page.reload();await page.waitForFunction(()=>typeof canvas!=='undefined'&&canvas);
  // 后端重启后 SQLite 记录仍在，文件内的信息也不依赖运行时内存。
  await page.close();const count=(await records(ctx)).length;stop();await start();assert.equal((await records(ctx)).length,count);
  if(installed)for(const name of ['js/canvas.js','js/fullscreen-preview.js','css/fullscreen-preview.css']){const response=await ctx.request.get(base+'/static/'+name);assert.ok(response.ok());assert.deepEqual(await response.body(),fs.readFileSync(path.join(web,name)));}
  assert.deepEqual(errors,[]);
  const report={installed,sqlitePersistent:true,accountIsolation:true,allSubmissionsIncludingFailures:true,asyncRequestOneRecord:true,metadataEmbedded:true,autoExportAndBatchArchive:true,reimportWithoutCanvas:true,recoverWithoutOriginalDatabase:true,historySearch:true,lateMetadataDoesNotReplaceNextImage:true,upstreamOnlyLocal:true,upstreamCalls,errors};
  fs.writeFileSync(path.join(output,installed?'installed.json':'source.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
 }finally{await browser?.close();stop();await new Promise(resolve=>upstream.close(resolve));fs.closeSync(stdout);fs.closeSync(stderr);}
})().catch(error=>{console.error(error);process.exitCode=1;});
