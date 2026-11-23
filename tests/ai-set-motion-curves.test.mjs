import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {chromium} from 'playwright';
import {freshProject,object,transaction,validate,sampleActor} from '../src/ai-set/core.mjs';
import {motionGeometry,motionColorIndices,motionColor,moveMotionHandle} from '../src/ai-set/motion-curves.mjs';

const root=resolve(import.meta.dirname,'..'),web=resolve(process.env.AI_SET_WEB_ROOT||resolve(root,'static')),out=resolve(root,'本地资料/产出/验证输出/ai-set/motion-curves');
test('曲线按弧长和速度采样、端点/循环兼容；创建顺序配色、控制柄和数据校验',()=>{
  const actor=object('person',[0,0,0]);actor.motion={...actor.motion,path:[[10,0,0]],curves:[[[0,0,8],[10,0,8]]],speed:2,start:1};
  const route=motionGeometry(actor);assert.ok(route.total>10);const middle=sampleActor(actor,1+route.total/4);assert.ok(Math.abs(middle.position[0]-5)<1e-8);assert.ok(Math.abs(middle.position[2]-6)<1e-8);assert.deepEqual(sampleActor(actor,.5).position,[0,0,0]);assert.deepEqual(sampleActor(actor,100).position,[10,0,0]);
  const looping={...actor,motion:{...actor.motion,loop:true}},leg=route.total/actor.motion.speed;
  const turn=sampleActor(looping,1+leg),back=sampleActor(looping,1+leg*1.5);
  assert.ok(Math.hypot(turn.position[0]-10,turn.position[2])<1e-8);
  assert.ok(Math.hypot(...back.position.map((v,i)=>v-middle.position[i]))<1e-8);
  assert.ok(Math.abs(Math.abs(back.rotation-middle.rotation)-180)<1e-8);
  assert.ok(Math.hypot(...sampleActor(looping,1+leg*2).position)<1e-8);
  const before=sampleActor(actor,2).position,after=sampleActor(actor,2.1).position;assert.ok(Math.abs(Math.hypot(...after.map((v,i)=>v-before[i]))-.2)<.002);
  const straight={...actor,motion:{...actor.motion,curves:undefined}};assert.deepEqual(sampleActor(straight,3).position,[4,0,0]);
  const shifted=moveMotionHandle(actor,{anchor:0},[12,0,1]);assert.deepEqual(shifted.curves[0][1],[12,0,9]);assert.deepEqual(actor.motion.path,[[10,0,0]]);
  let p=freshProject();const a=object('car',[0,0,0]),b=object('bench',[0,0,3]);a.id='a';b.id='b';p.objects=[a,b];p=transaction(p,[{type:'update',id:'b',changes:{motion:{...b.motion,path:[[5,0,3]]}}},{type:'update',id:'a',changes:{motion:{...a.motion,path:[[5,0,0]]}}}]);assert.equal(p.objects[1].motion.colorIndex,0);assert.equal(p.objects[0].motion.colorIndex,1);assert.equal(motionColor(0),'#454a50');assert.notEqual(motionColor(0),motionColor(1));assert.deepEqual([...motionColorIndices(JSON.parse(JSON.stringify(p)).objects)],[['a',1],['b',0]]);
  for(const curves of [[],[[[0,0,0]]],[[[NaN,0,0],[1,0,1]]]]){const bad=structuredClone(p);bad.objects[0].motion.curves=curves;assert.throws(()=>validate(bad));}const bad=structuredClone(p);bad.objects[0].motion.colorIndex=1.5;assert.throws(()=>validate(bad));
  for(const curves of [[],[[[0,0,0]]],[[[NaN,0,0],[0,0,0]]],[[[0,0,2001],[0,0,0]]]]){const bad=structuredClone(p);bad.objects[0].motion.curves=curves;assert.throws(()=>validate(bad));}
  const invalid=structuredClone(p);invalid.objects[0].motion.colorIndex=.5;assert.throws(()=>validate(invalid));

});

test('真实WebGL贝塞尔：选中隔离、控制柄/落点拖拽、撤销取消、曲线预演导出和保存重开',{timeout:150000},async t=>{
  await mkdir(out,{recursive:true});let p=freshProject();p.name='贝塞尔动线验收';p.world.enabled=false;p.events=[];p.script=[];p.duration=6;p.terrain.heights.fill(0);
  const car=object('car',[-5,0,-2]),person=object('person',[-5,0,4]);car.id='car';person.id='actor';car.motion.speed=2;p.objects=[car,person];p=transaction(p,[{type:'update',id:'actor',changes:{motion:{...person.motion,path:[[5,0,4]]}}},{type:'update',id:'car',changes:{motion:{...car.motion,path:[[5,0,-2]]}}}]);
  const server=createServer(async(req,res)=>{try{const path=new URL(req.url,'http://localhost').pathname;if(path.startsWith('/api/')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(path.includes('providers')?{providers:[]}:{versions:false,control:false}));return;}const file=resolve(web,decodeURIComponent(path.replace(/^\/static\//,'')));if(!path.startsWith('/static/')||!file.startsWith(web+'\\')&&!file.startsWith(web+'/'))throw Error('path');res.setHeader('Content-Type',{'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8'}[extname(file)]||'application/octet-stream');res.end(await readFile(file));}catch(error){res.writeHead(500);res.end(error.message);}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});t.after(()=>browser.close());const page=await browser.newPage({viewport:{width:1600,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(p=>{if(!localStorage.getItem('shiyin.ai-set.standalone.v1'))localStorage.setItem('shiyin.ai-set.standalone.v1',JSON.stringify(p));},p);await page.goto(`http://127.0.0.1:${server.address().port}/static/ai-set/index.html`);await page.waitForFunction(()=>window.AISet?.viewport);await page.locator('#ai-assistant-panel [data-action=toggle-assistant]').click();await page.evaluate(()=>{AISet.viewport.setView({position:[16,21,26],target:[0,0,1],fov:45});AISet.viewport.render();});
  async function screen(point){return page.evaluate(async point=>{const THREE=await import('/static/vendor/js/three-0.160.0.module.js'),v=AISet.viewport,r=v.renderer.domElement.getBoundingClientRect(),p=new THREE.Vector3(...point).project(v.camera);return {x:r.x+(p.x+1)*r.width/2,y:r.y+(1-p.y)*r.height/2};},point);}
  const first=await screen([-5,1,4]);await page.mouse.click(first.x,first.y);await page.waitForFunction(()=>AISet.viewport.selected==='actor');assert.equal(await page.evaluate(()=>AISet.viewport.motionPaths.routes.get('car').group.visible),false);assert.equal(await page.evaluate(()=>AISet.viewport.motionPaths.routes.get('actor').core.color.getHexString()),'454a50');
  await page.locator('[data-motion-select=car]').click();await page.waitForFunction(()=>AISet.viewport.motionPaths.editor.visible);assert.equal(await page.evaluate(()=>AISet.viewport.motionPaths.routes.get('actor').group.visible),false);assert.notEqual(await page.evaluate(()=>AISet.viewport.motionPaths.routes.get('car').core.color.getHexString()),'454a50');
  async function dragHandle(which,target,{finish=true}={}){const point=await page.evaluate(which=>AISet.viewport.motionPaths.editor.children.find(c=>c.userData.motionHandle&&Object.entries(which).every(([k,v])=>c.userData.motionHandle[k]===v)).position.toArray(),which),a=await screen(point),b=await screen(target);await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(b.x,b.y,{steps:10});if(finish)await page.mouse.up();}
  await dragHandle({segment:0,control:0},[-2,.1,2]);let saved=await page.evaluate(()=>structuredClone(AISet.project)),motion=saved.objects[0].motion;assert.ok(motion.curves);assert.ok(Math.abs(motion.curves[0][0][0]+2)<.05);assert.ok(Math.abs(motion.curves[0][0][2]-2)<.05);assert.deepEqual(saved.objects[0].position,car.position);assert.deepEqual(motion.path,[[5,0,-2]]);assert.deepEqual(saved.objects[1].motion,p.objects[1].motion);
  await page.keyboard.press('Control+z');assert.equal(await page.evaluate(()=>AISet.project.objects[0].motion.curves),undefined);await page.keyboard.press('Control+Shift+z');assert.deepEqual(await page.evaluate(()=>AISet.project.objects[0].motion.curves),motion.curves);
  await dragHandle({segment:0,control:1},[2,.1,-5],{finish:false});await page.keyboard.press('Escape');await page.mouse.up();assert.deepEqual(await page.evaluate(()=>AISet.project.objects[0].motion.curves),motion.curves);assert.equal(await page.evaluate(()=>AISet.viewport.motionPaths.editor.visible),true);
  await dragHandle({anchor:0},[6,.1,-1]);assert.ok(Math.abs(await page.evaluate(()=>AISet.project.objects[0].motion.path[0][0])-6)<.05);await page.keyboard.press('Control+z');assert.deepEqual(await page.evaluate(()=>AISet.project.objects[0].motion),motion);
  const geometry=motionGeometry(saved.objects[0]);assert.ok(geometry.total>10);assert.ok(saved.duration>=geometry.total/motion.speed);const times=[0,geometry.total/motion.speed*.25,geometry.total/motion.speed*.5,geometry.total/motion.speed];
  const frames=await page.evaluate(times=>AISet.viewport.capture({width:640,height:360,time:0,shot:false,video:async(canvas,render)=>times.map(time=>{render(time);return {time,position:AISet.viewport.meshes.get('car').position.toArray(),helpers:AISet.viewport.helpers.visible};})}),times);for(const f of frames){const expected=sampleActor(saved.objects[0],f.time).position;f.position.forEach((v,i)=>assert.ok(Math.abs(v-expected[i])<1e-7));assert.equal(f.helpers,false);}assert.deepEqual(frames.at(-1).position,[5,0,-2]);
  const clean=await page.evaluate(async()=>{const v=AISet.viewport;v.motionPaths.visible=true;const a=await v.capture({width:640,height:360,time:1,shot:false});v.motionPaths.visible=false;const b=await v.capture({width:640,height:360,time:1,shot:false});v.motionPaths.visible=true;return [(await a.arrayBuffer()).byteLength,(await b.arrayBuffer()).byteLength,await a.text()===await b.text()];});assert.equal(clean[2],true);
  const glb=Buffer.from(await page.evaluate(async()=>Array.from(new Uint8Array(await (await AISet.viewport.exportModel()).arrayBuffer()))));await writeFile(resolve(out,'曲线动线.glb'),glb);const jsonLength=glb.readUInt32LE(12),data=JSON.parse(glb.subarray(20,20+jsonLength).toString()),binOffset=28+jsonLength,node=data.nodes.findIndex(n=>n.name==='car'),animation=data.animations.find(a=>a.channels.some(c=>c.target.node===node)),channel=animation.channels.find(c=>c.target.node===node&&c.target.path==='translation'),sampler=animation.samplers[channel.sampler],accessor=data.accessors[sampler.output],view=data.bufferViews[accessor.bufferView],offset=binOffset+(view.byteOffset||0)+(accessor.byteOffset||0);for(const index of [15,30,Math.min(60,accessor.count-1)]){const expected=sampleActor(saved.objects[0],index/30).position;expected.forEach((v,i)=>assert.ok(Math.abs(glb.readFloatLE(offset+index*12+i*4)-v)<1e-5));}
  await page.waitForFunction(()=>document.querySelector('#saved').textContent==='已保存到本机');await page.reload();await page.waitForFunction(()=>window.AISet?.project.objects[0].motion.curves);assert.deepEqual(await page.evaluate(()=>AISet.project.objects),saved.objects);await page.locator('[data-motion-select=car]').click();await page.evaluate(()=>AISet.viewport.setView({position:[16,21,26],target:[0,0,1],fov:45}));await page.locator('[data-action=straighten-path]').click();assert.equal(await page.evaluate(()=>AISet.project.objects[0].motion.curves),undefined);await page.locator('header [data-action=undo]').click();assert.deepEqual(await page.evaluate(()=>AISet.project.objects[0].motion.curves),motion.curves);await page.screenshot({path:resolve(out,'贝塞尔控制柄.png')});assert.deepEqual(errors,[]);
  await page.locator('[data-motion-select=actor]').click();
  await page.locator('[data-field="motion.loop"]').check();
  const loop=await page.evaluate(()=>{
    const viewport=AISet.viewport,actor=AISet.project.objects.find(o=>o.id==='actor'),leg=10/actor.motion.speed;
    const samples=[leg*.5,leg,leg*1.5,leg*2].map(time=>{
      viewport.render(time);
      const mesh=viewport.meshes.get('actor');
      return [mesh.position.x,mesh.rotation.y];
    });
    return {duration:AISet.project.duration,leg,samples};
  });
  assert.ok(loop.duration>=2*loop.leg);
  [0,5,0,-5].forEach((x,i)=>assert.ok(Math.abs(loop.samples[i][0]-x)<1e-8));
  assert.ok(Math.abs(Math.abs(loop.samples[2][1]-loop.samples[0][1])-Math.PI)<1e-8);
  await page.waitForFunction(()=>document.querySelector('#saved').textContent==='已保存到本机');
  await page.reload();
  await page.waitForFunction(()=>window.AISet?.project.objects.find(o=>o.id==='actor').motion.loop);
  assert.equal(await page.evaluate(()=>AISet.project.duration),loop.duration);
  assert.deepEqual(errors,[]);
  await writeFile(resolve(out,process.env.AI_SET_WEB_ROOT?'安装版验收.json':'源码验收.json'),JSON.stringify({web,motion,frames,loop,colors:saved.objects.map(o=>o.motion.colorIndex),undoRedo:true,cancelProtected:true,cleanExport:true,glbSamplesChecked:true,reopened:true,errors},null,2));
});
