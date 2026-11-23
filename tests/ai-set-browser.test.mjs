import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {chromium} from 'playwright';
const root=resolve(import.meta.dirname,'..'),output=resolve(root,'本地资料/产出/验证输出/ai-set');
test('真实WebGL片场：搭景、角色走位、场次恢复、AI草稿、输出和重开隔离',{timeout:180000},async t=>{
  const uploads=[];let aiRound=0,delayAI=false;
  const server=createServer(async(req,res)=>{try{
    const path=new URL(req.url,'http://localhost').pathname;
    if(path==='/host'){res.setHeader('Content-Type','text/html;charset=utf-8');res.end(`<!doctype html><html><head><link rel="stylesheet" href="/static/css/director-3d.css"><script src="/static/js/ai-set-node.js"></script></head><body><script>
      window.node={id:'test-ai-set',aiSetProject:null,aiSetCaptures:[]};window.outputs=[];window.generators=[];
      window.openSet=()=>AISetNode.open(node,{isAlive:()=>true,onChange:()=>{},getDirectorInputs:()=>[{kind:'text',text:'海边街头对话',name:'参考剧本'}],uploadBlob:async(blob,name)=>{const r=await fetch('/upload',{method:'POST',headers:{'Content-Type':blob.type,'X-Name':encodeURIComponent(name)},body:blob});return r.json();},createDirectorOutputNode:(_n,item)=>outputs.push(item),createGenerationNode:(_n,item)=>generators.push(item)});openSet();
      </script>`);return;}
    if(path==='/api/providers'||path==='/api/runtime/providers'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({providers:[{id:'test',name:'测试助手',enabled:true,chat_models:['test-model']}],default_provider_ids:{chat:'test'}}));return;}
    if(path==='/api/canvas-llm'){let body='';for await(const c of req)body+=c;const data=JSON.parse(body);assert.ok(data.message);assert.ok(data.system_prompt);const calls=[{tool:'read',arguments:{}},{tool:'edit',arguments:{operations:[{type:'environment',changes:{hour:18}}]}},{tool:'finish',arguments:{summary:'已将环境调整为黄昏'}}];const reply=calls[aiRound++%3];if(delayAI)await new Promise(r=>setTimeout(r,2000));res.setHeader('Content-Type','application/json');res.end(JSON.stringify({text:JSON.stringify(reply)}));return;}
    if(path==='/upload'){const chunks=[];for await(const c of req)chunks.push(c);const bytes=Buffer.concat(chunks);uploads.push({bytes,type:req.headers['content-type']});res.setHeader('Content-Type','application/json');res.end(JSON.stringify({url:`/output/${uploads.length}`,name:decodeURIComponent(req.headers['x-name'])}));return;}
    if(path.startsWith('/api/')){res.setHeader('Content-Type','application/json');
      if(path==='/api/account/me'){res.end(JSON.stringify({account:{account_id:'fixture',account:'fixture',role:'admin',is_admin:true}}));return;}
      if(path==='/api/config'||path==='/api/runtime/config'){res.end(JSON.stringify({api_providers:[],image_models:[],video_models:[]}));return;}
      if(path==='/api/ai/upload'){for await(const c of req){}res.end(JSON.stringify({files:[{url:'/generated.png',name:'frame.png'}]}));return;}
      if(path==='/api/canvases/fixture'){for await(const c of req){}res.end(JSON.stringify({canvas:{id:'fixture',name:'AI set fixture',nodes:[],connections:[],viewport:{x:0,y:0,scale:1}}}));return;}
      res.end(JSON.stringify({canvases:[],items:[]}));return;}
    if(path==='/generated.png'){res.setHeader('Content-Type','image/png');res.end(uploads[0].bytes);return;}
    if(!path.startsWith('/static/')){res.writeHead(404);res.end();return;}const file=resolve(root,decodeURIComponent(path.slice(1)));if(!file.startsWith(resolve(root,'static')+'\\')&&!file.startsWith(resolve(root,'static')+'/'))throw new Error('path');res.setHeader('Content-Type',{'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8','.ttf':'font/ttf'}[extname(file)]||'application/octet-stream');res.end(await readFile(file));
  }catch(e){res.writeHead(500);res.end(e.message);}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});t.after(()=>browser.close());const page=await browser.newPage({viewport:{width:1600,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));t.after(async()=>{if(!page.isClosed()){await mkdir(output,{recursive:true});await page.screenshot({path:resolve(output,'最后状态.png')}).catch(()=>{});}});await page.goto(`http://127.0.0.1:${server.address().port}/host`);const frame=await(await page.waitForSelector('iframe')).contentFrame();await frame.waitForFunction(()=>window.AISet?.viewport);
  await frame.locator('[data-template="coast"]').click();await frame.waitForFunction(()=>AISet.project.objects.length>40);assert.equal(await frame.locator('#viewport canvas').count(),1);
  await frame.getByRole('button',{name:'角色',exact:true}).click();await frame.locator('[data-select]').first().click();await frame.locator('[data-action="draw-path"]').click();
  const canvas=frame.locator('#viewport canvas'),rect=await canvas.boundingBox();await page.mouse.click(rect.x+rect.width*.60,rect.y+rect.height*.45);await frame.waitForFunction(()=>AISet.project.objects.some(o=>o.motion?.path?.length));await page.keyboard.press('Escape');
  const actor=await frame.evaluate(()=>AISet.project.objects.find(o=>o.motion?.path?.length));assert.equal(actor.motion.path.length,1);
  await frame.getByRole('button',{name:'场次',exact:true}).click();await frame.locator('[data-action="save-scene"]').click();await frame.locator('#script-input').fill('1 | 导演 | 开始拍摄');await frame.locator('[data-action="save-script"]').click();
  await frame.getByRole('button',{name:'环境',exact:true}).click();await frame.locator('[data-env="hour"]').fill('17');await frame.locator('[data-env="hour"]').dispatchEvent('change');
  await frame.locator('[data-action="add-shot"]').first().click();await frame.locator('[data-shot-duration]').fill('0.3');await frame.locator('[data-shot-duration]').dispatchEvent('change');await frame.locator('[data-action="match-duration"]').click();
  // 先清空超过片长的对白，再将片长设到0.3s。
  if(await frame.evaluate(()=>AISet.project.duration>1)){await frame.getByRole('button',{name:'场次',exact:true}).click();await frame.locator('#script-input').fill('');await frame.locator('[data-action="save-script"]').click();await frame.getByRole('button',{name:'拍摄',exact:true}).click();await frame.locator('[data-action="match-duration"]').click();}
  assert.equal(await frame.evaluate(()=>AISet.project.duration),.3);
  await frame.locator('[data-action="snapshot"]').first().click();await page.waitForFunction(()=>outputs.length===1);assert.equal(uploads[0].type,'image/png');assert.ok(uploads[0].bytes.length>10000);
  await frame.locator('[data-action="export-video"]').click();await page.waitForFunction(()=>outputs.some(x=>x.kind==='video'),undefined,{timeout:60000});assert.ok(uploads[1].bytes.includes(Buffer.from('ftyp')));await mkdir(output,{recursive:true});await writeFile(resolve(output,'白模预演.mp4'),uploads[1].bytes);
  // 取消后原场景保持；新一轮草稿先预览，应用后才写工程。
  delayAI=true;await frame.locator('#instruction').fill('把时间改为黄昏');await frame.locator('[data-action="run-ai"]').click();await frame.locator('[data-action="cancel"]').click();await frame.waitForFunction(()=>!AISet.busy);assert.equal(await frame.evaluate(()=>AISet.project.environment.hour),17);delayAI=false;aiRound=0;
  assert.equal(await frame.locator('#instruction').inputValue(),'');await frame.locator('[data-assistant-action="rewrite"]').last().click();await frame.locator('[data-action="run-ai"]').click();await frame.waitForFunction(()=>AISet.hasDraft);assert.equal(await frame.evaluate(()=>AISet.project.environment.hour),17);assert.equal(await frame.evaluate(()=>AISet.draft.project.environment.hour),18);await frame.locator('[data-action="apply-draft"]').click();assert.equal(await frame.evaluate(()=>AISet.project.environment.hour),18);
  await page.screenshot({path:resolve(output,'AI片场-已应用方案.png')});
  await frame.locator('[data-action="close"]').click();await page.waitForFunction(()=>!document.querySelector('iframe'));assert.equal(await page.evaluate(()=>node.aiSetProject.environment.hour),18);await page.evaluate(()=>openSet());const reopened=await(await page.waitForSelector('iframe')).contentFrame();await reopened.waitForFunction(()=>window.AISet?.project.objects.length>40);assert.equal(await reopened.evaluate(()=>AISet.project.environment.hour),18);assert.ok(await reopened.evaluate(()=>AISet.project.objects.some(o=>o.motion?.path?.length)));
  await reopened.getByRole('button',{name:'素材',exact:true}).click();await reopened.locator('[data-action="generation-nodes"],[data-extended-action="generation-nodes"]').click();await page.waitForFunction(()=>generators.length===1);await reopened.getByRole('button',{name:'环境',exact:true}).click();await page.screenshot({path:resolve(output,'AI片场-恢复与输出.png')});
  // 在统一画布与旧智能画布书签入口中验证完整链路，不重新启用已停用编辑器。
  const canvasResults=[];
  for(const smart of [false,true]){
    const canvasPage=await browser.newPage({viewport:{width:1600,height:1000}});const canvasErrors=[];canvasPage.on('pageerror',e=>canvasErrors.push(e.message));
    await canvasPage.goto(`http://127.0.0.1:${server.address().port}/static/${smart?'smart-canvas':'canvas'}.html?id=fixture`);
    await canvasPage.waitForFunction(()=>typeof AISetNode!=='undefined'&&typeof nodes!=='undefined'&&typeof canvas!=='undefined'&&canvas?.id==='fixture'&&!document.querySelector('#shell')?.inert);
    await canvasPage.evaluate(()=>{addAISetNode({x:200,y:100});fitAllNodesViewport();});
    await canvasPage.screenshot({path:resolve(output,smart?'smart-created-debug.png':'classic-created-debug.png')});await writeFile(resolve(output,smart?'smart-created-debug.json':'classic-created-debug.json'),JSON.stringify({errors:canvasErrors,state:await canvasPage.evaluate(()=>({nodes:nodes.map(n=>({id:n.id,type:n.type,specialType:n.specialType})),canvasId:canvas?.id}))},null,2));
    await canvasPage.locator('[data-ai-set-open]').click();const cf=await(await canvasPage.waitForSelector('.ai-set-overlay iframe')).contentFrame();await cf.waitForFunction(()=>window.AISet);await cf.locator('[data-template="interior"]').click();await cf.locator('[data-action="add-shot"]').first().click();await cf.getByRole('button',{name:'素材',exact:true}).click();await cf.locator('[data-action="generation-nodes"],[data-extended-action="generation-nodes"]').click();
    await canvasPage.waitForFunction(smart=>nodes.length>=3,smart);assert.ok(await canvasPage.evaluate(smart=>nodes.some(n=>n.type==='generator'&&!!n.prompt),smart));
    await cf.locator('[data-action="close"]').click();await canvasPage.waitForFunction(()=>!document.querySelector('.ai-set-overlay'));assert.ok(await canvasPage.evaluate(smart=>nodes.find(n=>n.type==='aiSet')?.aiSetProject?.objects?.length>0,smart));
    await canvasPage.screenshot({path:resolve(output,smart?'旧书签统一画布节点.png':'经典画布节点.png')});canvasResults.push({smart,nodes:await canvasPage.evaluate(()=>nodes.length),errors:canvasErrors});assert.deepEqual(canvasErrors,[]);await canvasPage.close();
  }
  await writeFile(resolve(output,'画布接入验证.json'),JSON.stringify(canvasResults,null,2));
  assert.deepEqual(errors,[]);await writeFile(resolve(output,'浏览器验证.json'),JSON.stringify({objects:await reopened.evaluate(()=>AISet.project.objects.length),outputs:await page.evaluate(()=>outputs.length),generationNodes:await page.evaluate(()=>generators.length),uploads:uploads.map(x=>({type:x.type,bytes:x.bytes.length})),errors},null,2));
});
