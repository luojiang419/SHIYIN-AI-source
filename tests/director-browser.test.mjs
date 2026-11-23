import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {chromium} from 'playwright';

const root=resolve(import.meta.dirname,'..'),output=resolve(root,'本地资料/产出/验证输出/director-workbench');
test('真实 WebGL 编辑器：机位、快照、灯光、AI 草稿、取消及 MP4 回传', {timeout:120000},async t=>{
  let aiRound=0,delayAi=false;const uploaded=new Map();
  const server=createServer(async(req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname;
    try{
      if(path==='/test/host'){
        res.setHeader('Content-Type','text/html;charset=utf-8');res.end(`<!doctype html><html><head><link rel="stylesheet" href="/static/css/director-3d.css"></head><body>
        <script src="/static/js/director-3d.js"></script><script>
        window.testNode={id:'director-browser-test',directorProject:null,directorCaptures:[]};window.testOutputs=[];window.testMessages=[];
        addEventListener('message',event=>{if(event.source===document.querySelector('iframe')?.contentWindow&&event.data?.type==='storyai:director-project-changed')testMessages.push(event.data.payload.project);});
        window.director=Director3DNode.open(testNode,{getDirectorInputs:()=>[{kind:'text',text:'两个人物保持原动作，只修改当前机位。',name:'测试画布文本'}],
          uploadBlob:async(blob,name)=>{const response=await fetch('/test-upload?name='+encodeURIComponent(name),{method:'POST',headers:{'Content-Type':blob.type},body:blob});return response.json();},
          createDirectorOutputNode:(_node,item)=>testOutputs.push(item),onChange:()=>{},toast:()=>{}});
        </script></body></html>`);return;
      }
      if(path==='/api/providers'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({providers:[{id:'test',name:'测试助手',enabled:true,chat_models:['test-model']}],default_provider_ids:{chat:'test'}}));return;}
      if(path==='/api/canvas-llm'){
        let body='';for await(const chunk of req)body+=chunk;
        const input=JSON.parse(body);assert.equal(input.provider,'test');assert.equal(input.web_search,false);
        const replies=[{tool:'readDocument',arguments:{section:'schema'}},
          {tool:'editDocument',arguments:{operations:[{section:'camera',id:'cam_1',path:['fov'],op:'replace',value:58}]}},
          {tool:'readDocument',arguments:{section:'camera',id:'cam_1'}},
          {tool:'finish',arguments:{name:'AI 镜头测试',summary:'保留场景，只调整当前机位。'}}];
        const reply=replies[aiRound++%replies.length];
        if(delayAi)await new Promise(resolve=>setTimeout(resolve,1500));
        res.setHeader('Content-Type','application/json');res.end(JSON.stringify({text:JSON.stringify(reply),model:'test-model'}));return;
      }
      if(path==='/test-upload'){
        const chunks=[];for await(const chunk of req)chunks.push(chunk);const buffer=Buffer.concat(chunks);
        const name=new URL(req.url,'http://localhost').searchParams.get('name'),url=`/test-output/${uploaded.size+1}${extname(name||'file.bin')}`;
        uploaded.set(url,{buffer,type:req.headers['content-type']});res.setHeader('Content-Type','application/json');res.end(JSON.stringify({url,name}));return;
      }
      if(uploaded.has(path)){const file=uploaded.get(path);res.setHeader('Content-Type',file.type);res.end(file.buffer);return;}
      if(!path.startsWith('/static/')){res.writeHead(404);res.end();return;}
      const file=resolve(root,decodeURIComponent(path.slice(1)));if(!file.startsWith(resolve(root,'static')+'/')&&!file.startsWith(resolve(root,'static')+'\\'))throw new Error('非法路径');
      const type={'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8','.glb':'model/gltf-binary','.png':'image/png'}[extname(file)]||'application/octet-stream';
      res.setHeader('Content-Type',type);res.end(await readFile(file));
    }catch(error){res.writeHead(500);res.end(error.message);}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(message.type()==='error'&&/shader|WebGLProgram|React error/i.test(message.text()))errors.push(message.text());});
  await page.goto(`http://127.0.0.1:${server.address().port}/test/host`);
  const element=await page.waitForSelector('iframe'),frame=await element.contentFrame();
  await frame.waitForFunction(()=>window.ShiyinDirector?.runtime.ready && document.querySelector('.top-bar'),undefined,{timeout:20000});
  await frame.getByRole('button',{name:'开始创作',exact:true}).click();
  await frame.getByRole('button',{name:'AI 导演',exact:true}).click();
  await frame.getByRole('tab',{name:'方案',exact:true}).click();
  await frame.locator('[data-plan-name]').fill('原始场景');await frame.getByRole('button',{name:'保存当前场景为方案'}).click();
  const initial=await frame.evaluate(()=>structuredClone(ShiyinDirector.store.getState().project));
  await frame.getByRole('tab',{name:'机位',exact:true}).click();
  const beforeFly=await frame.evaluate(()=>ShiyinDirector.runtime.capture().position);
  await frame.getByRole('button',{name:'自由取景',exact:true}).click();
  await frame.waitForFunction(()=>document.pointerLockElement!==null,undefined,{timeout:5000});
  await page.keyboard.down('KeyW');await frame.waitForTimeout(180);await page.keyboard.up('KeyW');await page.keyboard.press('Escape');
  await frame.waitForFunction(()=>document.pointerLockElement===null);
  const afterFly=await frame.evaluate(()=>ShiyinDirector.runtime.capture().position);
  assert.ok(afterFly.some((value,index)=>Math.abs(value-beforeFly[index])>0.03),'WASD 应移动视口');
  await frame.getByRole('button',{name:'记录当前视角'}).click();
  await frame.evaluate(()=>{const view=ShiyinDirector.runtime.capture();view.position[0]+=3;ShiyinDirectorViewport.restore(view);});
  await frame.waitForTimeout(120);await frame.getByRole('button',{name:'记录当前视角'}).click();
  assert.equal(await frame.locator('[data-anchor]').count(),2);
  const cleanImages=await frame.evaluate(()=>{
    const s=ShiyinDirector.store.getState(),person=s.project.objects.find(item=>item.kind==='character');s.selectObject(person.id);
    return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{
      const selected=ShiyinDirector.runtime.captureImage();ShiyinDirector.store.getState().selectObject(null);
      requestAnimationFrame(()=>requestAnimationFrame(()=>resolve({selected,unselected:ShiyinDirector.runtime.captureImage()})));
    })));
  });
  assert.equal(cleanImages.selected,cleanImages.unselected,'导出的画面不能包含选中人物的坐标轴，取消选中后应保持相同');
  await frame.locator('[data-anchor]').first().getByRole('button',{name:'导出图片',exact:true}).click();
  await page.waitForFunction(()=>testOutputs.some(item=>item.kind==='image'));
  const anchorIds=await frame.evaluate(()=>ShiyinDirector.store.getState().project.director.anchors.map(item=>item.id));
  await frame.locator('[data-anchor]').first().getByRole('button',{name:'下移',exact:true}).click();
  assert.deepEqual(await frame.evaluate(()=>ShiyinDirector.store.getState().project.director.anchors.map(item=>item.id)),anchorIds.reverse());
  await frame.getByRole('button',{name:'按机位顺序生成运镜'}).click();
  await frame.waitForFunction(()=>ShiyinDirector.store.getState().project.director?.plans.length===2,undefined,{timeout:15000});
  const motion=await frame.evaluate(()=>structuredClone(ShiyinDirector.store.getState().project));
  assert.equal(motion.timeline.tracks.filter(item=>item.targetType==='camera').length,3);assert.deepEqual(motion.objects.find(item=>item.kind==='character'),initial.objects.find(item=>item.kind==='character'));
  await frame.getByRole('button',{name:'播放当前方案',exact:true}).click();
  await frame.waitForFunction(()=>ShiyinDirector.store.getState().timelineTime>0.05&&ShiyinDirector.store.getState().viewMode==='camera');
  await frame.evaluate(()=>ShiyinDirector.store.getState().setTimelinePlaying(false));
  await frame.locator('[data-plans] [data-plan-action="load"]').first().click();
  await frame.waitForFunction(()=>ShiyinDirector.store.getState().project.timeline.tracks.length===0&&!ShiyinDirector.busy);
  await frame.getByRole('tab',{name:'灯光',exact:true}).click();
  await frame.locator('[data-light="shadows"]').check();
  assert.equal(await frame.evaluate(()=>ShiyinDirector.store.getState().project.scene.directorLighting.shadows),true);
  await frame.locator('[data-light="sky"]').check();
  await frame.waitForTimeout(350);await mkdir(output,{recursive:true});await page.screenshot({path:resolve(output,'灯光与工作台.png')});
  assert.equal(await frame.evaluate(()=>ShiyinDirector.store.getState().project.scene.directorLighting.sky),true);
  assert.equal(await frame.evaluate(()=>ShiyinDirector.store.getState().project.scene.directorLighting.shadows),true);
  await frame.getByRole('tab',{name:'创作',exact:true}).click();
  await frame.locator('[data-file]').setInputFiles({name:'参考.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS2kAAAAASUVORK5CYII=','base64')});
  await frame.waitForFunction(()=>ShiyinDirector.store.getState().project.director.references?.length===1);
  await frame.locator('[data-instruction]').fill('保留人物，只把当前机位 FOV 改为 58。');
  const messageStart=await page.evaluate(()=>testMessages.length);
  await frame.getByRole('button',{name:'生成新方案',exact:true}).click();
  await frame.waitForFunction(()=>ShiyinDirector.store.getState().project.cameras[0].fov===58&&!ShiyinDirector.busy,undefined,{timeout:20000});
  assert.equal(await frame.evaluate(()=>ShiyinDirector.store.getState().viewMode),'camera','AI 镜头结果必须切换机位视角，不能只改数据而让画面看似没反应');
  assert.equal(aiRound,4);
  const messages=await page.evaluate(start=>testMessages.slice(start).filter(project=>project.cameras[0].fov===58),messageStart);
  assert.equal(messages.length,1,'预览草稿不应提前写回画布');assert.ok(messages[0].director.plans.some(item=>item.name==='AI 镜头测试'));
  await frame.getByRole('tab',{name:'创作',exact:true}).click();delayAi=true;
  const beforeCancel=await frame.evaluate(()=>JSON.stringify(ShiyinDirector.store.getState().project));
  await frame.getByRole('button',{name:'生成新方案',exact:true}).click();await frame.getByRole('button',{name:'取消生成',exact:true}).click();
  await frame.waitForFunction(()=>!ShiyinDirector.busy);
  assert.equal(await frame.evaluate(()=>JSON.stringify(ShiyinDirector.store.getState().project)),beforeCancel);
  delayAi=false;
  // 验证原生视频导出按钮经过真实 H.264 编码和父画布上传确认，包含亚秒级片段。
  await frame.evaluate(()=>{ShiyinDirector.store.getState().setTimelineDuration(0.3);if(!ShiyinDirector.store.getState().timelineOpen)ShiyinDirector.store.getState().toggleTimeline();});
  await frame.getByRole('button',{name:'导出视频到画布',exact:true}).click();
  await page.waitForFunction(()=>testOutputs.some(item=>item.kind==='video'),undefined,{timeout:20000}).catch(async error=>{
    console.log('视频导出诊断',await frame.evaluate(()=>({status:document.querySelector('[data-status]')?.textContent,native:document.querySelector('.timeline-export-error')?.textContent,
      exporting:ShiyinDirector.store.getState().timelineExporting,mp4:MediaRecorder.isTypeSupported('video/mp4')})),errors);throw error;
  });
  const video=await page.evaluate(()=>testOutputs.find(item=>item.kind==='video'));assert.equal(video.natural_w,1280);assert.equal(video.natural_h,720);
  const file=uploaded.get(video.url);assert.ok(file.buffer.length>500);assert.match(file.buffer.subarray(0,64).toString('latin1'),/ftyp/);
  const duration=await page.evaluate(async url=>{const video=document.createElement('video');video.src=url;await new Promise((resolve,reject)=>{video.onloadedmetadata=resolve;video.onerror=reject;});return video.duration;},video.url);
  assert.ok(Math.abs(duration-0.3)<0.035,`实际片长 ${duration} 应与 0.3 秒时间轴一致`);
  await writeFile(resolve(output,'导演台真实导出.mp4'),file.buffer);
  await page.screenshot({path:resolve(output,'视频回传完成.png')});
  const saved=await page.evaluate(()=>structuredClone(testNode.directorProject));assert.ok(saved.director.anchors.length===2);assert.ok(saved.director.plans.length>=3);
  // 重新建立 iframe，确认工程而非 UI 内存保留方案和锚点。
  await page.evaluate(()=>{director.close();director=Director3DNode.open(testNode,{uploadBlob:async()=>({}),onChange:()=>{}});});
  const reopened=await (await page.waitForSelector('iframe')).contentFrame();await reopened.waitForFunction(()=>window.ShiyinDirector?.runtime.ready);
  await reopened.waitForFunction(()=>ShiyinDirector.store.getState().project.director?.plans.length>=3);
  assert.equal(await reopened.evaluate(()=>ShiyinDirector.store.getState().project.director.anchors.length),2);
  await reopened.waitForFunction(()=>document.querySelector('[data-instruction]')?.value==='保留人物，只把当前机位 FOV 改为 58。');
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({screenshots:output,videoBytes:file.buffer.length,aiRequests:aiRound,plans:saved.director.plans.length,anchors:saved.director.anchors.length}));
});
