import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {chromium} from 'playwright';
import {freshProject,object} from '../src/ai-set/core.mjs';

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
  assert.equal(route.routes,2);assert.ok(route.meshes>6);assert.equal(route.color,'454a50');
  await page.waitForFunction(opacity=>Math.abs(AISet.viewport.motionPaths.routes.get('manual').glow.opacity-opacity)>.015,route.opacity);
  await page.screenshot({path:resolve(out,'绘制路径与箭头.png')});
  // 切走角色选择也保留全部路径；全局开关不改作品，并可持久保存偏好。
  await page.keyboard.press('Escape');await page.locator('[data-select="second"]').click();
  const before=await page.evaluate(()=>JSON.stringify(AISet.project));await page.locator('[data-action="toggle-paths"]').click();assert.equal(await page.evaluate(()=>AISet.viewport.motionPaths.root.visible),false);
  assert.equal(await page.evaluate(()=>JSON.stringify(AISet.project)),before);await page.locator('[data-action="toggle-paths"]').click();
  // 录制/截图始终干净，显隐偏好不改变导出像素。
  const captures=await page.evaluate(async()=>{const v=AISet.viewport;v.motionPaths.visible=true;const a=await v.capture({width:640,height:360,time:.5,shot:false});v.motionPaths.visible=false;const b=await v.capture({width:640,height:360,time:.5,shot:false});v.motionPaths.visible=true;v.render(.5);return [Array.from(new Uint8Array(await a.arrayBuffer())),Array.from(new Uint8Array(await b.arrayBuffer()))];});assert.deepEqual(captures[0],captures[1]);
  // 从开始时间实际播放，移动角色自动隐藏，尚未开始的角色仍显示；暂停恢复。
  await page.locator('#timeline').fill('0.5');await page.locator('#timeline').dispatchEvent('input');await page.locator('#play').click();
  await page.waitForFunction(()=>AISet.viewport.playing&&!AISet.viewport.motionPaths.routes.get('manual').group.visible);
  assert.equal(await page.evaluate(()=>AISet.viewport.motionPaths.routes.get('second').group.visible),true);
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
