import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {chromium} from 'playwright';
import {catalog,freshProject,object} from '../src/ai-set/core.mjs';

const root=resolve(import.meta.dirname,'..'),web=resolve(process.env.AI_SET_WEB_ROOT||resolve(root,'static')),out=resolve(root,'本地资料/产出/验证输出/ai-set/motion-paths');
test('真实点击动线：绘制不漂移、精确落点、沿线抵达、人群不推偏、全局显隐与干净导出',{timeout:150000},async t=>{
  await mkdir(out,{recursive:true});
  const p=freshProject();p.name='人物精确动线验收';p.world.enabled=true;p.terrain.heights.fill(1.25);p.duration=2;
  const actor=object('person',[0,1.25,0]);actor.id='manual';actor.motion.start=.5;actor.motion.speed=3;actor.keyframes=[{time:0,value:{position:[6,1.25,6]}},{time:2,value:{position:[8,1.25,8]}}];
  const second=object('person',[-4,1.25,-4]);second.id='second';second.motion.path=[[-3,1.25,-4]];second.motion.start=10;
  const neighbor=object('person',[0,1.25,0]);neighbor.id='neighbor';p.objects=[actor,second,neighbor];p.events=[{id:'override',name:'旧事件',time:0,duration:2,action:'walk',actorId:'manual',target:[-10,1.25,0]}];
  const server=createServer(async(req,res)=>{try{
    const path=new URL(req.url,'http://localhost').pathname;
    if(path.startsWith('/api/')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(path.includes('providers')?{providers:[]}:{versions:false,control:false}));return;}
    const file=resolve(web,decodeURIComponent(path.replace(/^\/static\//,'')));if(!path.startsWith('/static/')||!file.startsWith(web+'\\')&&!file.startsWith(web+'/')){res.writeHead(404);res.end();return;}
    res.setHeader('Content-Type',{'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8'}[extname(file)]||'application/octet-stream');res.end(await readFile(file));
  }catch(e){res.writeHead(500);res.end(e.message);}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1600,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(p=>{if(!localStorage.getItem('shiyin.ai-set.standalone.v1'))localStorage.setItem('shiyin.ai-set.standalone.v1',JSON.stringify(p));},p);
  await page.goto(`http://127.0.0.1:${server.address().port}/static/ai-set/index.html`);await page.waitForFunction(()=>window.AISet?.viewport);
  await page.getByRole('button',{name:'角色',exact:true}).click();await page.locator('[data-select="manual"]').click();await page.evaluate(()=>AISet.viewport.setView({position:[14,18,22],target:[4,0,2],fov:45}));
  await page.locator('#timeline').fill('1.8');await page.locator('#timeline').dispatchEvent('input');await page.locator('[data-action="draw-path"]').click();
  assert.equal(await page.locator('#timeline').inputValue(),'0.5');
  const origin=await page.evaluate(()=>AISet.viewport.meshes.get('manual').position.toArray());assert.deepEqual(origin,actor.position);
  // 以同一相机投影世界点，再用真实鼠标点击；保留小数坐标且地形高度正确。
  async function clickWorld(position){
    const screen=await page.evaluate(async position=>{const THREE=await import('/static/vendor/js/three-0.160.0.module.js'),v=AISet.viewport,c=v.renderer.domElement.getBoundingClientRect();v.camera.updateMatrixWorld();const p=new THREE.Vector3(...position).project(v.camera);return {x:c.x+(p.x+1)*c.width/2,y:c.y+(1-p.y)*c.height/2};},position);
    await page.mouse.click(screen.x,screen.y);return screen;
  }
  const targets=[[2.137,1.25,.713],[4.317,1.25,3.193],[9.173,1.25,4.137]],screens=[];
  for(const [i,target]of targets.entries()){
    screens.push(await clickWorld(target));await page.waitForFunction(n=>AISet.project.objects[0].motion.path.length===n,i+1);
    assert.deepEqual(await page.evaluate(()=>AISet.viewport.meshes.get('manual').position.toArray()),origin);
    const actual=await page.evaluate(i=>AISet.project.objects[0].motion.path[i],i);for(let k=0;k<3;k++)assert.ok(Math.abs(actual[k]-target[k])<.035,`落点${i}坐标${k}: ${actual[k]} / ${target[k]}`);
  }
  const route=await page.evaluate(()=>{const r=AISet.viewport.motionPaths.routes.get('manual');return {routes:AISet.viewport.motionPaths.routes.size,meshes:r.group.children.length,color:r.core.color.getHexString(),opacity:r.glow.opacity};});
  assert.equal(route.routes,2);assert.ok(route.meshes>=3);assert.notEqual(route.color,'454a50');assert.equal(await page.evaluate(()=>AISet.viewport.motionPaths.routes.get('second').core.color.getHexString()),'454a50');
  await page.waitForFunction(opacity=>Math.abs(AISet.viewport.motionPaths.routes.get('manual').glow.opacity-opacity)>.015,route.opacity);
  await page.screenshot({path:resolve(out,'绘制路径与箭头.png')});
  // 切换模型只显示当前路线；全局开关不改作品，并可持久保存偏好。
  await page.keyboard.press('Escape');await page.locator('[data-select="second"]').click();
  assert.equal(await page.evaluate(()=>AISet.viewport.motionPaths.routes.get('manual').group.visible),false);assert.equal(await page.evaluate(()=>AISet.viewport.motionPaths.routes.get('second').group.visible),true);
  const before=await page.evaluate(()=>JSON.stringify(AISet.project));await page.locator('[data-action="toggle-paths"]').click();assert.equal(await page.evaluate(()=>AISet.viewport.motionPaths.root.visible),false);
  assert.equal(await page.evaluate(()=>JSON.stringify(AISet.project)),before);await page.locator('[data-action="toggle-paths"]').click();
  // 录制/截图始终干净，显隐偏好不改变导出像素。
  const captures=await page.evaluate(async()=>{const v=AISet.viewport;v.motionPaths.visible=true;const a=await v.capture({width:640,height:360,time:.5,shot:false});v.motionPaths.visible=false;const b=await v.capture({width:640,height:360,time:.5,shot:false});v.motionPaths.visible=true;v.render(.5);return [Array.from(new Uint8Array(await a.arrayBuffer())),Array.from(new Uint8Array(await b.arrayBuffer()))];});assert.deepEqual(captures[0],captures[1]);
  // 从开始时间实际播放，移动角色自动隐藏，尚未开始的角色仍显示；暂停恢复。
  await page.locator('[data-select="manual"]').click();await page.locator('#timeline').fill('0.5');await page.locator('#timeline').dispatchEvent('input');await page.locator('#play').click();
  await page.waitForFunction(()=>AISet.viewport.playing&&!AISet.viewport.motionPaths.routes.get('manual').group.visible);
  assert.equal(await page.evaluate(()=>AISet.viewport.motionPaths.routes.get('second').group.visible),false);
  await page.waitForFunction(()=>AISet.viewport.meshes.get('manual').position.x>.35);await page.screenshot({path:resolve(out,'移动时隐藏路径.png')});
  await page.locator('#play').click();await page.waitForFunction(()=>AISet.viewport.motionPaths.routes.get('manual').group.visible);
  const saved=await page.evaluate(()=>structuredClone(AISet.project));assert.ok(saved.duration>2,'自动延长片长以容纳完整走位');
  // 在多个采样点检查真实人物Mesh，验证手工路径不被旧事件/位置关键帧/自主生活覆盖。
  const samples=await page.evaluate(()=>{const v=AISet.viewport,o=AISet.project.objects[0],points=[o.position,...o.motion.path],lengths=points.slice(1).map((p,i)=>Math.hypot(...p.map((n,k)=>n-points[i][k])));let distance=0;return lengths.map((length,i)=>{const t=o.motion.start+(distance+length/2)/o.motion.speed;v.render(t);distance+=length;return {actual:v.meshes.get(o.id).position.toArray(),expected:points[i].map((n,k)=>(n+points[i+1][k])/2)};});});
  for(const sample of samples)for(let k=0;k<3;k++)assert.ok(Math.abs(sample.actual[k]-sample.expected[k])<1e-6);
  await page.locator('#timeline').fill(String(saved.duration));await page.locator('#timeline').dispatchEvent('input');await page.waitForFunction(()=>!AISet.viewport.playing);
  const endpoint=await page.evaluate(()=>AISet.viewport.meshes.get('manual').position.toArray());for(let k=0;k<3;k++)assert.ok(Math.abs(endpoint[k]-saved.objects[0].motion.path.at(-1)[k])<1e-6);
  // 撤销/重做，保存重开恢复路线和全局隐藏偏好。
  await page.locator('[data-action="undo"]').click();assert.equal(await page.evaluate(()=>AISet.project.objects[0].motion.path.length),2);await page.locator('[data-action="redo"]').click();assert.equal(await page.evaluate(()=>AISet.project.objects[0].motion.path.length),3);
  await page.locator('[data-action="toggle-paths"]').click();await page.waitForFunction(()=>document.querySelector('#saved').textContent==='已保存到本机');await page.reload();await page.waitForFunction(()=>window.AISet?.project.objects[0].motion.path.length===3);assert.equal(await page.locator('[data-action="toggle-paths"]').innerText(),'显示动线');assert.equal(await page.evaluate(()=>AISet.viewport.motionPaths.root.visible),false);
  assert.deepEqual(await page.evaluate(()=>AISet.project.objects),saved.objects);assert.deepEqual(errors,[]);
  await writeFile(resolve(out,process.env.AI_SET_WEB_ROOT?'安装版资源验收.json':'动线验收.json'),JSON.stringify({web,targets,screens,origin,endpoint,route,samples,cleanExportBytes:captures[0].length,persistence:true,errors},null,2));
});

test('全部模型动线：66类入口、旧工程、车辆建筑道路与真实GLB移动/动画导出',{timeout:180000},async t=>{
  await mkdir(out,{recursive:true});
  // 自带局部平移动画的内嵌三角形GLB，验证外层动线不与模型内部AnimationMixer争用。
  const binary=Buffer.alloc(68);[0,0,0,1,0,0,0,1,0,0,1,0,0,0,.2,0,0].forEach((v,i)=>binary.writeFloatLE(v,i*4));
  const spec={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],meshes:[{primitives:[{attributes:{POSITION:0}}]}],buffers:[{byteLength:68}],bufferViews:[{buffer:0,byteOffset:0,byteLength:36},{buffer:0,byteOffset:36,byteLength:8},{buffer:0,byteOffset:44,byteLength:24}],accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3',min:[0,0,0],max:[1,1,0]},{bufferView:1,componentType:5126,count:2,type:'SCALAR',min:[0],max:[1]},{bufferView:2,componentType:5126,count:2,type:'VEC3'}],animations:[{samplers:[{input:1,output:2}],channels:[{sampler:0,target:{node:0,path:'translation'}}]}]};
  let json=Buffer.from(JSON.stringify(spec));json=Buffer.concat([json,Buffer.alloc((4-json.length%4)%4,32)]);const model=Buffer.alloc(28+json.length+binary.length);model.writeUInt32LE(0x46546c67,0);model.writeUInt32LE(2,4);model.writeUInt32LE(model.length,8);model.writeUInt32LE(json.length,12);model.writeUInt32LE(0x4e4f534a,16);json.copy(model,20);model.writeUInt32LE(binary.length,20+json.length);model.writeUInt32LE(0x004e4942,24+json.length);binary.copy(model,28+json.length);
  const p=freshProject();p.name='全部模型绘制动线验收';p.duration=4;p.terrain.heights.fill(1.25);
  p.objects=Object.keys(catalog).map((kind,i)=>{const o=object(kind,[(i%8-4)*6,1.25,(Math.floor(i/8)-4)*6]);o.id=kind;o.rotation=37;if(kind!=='person')delete o.motion;if(kind==='model')o.assetUrl='/assets/motion-fixture.glb';if(kind==='road')o.path=[o.position.slice(),[o.position[0]+2,1.25,o.position[2]]];return o;});
  const car=p.objects.find(o=>o.id==='car');car.keyframes=[{time:0,value:{position:[60,1.25,60],rotation:57}},{time:4,value:{position:[80,1.25,80],rotation:57}}];p.objects.find(o=>o.id==='tree').locked=true;
  const server=createServer(async(req,res)=>{try{const path=new URL(req.url,'http://localhost').pathname;if(path==='/assets/motion-fixture.glb'){res.setHeader('Content-Type','model/gltf-binary');res.end(model);return;}if(path.startsWith('/api/')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(path.includes('providers')?{providers:[]}:{versions:false,control:false}));return;}const file=resolve(web,decodeURIComponent(path.replace(/^\/static\//,'')));if(!path.startsWith('/static/')||!file.startsWith(web+'\\')&&!file.startsWith(web+'/'))throw Error('path');res.setHeader('Content-Type',{'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8'}[extname(file)]||'application/octet-stream');res.end(await readFile(file));}catch(e){res.writeHead(500);res.end(e.message);}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});t.after(()=>browser.close());const page=await browser.newPage({viewport:{width:1600,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(p=>{if(!localStorage.getItem('shiyin.ai-set.standalone.v1'))localStorage.setItem('shiyin.ai-set.standalone.v1',JSON.stringify(p));},p);await page.goto(`http://127.0.0.1:${server.address().port}/static/ai-set/index.html`);await page.waitForFunction(()=>window.AISet?.viewport?.mixers.has('model'));
  await page.getByRole('button',{name:'场景',exact:true}).click();const checked=[];
  for(const o of p.objects.filter(o=>o.kind!=='person')){await page.locator(`[data-select="${o.id}"]`).click();assert.equal(await page.locator('[data-action="draw-path"]').count(),1,o.kind);assert.equal(await page.locator('[data-field="motion.pose"]').count(),0,o.kind);checked.push(o.kind);}
  await page.getByRole('button',{name:'角色',exact:true}).click();await page.locator('[data-select="person"]').click();assert.equal(await page.locator('[data-action="draw-path"]').count(),1);assert.equal(await page.locator('[data-field="motion.pose"]').count(),1);checked.push('person');assert.equal(checked.length,66);
  await page.getByRole('button',{name:'场景',exact:true}).click();await page.locator('[data-select="tree"]').click();await page.locator('[data-action="draw-path"]').click();assert.match(await page.locator('#status').innerText(),/锁定/);assert.equal(await page.evaluate(()=>AISet.viewport.tool),'select');
  const results=[];
  for(const id of ['car','house','road','model']){
    const original=p.objects.find(o=>o.id===id);await page.locator(`[data-select="${id}"]`).click();
    // 无motion旧对象能直接修改速度、开始时间、循环，再绘线。
    await page.locator('[data-field="motion.speed"]').fill('3');await page.locator('[data-field="motion.speed"]').press('Tab');await page.locator('[data-field="motion.start"]').fill('0.5');await page.locator('[data-field="motion.start"]').press('Tab');
    await page.locator('[data-field="motion.loop"]').check();assert.equal(await page.evaluate(id=>AISet.project.objects.find(o=>o.id===id).motion.loop,id),true);await page.locator('[data-field="motion.loop"]').uncheck();await page.locator('[data-action="draw-path"]').click();
    await page.evaluate(position=>AISet.viewport.setView({position:[position[0]+10,position[1]+14,position[2]+16],target:position,fov:45}),original.position);
    const target=[original.position[0]+2.137,1.25,original.position[2]+3.173];
    const screen=await page.evaluate(async target=>{const THREE=await import('/static/vendor/js/three-0.160.0.module.js'),v=AISet.viewport,c=v.renderer.domElement.getBoundingClientRect();v.camera.updateMatrixWorld();const p=new THREE.Vector3(...target).project(v.camera);return {x:c.x+(p.x+1)*c.width/2,y:c.y+(1-p.y)*c.height/2};},target);
    await page.mouse.click(screen.x,screen.y);await page.waitForFunction(id=>AISet.project.objects.find(o=>o.id===id).motion.path.length===1,id);assert.deepEqual(await page.evaluate(id=>AISet.viewport.meshes.get(id).position.toArray(),id),original.position);
    const actual=await page.evaluate(id=>AISet.project.objects.find(o=>o.id===id).motion.path[0],id);for(let k=0;k<3;k++)assert.ok(Math.abs(actual[k]-target[k])<.035,id+'精确落点');await page.keyboard.press('Escape');
    const sample=await page.evaluate(id=>{const v=AISet.viewport,o=AISet.project.objects.find(o=>o.id===id),end=o.motion.path[0],arrival=o.motion.start+Math.hypot(...end.map((n,i)=>n-o.position[i]))/o.motion.speed;v.render((o.motion.start+arrival)/2);const midpoint=v.meshes.get(id).position.toArray(),rotation=v.meshes.get(id).rotation.y*180/Math.PI;v.render(arrival+.01);return {id,midpoint,endpoint:v.meshes.get(id).position.toArray(),expectedMidpoint:o.position.map((n,k)=>(n+end[k])/2),expectedEnd:end,rotation,hasPath:v.motionPaths.routes.has(id),arrival};},id);
    for(let k=0;k<3;k++){assert.ok(Math.abs(sample.midpoint[k]-sample.expectedMidpoint[k])<1e-6);assert.ok(Math.abs(sample.endpoint[k]-sample.expectedEnd[k])<1e-6);}assert.ok(Math.abs(sample.rotation-(id==='car'?57:37))<1e-6);assert.equal(sample.hasPath,true);results.push(sample);
  }
  // 实际播放及capture用于视频的renderFrame沿用同一采样，辅助线不进入画面。
  await page.locator('#timeline').fill('0.5');await page.locator('#timeline').dispatchEvent('input');await page.locator('#play').click();await page.waitForFunction(()=>AISet.viewport.playing&&!AISet.viewport.motionPaths.routes.get('model').group.visible);await page.locator('#play').click();await page.waitForFunction(()=>AISet.viewport.motionPaths.routes.get('model').group.visible);
  const capture=await page.evaluate(async()=>{const v=AISet.viewport;return v.capture({width:640,height:360,time:1,shot:false,video:async(canvas,renderFrame)=>{renderFrame(1);return {position:v.meshes.get('model').position.toArray(),helpersHidden:!v.helpers.visible,canvasSize:[canvas.width,canvas.height]};}});});assert.equal(capture.helpersHidden,true);assert.deepEqual(capture.canvasSize,[640,360]);
  const glb=Buffer.from(await page.evaluate(async()=>Array.from(new Uint8Array(await (await AISet.viewport.exportModel()).arrayBuffer()))));assert.equal(glb.subarray(0,4).toString(),'glTF');await writeFile(resolve(out,'全模型动线.glb'),glb);
  const data=JSON.parse(glb.subarray(20,20+glb.readUInt32LE(12)).toString()),binOffset=28+glb.readUInt32LE(12);
  const values=index=>{const a=data.accessors[index],view=data.bufferViews[a.bufferView],offset=binOffset+(view.byteOffset||0)+(a.byteOffset||0),n=a.count*({SCALAR:1,VEC3:3,VEC4:4}[a.type]);return Array.from({length:n},(_,i)=>glb.readFloatLE(offset+i*4));};
  const exported=[];for(const result of results){const node=data.nodes.findIndex(n=>n.name===result.id),channels=data.animations.flatMap(a=>a.channels.filter(c=>c.target.node===node&&c.target.path==='translation').map(c=>a.samplers[c.sampler]));assert.equal(channels.length,1,result.id+'只导出一个位置轨道');const positions=values(channels[0].output);for(let k=0;k<3;k++)assert.ok(Math.abs(positions.at(-3+k)-result.expectedEnd[k])<1e-4,result.id+'GLB终点');exported.push(result.id);}
  await page.getByRole('button',{name:'拍摄',exact:true}).click();await page.locator('[data-action="add-shot"]').first().click();await page.locator('[data-shot-follow]').selectOption('model');assert.equal(await page.evaluate(()=>AISet.project.shots[0].follow),'model');
  await page.getByRole('button',{name:'场景',exact:true}).click();await page.locator('[data-select="model"]').click();await page.locator('[data-action="clear-path"]').click();assert.equal(await page.evaluate(()=>AISet.project.objects.find(o=>o.id==='model').motion.path.length),0);await page.locator('header [data-action="undo"]').click();assert.equal(await page.evaluate(()=>AISet.project.objects.find(o=>o.id==='model').motion.path.length),1);
  await page.waitForFunction(()=>document.querySelector('#saved').textContent==='已保存到本机');await page.reload();await page.waitForFunction(()=>window.AISet?.viewport?.mixers.has('model'));assert.equal(await page.evaluate(()=>AISet.project.objects.filter(o=>o.motion?.path.length).length),4);await page.getByRole('button',{name:'场景',exact:true}).click();await page.locator('[data-select="car"]').click();await page.screenshot({path:resolve(out,'全模型动线.png')});assert.deepEqual(errors,[]);
  await writeFile(resolve(out,process.env.AI_SET_WEB_ROOT?'安装版全模型动线验收.json':'全模型动线验收.json'),JSON.stringify({web,checked,results,animatedGLBLoaded:true,exported,capture,reopened:true,errors},null,2));
});
