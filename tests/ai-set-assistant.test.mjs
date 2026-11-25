import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {chromium} from 'playwright';
import {freshProject,object,clone} from '../src/ai-set/core.mjs';
import {runAgent,requestAgent,publicProgress} from '../src/ai-set/agent.mjs';
import {ConversationStore} from '../src/ai-set/assistant.mjs';
const root=resolve(import.meta.dirname,'..'),web=resolve(process.env.AI_SET_WEB_ROOT||resolve(root,'static')),out=resolve(root,'本地资料/产出/验证输出/ai-set/assistant-workspace');

test('对话历史按账号/片场隔离、待应用/放弃语义、持久恢复和存储失败保护',()=>{
  const data=new Map(),storage={getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)},store=new ConversationStore(storage);store.bind('user-a','set-a');const first=store.activeId,run=store.begin('把主角改成红色'),token=store.answer(run.taskId,'红色方案','pending');store.resolve(token,'discarded');store.begin('先讨论动作');assert.ok(store.current().messages.some(m=>m.status==='discarded'));const other=new ConversationStore(storage);other.bind('user-a','set-b');assert.equal(other.current().messages.length,0);other.bind('user-b','set-a');assert.equal(other.current().messages.length,0);other.bind('user-a','set-a');assert.equal(other.activeId,first);assert.equal(other.current().messages.length,3);assert.equal(other.current().draft,'');const next=other.begin('继续改');assert.match(next.conversation.find(m=>m.role==='assistant').content,/未应用/);other.create();assert.equal(other.tasks.length,2);assert.equal(other.select(first),true);for(let i=0;i<25;i++){other.create();other.begin('较长任务'+i+'文'.repeat(1000));}assert.equal(other.tasks.length,27);for(let i=0;i<45;i++)other.begin('继续 '+i);other.bind('user-a','set-a');assert.equal(other.current().messages.length,46);const broken=new ConversationStore({getItem:()=>null,setItem(){throw Error('quota');}});broken.bind('user','set');broken.begin('不丢内存');assert.equal(broken.persisted,false);assert.equal(broken.current().messages[0].text,'不丢内存');
});

test('持续对话可纯回复，历史与多选ID传入，当前工程仍以原子草稿编辑',async()=>{
  const p=freshProject();p.objects=[object('person',[-2,0,0]),object('person',[2,0,0]),object('bench',[0,0,-4])];const before=JSON.stringify(p),ids=p.objects.slice(0,2).map(o=>o.id),conversation=[{role:'user',content:'他们是两位主角'},{role:'assistant',content:'可以一起改色并规划跟拍。'}];
  const reply=await runAgent({project:p,instruction:'先聊思路',selectionIds:ids,conversation,allowChat:true,request:async body=>{assert.deepEqual(body.messages,conversation);assert.deepEqual(JSON.parse(body.message).selectionIds,ids);return {text:JSON.stringify({tool:'finish',arguments:{summary:'先让两位主角走到门前，再用侧面跟拍。'}})};}});assert.equal(reply.changed,false);assert.equal(JSON.stringify(p),before);
  const calls=[{tool:'read',arguments:{ids}},{tool:'edit',arguments:{operations:[...ids.map(id=>({type:'update',id,changes:{color:'#ff0000'}})),{type:'environment',changes:{whitebox:false}}]}},{tool:'finish',arguments:{summary:'两位主角改为红色，等待应用。'}}];let round=0;const result=await runAgent({project:p,instruction:'按刚才的两位主角改色',selectionIds:ids,conversation,allowChat:true,request:async()=>({text:JSON.stringify(calls[round++])})});assert.equal(result.changed,true);assert.deepEqual(result.project.objects.slice(0,2).map(o=>o.color),['#ff0000','#ff0000']);assert.equal(result.project.objects[2].color,p.objects[2].color);assert.equal(result.project.environment.whitebox,false);assert.equal(JSON.stringify(p),before);
});

test('对话可精确读取并删除指定摄影机，保留其他镜头与场景',async()=>{
  const p=freshProject(),view={position:[0,3,9],target:[0,1,0],fov:45};p.shots=[{id:'camera-a',name:'摄影机1',duration:5,from:clone(view),to:clone(view)},{id:'camera-b',name:'摄影机2',duration:5,from:clone(view),to:clone(view)}];let round=0;const calls=[{tool:'read',arguments:{ids:['camera-a']}},{tool:'edit',arguments:{operations:[{type:'remove-shot',id:'camera-a'}]}},{tool:'finish',arguments:{summary:'已准备删除摄影机1的方案。'}}];const result=await runAgent({project:p,instruction:'删除选中的摄影机',selectionIds:['camera-a'],allowChat:true,request:async body=>{if(round===1){const read=JSON.parse(body.message).toolResult;assert.equal(read[0].id,'camera-a');assert.equal(read[0].kind,'camera');}return {text:JSON.stringify(calls[round++])};}});assert.equal(result.project.shots.length,1);assert.equal(result.project.shots[0].id,'camera-b');assert.equal(result.project.shots[0].start,5);assert.equal(p.shots.length,2);
});

test('公开摘要流式解码：完成前可见、跨UTF8分包且不渲染代码或推理字段',async()=>{
  assert.equal(publicProgress('{"reasoning_content":"内部文本","progress":"不展示"}'),'');
  assert.equal(publicProgress('{"progress":"处理中，\\u4e2d'),'处理中，中');
  let send,settled=false,visible;const seen=new Promise(resolve=>visible=resolve),encoder=new TextEncoder(),raw=JSON.stringify({progress:'正在检查主角的位置。',tool:'program',arguments:{code:'secret-code'},reasoning_content:'private'});
  const stream=new ReadableStream({start(controller){send=controller;}}),fetcher=async()=>new Response(stream,{headers:{'Content-Type':'text/event-stream'}});
  const pending=requestAgent({},undefined,text=>visible(text),{fetcher}).then(value=>{settled=true;return value;});
  const frame=encoder.encode('data: '+JSON.stringify({type:'delta',delta:raw})+'\n\n');for(let i=0;i<frame.length;i+=7)send.enqueue(frame.slice(i,i+7));
  assert.match(await seen,/正在检查/);assert.equal(settled,false,'先收到公开摘要，整轮仍未完成');
  send.enqueue(encoder.encode('data: '+JSON.stringify({type:'done',result:{text:raw}})+'\r\n\r\n'));send.close();assert.equal((await pending).text,raw);
});

test('流式请求兼容旧宿主，断线/上游错误不自动重发以免重复执行',async()=>{
  const calls=[];const fallback=await requestAgent({},undefined,()=>{},{fetcher:async url=>{calls.push(url);return url.endsWith('/stream')?new Response('{}',{status:404}):Response.json({text:'旧接口回复'});}});assert.equal(fallback.text,'旧接口回复');assert.equal(calls.length,2);
  for(const frame of ['data: {"type":"delta","delta":"部分内容"}\n\n','data: {"type":"error","detail":"平台限流"}\n\n']){let requests=0;await assert.rejects(requestAgent({},undefined,()=>{},{fetcher:async()=>{requests++;return new Response(frame,{headers:{'Content-Type':'text/event-stream'}});}}),/中断|限流/);assert.equal(requests,1);}
});

test('真实流式回复：等待时增量摘要、同一气泡完成、进度折叠恢复及取消断线',{timeout:90000},async t=>{
  const folder=resolve(out,'stream');await mkdir(folder,{recursive:true});const project=freshProject();project.objects=[object('person')];project.world.enabled=false;project.events=[];project.script=[];
  const longToken='CameraTrackingTarget'.repeat(20);
  let release,first=true,disconnected=false;
  const server=createServer(async(req,res)=>{try{
    const path=new URL(req.url,'http://localhost').pathname;
    if(path==='/api/ai-set/assistant/stream'){
      let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw),instruction=JSON.parse(body.message).instruction||'',cancel=instruction.includes('取消');
      res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
      const event=value=>res.write('data: '+JSON.stringify(value)+'\n\n');
      const summary='正在检查主角位置，随后调整颜色。<img src=x onerror=alert(1)>'+longToken;
      event({type:'delta',delta:'{"progress":"正在检查主角'});
      if(first||cancel){first=false;await new Promise(resolve=>{release=resolve;res.once('close',()=>{disconnected=true;resolve();});});if(res.destroyed)return;}
      event({type:'delta',delta:summary.slice('正在检查主角'.length)+'","tool":"finish","arguments":{}}'});
      event({type:'done',result:{text:JSON.stringify({progress:summary,tool:'finish',arguments:{summary:'已检查当前主角，可以继续讨论。\n'+longToken}})}});res.end();return;
    }
    if(path.startsWith('/api/')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(path.includes('providers')?{providers:[{id:'fixture',enabled:true,name:'测试助手',chat_models:['fixture-model']}],default_provider_ids:{chat:'fixture'}}:{versions:false,control:false}));return;}
    const file=resolve(web,path.replace(/^\/static\//,''));assert.ok(path.startsWith('/static/')&&(file.startsWith(web+'\\')||file.startsWith(web+'/')));res.setHeader('Content-Type',{'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8'}[extname(file)]||'application/octet-stream');res.end(await readFile(file));
  }catch(error){res.writeHead(500);res.end(error.message);}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{release?.();server.closeAllConnections();server.close();});
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});t.after(()=>browser.close());const page=await browser.newPage({viewport:{width:1280,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(project=>{localStorage.setItem('shiyin.ai-set.standalone.v1',JSON.stringify(project));localStorage.setItem('shiyin.ai-set.assistant-dock.v1','right');localStorage.setItem('shiyin.ai-set.panel-widths.v1','{"inspector":240}');},project);
  await page.goto(`http://127.0.0.1:${server.address().port}/static/ai-set/index.html`);await page.waitForFunction(()=>window.AISet?.viewport&&document.querySelector('#provider').value==='fixture');await page.locator('#ai-assistant-launcher').click();
  await page.locator('#instruction').fill('先讨论主角如何安排。'.repeat(10)+'\n'+longToken);await page.locator('[data-action=run-ai]').click();
  await page.waitForFunction(()=>document.querySelector('.assistant-live-status')?.textContent.includes('正在检查主角'));
  assert.equal(await page.evaluate(()=>AISet.busy),true);assert.equal(await page.locator('#instruction').inputValue(),'');assert.equal(await page.locator('#status').isVisible(),false);assert.equal(await page.locator('.assistant-message.assistant').count(),1);
  const id=await page.locator('.assistant-message.assistant').getAttribute('data-chat-message');await page.waitForFunction(()=>parseInt(document.querySelector('[data-progress-elapsed]').textContent)>=1);assert.match(await page.locator('.assistant-progress').innerText(),/AI正在编排 · 第 1 轮/);
  await page.screenshot({path:resolve(folder,'流式等待中的回复气泡.png')});release();await page.waitForFunction(()=>!AISet.busy);
  assert.equal(await page.locator('.assistant-message.assistant').count(),1);assert.equal(await page.locator('.assistant-message.assistant').getAttribute('data-chat-message'),id);assert.match(await page.locator('.assistant-message.assistant').innerText(),/已检查当前主角/);assert.equal(await page.locator('.assistant-progress').getAttribute('open'),null);assert.equal(await page.locator('#assistant-chat img').count(),0);
  await page.locator('.assistant-progress>summary').click();assert.match(await page.locator('.assistant-progress').innerText(),/随后调整颜色/);
  await page.locator('#instruction').fill(longToken);
  await page.locator('#status').evaluate((status,text)=>{status.hidden=false;status.textContent=text;},longToken);
  const wrapping=await page.evaluate(()=>{
    const panel=document.querySelector('.inspector').getBoundingClientRect();
    return {width:panel.width,elements:['.assistant-history','#assistant-chat','.assistant-message.user p','.assistant-message.assistant > p','.assistant-progress ol','#instruction','#status'].map(selector=>{
      const element=document.querySelector(selector),bounds=element.getBoundingClientRect();
      return {selector,width:element.clientWidth,scrollWidth:element.scrollWidth,right:bounds.right};
    }),right:panel.right-12};
  });
  assert.equal(wrapping.width,240);
  for(const {selector,width,scrollWidth,right} of wrapping.elements){
    assert.ok(width>0&&scrollWidth<=width+1&&right<=wrapping.right,`${selector} 应在窄面板内换行：${JSON.stringify(wrapping)}`);
  }
  await page.screenshot({path:resolve(folder,'完成后保留处理记录.png')});await page.reload();await page.waitForFunction(()=>window.AISet?.viewport);await page.locator('#ai-assistant-launcher').click();assert.equal(await page.locator('.assistant-message.assistant').getAttribute('data-chat-message'),id);assert.match(await page.locator('.assistant-progress ol').textContent(),/随后调整颜色/);
  disconnected=false;await page.locator('#instruction').fill('讨论取消测试');await page.locator('[data-action=run-ai]').click();await page.waitForFunction(()=>document.querySelectorAll('.assistant-live-status:not([hidden])').length===1);await page.locator('[data-action=cancel]').click();await page.waitForFunction(()=>!AISet.busy);assert.match(await page.locator('.assistant-message.assistant').last().innerText(),/已取消/);await page.waitForFunction(()=>!document.querySelector('.assistant-live-status:not([hidden])'));assert.equal(await page.locator('.assistant-message.assistant').count(),2);
  await new Promise(r=>setTimeout(r,100));assert.equal(disconnected,true);assert.deepEqual(errors,[]);await writeFile(resolve(folder,process.env.AI_SET_WEB_ROOT?'安装版流式验收.json':'源码流式验收.json'),JSON.stringify({web,summaryBeforeCompletion:true,sameBubble:true,elapsedWhileWaiting:true,footerHidden:true,historyRestored:true,escapedSummary:true,cancelDisconnected:true,errors},null,2));
});

test('真实助手工作区：双栏宽度、右侧停靠、Ctrl多选名称、聊天/连续修改/历史和重开隔离',{timeout:180000},async t=>{
  await mkdir(out,{recursive:true});const p=freshProject();p.world.enabled=false;p.events=[];p.script=[];p.objects=[object('person',[-3,0,0]),object('person',[3,0,0]),object('bench',[0,0,-4])];p.objects[0].id='actor-a';p.objects[0].name='主角甲';p.objects[1].id='actor-b';p.objects[1].name='主角乙';p.objects[2].id='bench';p.objects[2].name='长椅';const bodies=[],savedHistory=new Map();let mode='chat',step=0,targetIds=[];
  const server=createServer(async(req,res)=>{try{const url=new URL(req.url,'http://localhost'),path=url.pathname;if(path==='/host'){res.setHeader('Content-Type','text/html;charset=utf-8');res.end(`<html><head><script src="/static/js/ai-set-node.js"></script></head><body><button id="open">进入片场</button><script>window.StudioPageState={accountId:'fixture-user'};window.node={id:${JSON.stringify(url.searchParams.get('node')||'set-a')},aiSetProject:${JSON.stringify(p)}};document.querySelector('#open').onclick=()=>AISetNode.open(node,{isAlive:()=>true,onChange:()=>{}});</script></body></html>`);return;}
    if(path.startsWith('/api/ai-set/assistant/history/')){
      const record=savedHistory.get(path)||{version:1,tasks:[],selectedAt:0,activeId:''};
      if(req.method==='PUT'){
        let raw='';for await(const chunk of req)raw+=chunk;
        const data=JSON.parse(raw);
        const tasks=new Map(record.tasks.map(task=>[task.id,task]));
        for(const task of data.tasks)tasks.set(task.id,task);
        savedHistory.set(path,{...data,tasks:[...tasks.values()]});
      }
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify(req.method==='PUT'?{saved:true}:record));return;
    }
    if(path==='/api/canvas-llm'){let raw='';for await(const c of req)raw+=c;const body=JSON.parse(raw);bodies.push(body);const message=JSON.parse(body.message);if(message.instruction?.includes('取消测试')){await new Promise(r=>setTimeout(r,1000));res.setHeader('Content-Type','application/json');res.end(JSON.stringify({text:JSON.stringify({tool:'finish',arguments:{summary:'延迟回复'}})}));return;}if(message.instruction){step=0;mode=message.instruction.includes('移除主角')?'remove':message.instruction.includes('红色')?'red':message.instruction.includes('跟拍')?'motion':'chat';targetIds=message.selectionIds||[];}
      let call;if(mode==='chat')call={tool:'finish',arguments:{summary:'可以先讨论，再修改当前片场。<img src=x onerror=alert(1)>仅作为文字。'}};else if(step++===0)call={tool:'read',arguments:{}};else if(step===2){const operations=mode==='remove'?targetIds.map(id=>({type:'remove',id})):mode==='red'?[...targetIds.map(id=>({type:'update',id,changes:{color:'#ff0000'}})),{type:'environment',changes:{whitebox:false}}]:[...targetIds.map((id,i)=>({type:'update',id,changes:{motion:{path:[[i?5:-1,0,4]],speed:2,start:0,loop:false,pose:'walk'}}})),{type:'shot',shot:{id:'chat-camera',name:'双主角跟拍',start:0,duration:10,from:{position:[0,3,9],target:[0,1,0],fov:45},to:{position:[4,3,9],target:[0,1,0],fov:45},follow:targetIds[0]}}];call={tool:'edit',arguments:{operations}};}else call={tool:'finish',arguments:{summary:mode==='red'?'已准备两位主角的红色方案。':mode==='remove'?'已准备移除选中主角的方案。':'已准备两位主角动作和独立跟拍机位。'}};res.setHeader('Content-Type','application/json');res.end(JSON.stringify({text:JSON.stringify(call)}));return;}
    if(path.startsWith('/api/')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(path.includes('providers')?{providers:[{id:'fixture',name:'测试助手',enabled:true,chat_models:['fixture-model']}],default_provider_ids:{chat:'fixture'}}:{versions:false,control:false}));return;}
    const file=resolve(web,decodeURIComponent(path.replace(/^\/static\//,'')));assert.ok(path.startsWith('/static/')&&(file.startsWith(web+'\\')||file.startsWith(web+'/')));res.setHeader('Content-Type',{'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8'}[extname(file)]||'application/octet-stream');res.end(await readFile(file));}catch(e){res.writeHead(500);res.end(e.message);}});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});t.after(()=>browser.close());const context=await browser.newContext({viewport:{width:1600,height:1000}}),page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));const origin=`http://127.0.0.1:${server.address().port}`;await page.goto(origin+'/host?node=set-a');
  async function open(owner=page){await owner.locator('#open').click();const frame=await(await owner.waitForSelector('.ai-set-overlay iframe')).contentFrame();await frame.waitForFunction(()=>window.AISet?.viewport);await frame.waitForFunction(()=>document.querySelector('#provider').value==='fixture');return frame;}
  let frame=await open();const projectBefore=await frame.evaluate(()=>JSON.stringify(AISet.project));
  async function resize(side,dx){const handle=frame.locator(`[data-panel-resize=${side}]`),r=await handle.boundingBox();await page.mouse.move(r.x+4,r.y+r.height/2);await page.mouse.down();await page.mouse.move(r.x+4+dx,r.y+r.height/2,{steps:10});await page.mouse.up();}
  const left=await frame.locator('.library').boundingBox(),right=await frame.locator('.inspector').boundingBox();await resize('library',80);await resize('inspector',-100);const widths=await frame.evaluate(()=>({left:document.querySelector('.library').getBoundingClientRect().width,right:document.querySelector('.inspector').getBoundingClientRect().width}));assert.ok(Math.abs(widths.left-left.width-80)<3);assert.ok(Math.abs(widths.right-right.width-100)<3);assert.equal(await frame.evaluate(()=>JSON.stringify(AISet.project)),projectBefore);
  const h=frame.locator('[data-panel-resize=library]'),hr=await h.boundingBox();await page.mouse.move(hr.x+4,hr.y+40);await page.mouse.down();await page.mouse.move(hr.x+40,hr.y+40,{steps:5});await page.keyboard.press('Escape');await page.mouse.up();assert.ok(Math.abs((await frame.locator('.library').boundingBox()).width-widths.left)<2,JSON.stringify({expected:widths.left,actual:(await frame.locator('.library').boundingBox()).width,prefs:await frame.evaluate(()=>localStorage.getItem('shiyin.ai-set.panel-widths.v1'))}));
  await frame.locator('#ai-assistant-launcher').click();await frame.locator('[data-action=ai-settings]').click();await frame.locator('#assistant-dock').selectOption('right');assert.equal(await frame.locator('#inspector-assistant').isVisible(),true,'选择右侧停靠直接打开助手');assert.equal(await frame.locator('.stage>#ai-assistant-panel').count(),0);assert.equal(await frame.locator('#ai-assistant-launcher').isVisible(),true);await frame.locator('#ai-assistant-launcher').click();assert.equal(await frame.locator('#inspector-assistant>#ai-assistant-panel').isVisible(),true);assert.equal(await frame.locator('#inspector-content').isVisible(),false);assert.equal(await frame.locator('.inspector .panel-title').isVisible(),false);assert.equal(await frame.locator('.inspector-tabs').count(),0);await frame.locator('#ai-assistant-launcher').click();assert.equal(await frame.locator('#inspector-assistant').isVisible(),true,'重复点击入口保持在助手');await frame.locator('#ai-assistant-panel [data-action=toggle-assistant]').click();assert.equal(await frame.locator('#inspector-content').isVisible(),true);await frame.locator('#ai-assistant-launcher').click();assert.equal(await frame.locator('#inspector-assistant').isVisible(),true,'收纳后入口直接展开助手');await frame.locator('[data-action=ai-settings]').click();
  await frame.locator('#instruction').fill('请先讨论怎么安排他们');
  async function pick(id,additive=false){const xy=await frame.evaluate(async id=>{const THREE=await import('/static/vendor/js/three-0.160.0.module.js'),v=AISet.viewport,r=v.renderer.domElement.getBoundingClientRect(),p=new THREE.Box3().setFromObject(v.meshes.get(id)).getCenter(new THREE.Vector3()).project(v.camera);return {x:r.x+(p.x+1)*r.width/2,y:r.y+(1-p.y)*r.height/2};},id);if(additive)await page.keyboard.down('Control');await page.mouse.click(xy.x,xy.y);if(additive)await page.keyboard.up('Control');}
  await pick('actor-a');await pick('actor-b',true);assert.deepEqual(await frame.evaluate(()=>AISet.viewport.selectionIds),['actor-a','actor-b']);assert.equal(await frame.evaluate(()=>AISet.viewport.multiSelection.size),1);const prompt=await frame.locator('#instruction').inputValue();assert.match(prompt,/主角甲、主角乙/);assert.match(prompt,/请先讨论/);assert.equal(await frame.locator('#inspector-assistant').isVisible(),true);const clean=await frame.evaluate(async()=>{const v=AISet.viewport,a=await v.capture({width:480,height:270,shot:false});v.selectMany([]);const b=await v.capture({width:480,height:270,shot:false});v.selectMany(['actor-a','actor-b']);return Array.from(new Uint8Array(await a.arrayBuffer())).join(',')===Array.from(new Uint8Array(await b.arrayBuffer())).join(',');});assert.equal(clean,true,'多选轮廓不进入输出');await page.screenshot({path:resolve(out,'右栏助手与多选名称.png')});
  await frame.locator('#instruction').focus();await frame.locator('#instruction').evaluate(e=>e.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true})));assert.equal(bodies.length,0,'中文组合输入不误发送');await frame.locator('#instruction').press('Shift+Enter');assert.equal(bodies.length,0);await frame.locator('#instruction').press('Enter');await frame.waitForFunction(()=>!AISet.busy);assert.equal(await frame.locator('#instruction').inputValue(),'','回复后不残留已发送内容或选中对象前缀');assert.equal(await frame.evaluate(()=>AISet.hasDraft),false);assert.equal(await frame.evaluate(()=>JSON.stringify(AISet.project)),projectBefore);assert.match(await frame.locator('#assistant-chat').innerText(),/先讨论/);assert.equal(await frame.locator('#assistant-chat img').count(),0);assert.ok(bodies[0].system_prompt.includes('持续对话模式'));assert.deepEqual(JSON.parse(bodies[0].message).selectionIds,['actor-a','actor-b']);
  const taskId=await frame.locator('#assistant-history [aria-current=true]').getAttribute('data-task-id');const taskCard=()=>frame.locator(`#assistant-history [data-task-id="${taskId}"]`);await frame.locator('#instruction').fill((await frame.locator('#instruction').inputValue())+'都改成红色');await frame.locator('[data-action=run-ai]').click();await frame.waitForFunction(()=>AISet.hasDraft);assert.equal(await frame.locator('#instruction').inputValue(),'');assert.equal(await frame.locator('.assistant-compose #draft-actions').count(),0);assert.equal(await frame.locator('.assistant-message.assistant').last().locator('#draft-actions').isVisible(),true,'操作属于当前待应用回复');await page.screenshot({path:resolve(out,'回复气泡内应用方案.png')});assert.equal(await frame.evaluate(()=>AISet.project.objects[0].color),p.objects[0].color);assert.equal(await frame.evaluate(()=>AISet.draft.project.objects[0].color),'#ff0000');await frame.locator('[data-action=apply-draft]').click();assert.deepEqual(await frame.evaluate(()=>AISet.project.objects.slice(0,2).map(o=>o.color)),['#ff0000','#ff0000']);assert.equal(await frame.evaluate(()=>AISet.project.objects[2].color),p.objects[2].color);assert.equal(await frame.evaluate(()=>AISet.project.environment.whitebox),false);assert.equal(await frame.locator('#draft-actions').isVisible(),false,'应用后移除操作');assert.match(await frame.locator('.assistant-message.assistant').last().innerText(),/已应用/);
  await frame.locator('#instruction').fill((await frame.locator('#instruction').inputValue())+'向右走并跟拍');await frame.locator('[data-action=run-ai]').click();await frame.waitForFunction(()=>AISet.hasDraft);await frame.locator('[data-action=apply-draft]').click();assert.equal(await frame.evaluate(()=>AISet.project.objects[0].motion.path.length),1);assert.equal(await frame.evaluate(()=>AISet.project.objects[1].motion.path.length),1);assert.equal(await frame.evaluate(()=>AISet.project.shots[0].follow),'actor-a');assert.ok(bodies.some(b=>b.messages.some(m=>m.role==='assistant'&&m.content.includes('红色方案'))));const changed=await frame.evaluate(()=>JSON.stringify(AISet.project));await page.screenshot({path:resolve(out,'连续对话修改与历史记录.png')});
  await frame.locator('[data-assistant-action=rewrite]').first().click();assert.match(await frame.locator('#instruction').inputValue(),/请先讨论/);await frame.locator('[data-assistant-action=new]').click();assert.equal(await frame.locator('#assistant-history button').count(),2);assert.equal(await frame.locator('#assistant-chat').isVisible(),false);await taskCard().click();assert.match(await frame.locator('#assistant-chat').innerText(),/独立跟拍机位/);assert.equal(await frame.evaluate(()=>JSON.stringify(AISet.project)),changed,'切换历史不恢复旧场景');await frame.locator('#instruction').fill('都改成红色');await frame.locator('[data-action=run-ai]').click();await frame.waitForFunction(()=>AISet.hasDraft);assert.equal(await taskCard().isDisabled(),true);await frame.locator('[data-action=discard-draft]').click();assert.equal(await frame.evaluate(()=>JSON.stringify(AISet.project)),changed);assert.match(await frame.locator('#assistant-chat').innerText(),/已放弃/);await frame.locator('#instruction').fill('取消测试');await frame.locator('[data-action=run-ai]').click();assert.equal(await frame.locator('#instruction').inputValue(),'','等待模型时已清空输入');assert.equal(await frame.locator('#instruction').isDisabled(),true);await frame.locator('[data-action=cancel]').click();await frame.waitForFunction(()=>!AISet.busy);assert.equal(await frame.evaluate(()=>JSON.stringify(AISet.project)),changed);assert.match(await frame.locator('#assistant-chat').innerText(),/已取消/);assert.equal(await frame.locator('#instruction').inputValue(),'');await frame.locator('#instruction').fill('移除主角');await frame.locator('[data-action=run-ai]').click();await frame.waitForFunction(()=>AISet.hasDraft);assert.equal(await frame.evaluate(()=>AISet.viewport.meshes.has('actor-a')),false);await frame.locator('[data-action=discard-draft]').click();assert.equal(await frame.evaluate(()=>JSON.stringify(AISet.project)),changed);assert.equal(await frame.evaluate(()=>AISet.viewport.selected),'actor-b');assert.deepEqual(await frame.evaluate(()=>AISet.viewport.selectionIds),['actor-a','actor-b']);assert.equal(await frame.evaluate(()=>AISet.viewport.multiSelection.size),1);
  await frame.locator('header [data-action=toggle-inspector]').click();assert.equal(await frame.locator('.inspector').isVisible(),false);await frame.locator('#ai-assistant-launcher').click();assert.equal(await frame.locator('#inspector-assistant').isVisible(),true);await frame.locator('#ai-assistant-panel [data-action=toggle-assistant]').click();assert.equal(await frame.locator('#inspector-content').isVisible(),true);await frame.locator('#ai-assistant-launcher').click();
  await frame.locator('[data-action=ai-settings]').click();await frame.locator('#assistant-dock').selectOption('floating');assert.equal(await frame.locator('.stage>#ai-assistant-panel').isVisible(),true);await frame.locator('#assistant-dock').selectOption('right');await frame.locator('#ai-assistant-launcher').click();await frame.locator('[data-action=ai-settings]').click();
  await frame.locator('[data-action=close]').click();await page.locator('.ai-set-overlay').waitFor({state:'detached'});await page.evaluate(()=>{for(const key of Object.keys(localStorage))if(key.startsWith('shiyin.ai-set.conversations.v1:'))localStorage.removeItem(key);});frame=await open();assert.equal(await frame.locator('#assistant-dock').inputValue(),'right');await frame.locator('#ai-assistant-launcher').click();assert.equal(await frame.locator('#assistant-history button').count(),2);assert.match(await frame.locator('#assistant-chat').innerText(),/红色方案/);await frame.locator('[data-assistant-action=new]').click();await taskCard().click();assert.match(await frame.locator('#assistant-chat').innerText(),/独立跟拍机位/);await frame.locator('[data-assistant-action=rewrite]').first().click();assert.match(await frame.locator('#instruction').inputValue(),/请先讨论/);await frame.locator('#instruction').fill('继续讨论');await frame.locator('[data-action=run-ai]').click();await frame.waitForFunction(()=>!AISet.busy);assert.ok(bodies.at(-1).messages.some(message=>message.content.includes('红色方案')));assert.equal(await frame.evaluate(()=>AISet.project.shots[0].id),'chat-camera');assert.ok(Math.abs((await frame.locator('.library').boundingBox()).width-widths.left)<2,JSON.stringify({expected:widths.left,actual:(await frame.locator('.library').boundingBox()).width,prefs:await frame.evaluate(()=>localStorage.getItem('shiyin.ai-set.panel-widths.v1'))}));assert.ok(Math.abs((await frame.locator('.inspector').boundingBox()).width-widths.right)<2);
  const pageB=await context.newPage();await pageB.goto(origin+'/host?node=set-b');const other=await open(pageB);await other.locator('#ai-assistant-launcher').click();assert.equal(await other.locator('#assistant-history button').count(),1);assert.equal(await other.locator('#assistant-chat').isVisible(),false);await pageB.close();
  const composerChecks=[];
  async function checkComposer(label){const geometry=await frame.evaluate(()=>{const box=s=>{const r=document.querySelector(s).getBoundingClientRect();return {top:r.top,bottom:r.bottom,height:r.height,left:r.left,right:r.right,width:r.width};};return {panel:box('#inspector-assistant'),composer:box('.assistant-compose'),chat:box('#assistant-chat'),outerScroll:document.querySelector('.inspector').scrollTop,sectionScroll:document.querySelector('#inspector-assistant').scrollTop};});assert.ok(Math.abs(geometry.panel.bottom-geometry.composer.bottom-12)<2,label+'输入区始终贴在右栏底部：'+JSON.stringify(geometry));if(await frame.locator('#assistant-chat').isVisible())assert.ok(geometry.chat.bottom<=geometry.composer.top+1,label+'聊天记录与输入区不重叠');assert.ok(Math.abs(geometry.panel.right-geometry.composer.right-12)<2,label+'长标题不能挤宽输入区：'+JSON.stringify(geometry));assert.equal(geometry.outerScroll,0);assert.equal(geometry.sectionScroll,0);composerChecks.push({label,...geometry});return geometry;}
  await frame.locator('#assistant-history [aria-current=true]').evaluate(e=>e.textContent='摄影机1要始终拍摄男人的脸部镜头，其他内容保持不变。'.repeat(4));
  await page.setViewportSize({width:1600,height:1200});await frame.waitForFunction(()=>innerHeight===1200);await checkComposer('高窗口');
  await frame.locator('[data-assistant-action=history]').click();
  const beforeScroll=await checkComposer('滚动前');await frame.locator('#assistant-chat').evaluate(e=>e.scrollTop=0);const chatBox=await frame.locator('#assistant-chat').boundingBox();await page.mouse.move(chatBox.x+chatBox.width/2,chatBox.y+chatBox.height/2);await page.mouse.wheel(0,900);await frame.waitForFunction(()=>document.querySelector('#assistant-chat').scrollTop>0);const afterScroll=await checkComposer('真实滚轮后');assert.ok(Math.abs(beforeScroll.composer.top-afterScroll.composer.top)<1);
  await frame.locator('.camera-track-controls [data-action=toggle-timeline]').click();await checkComposer('收起时间轴');await frame.locator('.camera-track-controls [data-action=toggle-timeline]').click();await checkComposer('展开时间轴');
  for(const [size,theme]of [[{width:1280,height:720},'light'],[{width:1050,height:960},'pure-white']]){await page.setViewportSize(size);await page.evaluate(theme=>document.querySelector('.ai-set-overlay iframe').contentWindow.postMessage({type:'storyai:ai-set-theme',payload:{mode:theme}},location.origin),theme);await frame.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme);const contrast=await frame.locator('.assistant-message.assistant').first().evaluate(e=>{const style=getComputedStyle(e),luminance=color=>{const a=color.match(/[0-9.]+/g).slice(0,3).map(v=>{const x=Number(v)/255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4;});return a[0]*.2126+a[1]*.7152+a[2]*.0722;},a=luminance(style.color),b=luminance(style.backgroundColor);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);});assert.ok(contrast>=4.5,'助手正文对比度：'+theme+' '+contrast);const inputStyle=await frame.locator('#instruction').evaluate(e=>{const s=getComputedStyle(e);return {style:s.borderStyle,width:parseFloat(s.borderWidth),color:s.borderColor,padding:parseFloat(s.paddingLeft)};});assert.equal(inputStyle.style,'solid');assert.ok(inputStyle.width>=1&&inputStyle.padding>=10,'输入框描边与留白：'+theme);await checkComposer('主题与尺寸 '+theme);await frame.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth&&document.querySelector('main .stage').getBoundingClientRect().width>=359);const stage=await frame.locator('main .stage').boundingBox();assert.ok(stage.width>=359,JSON.stringify({size,stage,layout:await frame.evaluate(()=>({width:innerWidth,left:getComputedStyle(document.documentElement).getPropertyValue('--library-width'),right:getComputedStyle(document.documentElement).getPropertyValue('--inspector-width'),dock:getComputedStyle(document.documentElement).getPropertyValue('--dock-width'),columns:getComputedStyle(document.querySelector('main')).gridTemplateColumns}))}));assert.ok((await frame.locator('#assistant-chat').boundingBox()).height>=39,'小窗口仍保留可阅读的对话区域');await page.screenshot({path:resolve(out,`助手布局-${size.width}.png`)});}await frame.locator('[data-assistant-action=new]').click();await checkComposer('空对话仍贴底');assert.deepEqual(errors,[]);await writeFile(resolve(out,process.env.AI_SET_WEB_ROOT?'安装版固定输入区验收.json':'源码固定输入区验收.json'),JSON.stringify({web,composerChecks,realWheelScroll:true,emptyConversationPinned:true,errors},null,2));
  await writeFile(resolve(out,process.env.AI_SET_WEB_ROOT?'安装版验收.json':'源码验收.json'),JSON.stringify({web,widths,resizeCancel:true,dockAndIcon:true,launcherOpensAssistantDirectly:true,sentInputCleared:true,draftActionsInsideReply:true,inputBorder:true,multiSelectionNamesAndIds:true,pureChatNoMutation:true,conversationalDrafts:true,historyRewriteAndIsolation:true,reopened:true,escapedMessages:true,requests:bodies.length,errors},null,2));
});

test('参考图多选、@ 引用、三维草稿和对话重开',{timeout:90000},async t=>{
  const project=freshProject();
  project.objects=[];
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+tm1sAAAAASUVORK5CYII=','base64');
  const requested=[];
  let uploadCount=0, round=0;
  const actions=[
    {tool:'read',arguments:{section:'objects'}},
    {tool:'program',arguments:{code:`
      scene.add({kind:'wall',id:'reference-wall',position:[0,0,-4],params:{width:7,height:3},color:'#e3d9ca'});
      scene.mesh('参考餐椅',{type:'group',children:[
        {type:'box',size:[0.5,0.08,0.5],position:[0,0.45,0],color:'#a64432'},
        {type:'box',size:[0.5,0.5,0.06],position:[0,0.71,-0.22],color:'#a64432'},
        ...[[-0.2,-0.2],[0.2,-0.2],[-0.2,0.2],[0.2,0.2]].map(([x,z])=>({type:'cylinder',radiusTop:0.025,radiusBottom:0.025,height:0.45,position:[x,0.225,z]}))
      ]},{id:'reference-chair',position:[1,0,0]});
    `}},
    {tool:'finish',arguments:{summary:'已按参考图搭建墙面和餐椅，等待应用。'}},
  ];
  const uploadUrls=['/output/uploaded-room.png','/output/uploaded-chair.png','/output/uploaded-unused.png'];
  const titles=['房间.png','椅子.png','可移除.png'];
  const server=createServer(async(req,res)=>{try{
    const path=new URL(req.url,'http://localhost').pathname;
    if(path==='/api/ai/upload'){
      const chunks=[];
      for await(const chunk of req)chunks.push(chunk);
      const raw=Buffer.concat(chunks);
      const count=raw.toString('latin1').split('name="files"').length-1;
      assert.equal(count,3);
      uploadCount++;
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({files:uploadUrls.map((url,index)=>({kind:'image',url,name:titles[index]}))}));
      return;
    }
    if(path==='/api/ai-set/assistant/stream'){
      let raw='';
      for await(const chunk of req)raw+=chunk;
      requested.push(JSON.parse(raw));
      res.writeHead(200,{'Content-Type':'text/event-stream'});
      res.end('data: '+JSON.stringify({type:'done',result:{text:JSON.stringify(actions[round++])}})+'\n\n');
      return;
    }
    if(path==='/host'){
      res.setHeader('Content-Type','text/html;charset=utf-8');
      res.end(`<!doctype html><iframe title="AI片场" style="width:99%;height:96vh" src="/static/ai-set/index.html"></iframe><script>
        window.addEventListener('message',event=>{
          if(event.data?.type==='storyai:ai-set-ready')event.source.postMessage({
            type:'storyai:ai-set-session',
            payload:{accountId:'test',instanceId:'reference-set',project:${JSON.stringify(project)},references:[{kind:'image',name:'画布图',url:'/output/canvas.png'}]}
          },location.origin);
        });
      </script>`);
      return;
    }
    if(path.startsWith('/output/')){res.setHeader('Content-Type','image/png');res.end(png);return;}
    if(path.startsWith('/api/')){
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify(path.includes('providers')?{providers:[{id:'fixture',name:'视觉模型',chat_models:['fixture-model']}]}:{}));
      return;
    }
    const file=resolve(web,path.replace(/^\/static\//,''));
    assert.ok(path.startsWith('/static/')&&file.startsWith(web));
    res.setHeader('Content-Type',{'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8','.wasm':'application/wasm'}[extname(file)]||'application/octet-stream');
    res.end(await readFile(file));
  }catch(error){res.statusCode=500;res.end(error.message);}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1280,height:900}}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const origin='http://127.0.0.1:'+server.address().port;
  await page.goto(origin+'/host');
  const frame=page.frameLocator('iframe');
  const input=frame.locator('#instruction');
  const tiles=frame.locator('.assistant-reference');
  const tags=frame.getByRole('listbox',{name:'选择要引用的参考图'});
  await frame.locator('#ai-assistant-launcher').click();
  try {
    await frame.getByRole('button',{name:/引用 @图1 画布图/}).waitFor({timeout:12000});
  } catch(error) {
    const iframe=page.frames().find(frame=>frame.url().includes('/ai-set/index.html'));
    const state=await iframe?.evaluate(()=>({
      panel:document.querySelector('#ai-assistant-panel')?.hidden,
      status:document.querySelector('#status')?.textContent,
      images:document.querySelector('.assistant-reference-strip')?.innerText,
      title:document.title,
    }));
    throw new Error(JSON.stringify({errors,state}),{cause:error});
  }
  await frame.locator('#assistant-reference-file').setInputFiles(titles.map(name=>({name,mimeType:'image/png',buffer:png})));
  await frame.getByRole('button',{name:'移除 @图4'}).waitFor();
  assert.equal(await tiles.count(),4);
  assert.equal(uploadCount,1);
  await frame.getByRole('button',{name:'移除 @图4'}).click();
  await input.fill('按@图4搭建场景');
  await frame.getByRole('button',{name:/发送/}).click();
  await frame.getByRole('status').filter({hasText:'找不到参考图 @图4'}).waitFor();
  assert.equal(requested.length,0);

  await input.fill('按@');
  await tags.waitFor();
  await input.press('ArrowDown');
  await input.press('Enter');
  assert.equal(await input.inputValue(),'按@图2 ');
  await input.pressSequentially('build; ');
  await frame.getByRole('button',{name:'引用参考图',exact:true}).click();
  await tags.getByRole('option',{name:/椅子.png/}).click();
  await input.fill((await input.inputValue()).replace('build; ','搭建场景，用')+'创建餐椅。');
  assert.match(await input.inputValue(),/@图2.*@图3/);
  const outDir=resolve(out,'多图参考');
  await mkdir(outDir,{recursive:true});
  await page.screenshot({path:resolve(outDir,process.env.AI_SET_WEB_ROOT?'安装版.png':'源码版.png')});
  await frame.getByRole('button',{name:/发送/}).click();
  await frame.getByRole('button',{name:'应用方案'}).waitFor({timeout:40000});
  assert.equal(requested.length,3);
  for(const body of requested){
    assert.deepEqual(body.images,uploadUrls.slice(0,2));
    assert.deepEqual(body.image_labels,['@图2 房间.png','@图3 椅子.png']);
  }
  const inner=page.frames().find(item=>item.url().includes('/ai-set/index.html'));
  assert.deepEqual(await inner.evaluate(()=>AISet.draft.project.objects.map(o=>[o.id,o.kind])),[['reference-wall','wall'],['reference-chair','custom']]);
  await frame.getByRole('button',{name:'应用方案'}).click();
  assert.equal(await inner.evaluate(()=>AISet.viewport.meshes.has('reference-chair')),true);
  assert.match(await frame.locator('.assistant-message-images').innerText(),/@图2 · 房间.png/);
  await page.reload();
  await frame.locator('#ai-assistant-launcher').click();
  await frame.getByRole('button',{name:/引用 @图2 房间.png/}).waitFor();
  await frame.getByRole('button',{name:'再次编辑'}).click();
  assert.match(await input.inputValue(),/@图2.*@图3/);
  assert.equal(await tiles.count(),3);
  assert.deepEqual(errors,[]);
});
