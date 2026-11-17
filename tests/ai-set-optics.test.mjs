import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright';
import {freshProject,object,clone,sampleShot,validate} from '../src/ai-set/core.mjs';
import {putCameraKey,cameraKeys} from '../src/ai-set/camera-track.mjs';
import {focalToFov} from '../src/ai-set/camera-optics.mjs';

const root=resolve(import.meta.dirname,'..'),web=resolve(process.env.AI_SET_WEB_ROOT||resolve(root,'static')),out=resolve(root,'本地资料/产出/验证输出/ai-set/optics');
const view={position:[0,1.5,6],target:[0,1.5,0],fov:focalToFov(50)};
test('真实点选对焦：单击拾取模型、空白/拖动不误选、取消、自动K目标切换和重开',{timeout:90000},async t=>{
  await mkdir(out,{recursive:true});
  const server=createServer(async(req,res)=>{try{const path=new URL(req.url,'http://localhost').pathname;if(path.startsWith('/api/')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(path.includes('providers')?{providers:[]}:{versions:false,control:false}));return;}const file=resolve(web,decodeURIComponent(path.replace(/^\/static\//,'')));if(!path.startsWith('/static/')||!file.startsWith(web+'\\')&&!file.startsWith(web+'/'))throw Error('path');res.setHeader('Content-Type',{'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8'}[extname(file)]||'application/octet-stream');res.end(await readFile(file));}catch(e){res.writeHead(500);res.end(e.message);}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});t.after(()=>browser.close());const page=await browser.newPage({viewport:{width:1600,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  const p=freshProject();p.duration=4;p.world.enabled=false;p.script=[];p.events=[];const a=object('person',[-.8,0,0]),b=object('person',[.8,0,-3]);a.id='near';a.name='近景';a.locked=true;b.id='far';b.name='远景';p.objects=[a,b];const v={position:[0,1.5,8],target:[0,1.5,0],fov:45};p.shots=[{id:'pick',name:'点选换焦',duration:4,from:clone(v),to:clone(v)}];
  await page.addInitScript(p=>{if(!localStorage.getItem('shiyin.ai-set.standalone.v1'))localStorage.setItem('shiyin.ai-set.standalone.v1',JSON.stringify(p));},p);await page.goto(`http://127.0.0.1:${server.address().port}/static/ai-set/index.html`);await page.waitForFunction(()=>window.AISet?.viewport);await page.locator('[data-action="camera-edit"]').click();await page.locator('[data-camera-section="lens"]>summary').click();await page.locator('[data-camera-section="transform"]>summary').click();
  const tool=page.locator('[data-camera-focus-pick]'),canvas=page.locator('#viewport canvas');
  async function target(id){return page.evaluate(id=>{const vp=AISet.viewport,g=vp.meshes.get(id),point=g.position.clone();point.y+=1;point.project(vp.camera);const r=vp.renderer.domElement.getBoundingClientRect();return {x:r.x+(point.x+1)*r.width/2,y:r.y+(1-point.y)*r.height/2};},id);}
  const original=await page.evaluate(()=>AISet.viewport.view());await tool.click();assert.equal(await tool.getAttribute('aria-pressed'),'true');assert.equal(await canvas.evaluate(e=>getComputedStyle(e).cursor),'crosshair');
  const r=await canvas.boundingBox();await page.mouse.click(r.x+20,r.y+r.height*.5);assert.equal(await tool.getAttribute('aria-pressed'),'true');assert.equal(await page.evaluate(()=>AISet.viewport.view().focusTarget),undefined);assert.match(await page.locator('#status').innerText(),/未点中模型/);
  const position=await target('far');await page.mouse.move(position.x,position.y);await page.mouse.down();await page.mouse.move(position.x+40,position.y,{steps:4});await page.mouse.up();assert.equal(await tool.getAttribute('aria-pressed'),'true');assert.deepEqual(await page.evaluate(()=>AISet.project.objects.map(o=>o.position)),p.objects.map(o=>o.position));
  await page.keyboard.press('Escape');assert.equal(await tool.getAttribute('aria-pressed'),'false');await tool.click();await tool.click();assert.equal(await tool.getAttribute('aria-pressed'),'false');
  await tool.click();await page.locator('[data-action="play"]').click();await page.waitForFunction(()=>!AISet.viewport.focusPicking);await page.locator('[data-action="play"]').click();await page.locator('#camera-current-frame').fill('0');await page.locator('#camera-current-frame').press('Enter');
  await tool.click();await page.locator('#camera-current-frame').fill('15');await page.locator('#camera-current-frame').press('Enter');assert.equal(await tool.getAttribute('aria-pressed'),'false');await page.locator('#camera-current-frame').fill('0');await page.locator('#camera-current-frame').press('Enter');
  await tool.click();const near=await target('near');await page.mouse.click(near.x,near.y);assert.equal(await tool.getAttribute('aria-pressed'),'false');assert.equal(await page.locator('#camera-focus-target').inputValue(),'near');assert.equal(await page.locator('#camera-dof').isChecked(),true);assert.ok(await page.locator('#camera-key-panel').isVisible());
  const picked=await page.evaluate(()=>AISet.viewport.view());assert.deepEqual(picked.position,original.position);assert.deepEqual(picked.target,original.target);assert.equal(picked.focusDistance,8);assert.equal(await page.evaluate(()=>AISet.project.shots[0].keys),undefined,'未开自动K时只改变当前焦点');
  await canvas.focus();await page.keyboard.press('k');assert.equal(await page.evaluate(()=>AISet.project.shots[0].keys[0].value.focusTarget),'near');
  await page.locator('#camera-current-frame').fill('30');await page.locator('#camera-current-frame').press('Enter');await page.locator('#camera-auto-key').check();await tool.click();const far=await target('far');await page.mouse.click(far.x,far.y);const keys=await page.evaluate(()=>AISet.project.shots[0].keys);assert.deepEqual(keys.map(k=>[k.time,k.value.focusTarget]),[[0,'near'],[1,'far']]);assert.equal(keys[1].value.focusDistance,11);assert.deepEqual(await page.evaluate(()=>AISet.project.objects.map(o=>o.position)),p.objects.map(o=>o.position));
  await tool.click();await page.locator('#camera-current-frame').fill('60');await page.locator('#camera-current-frame').press('Enter');assert.equal(await tool.getAttribute('aria-pressed'),'false','定位时间后取消点选');await tool.click();await page.locator('[data-action="play"]').click();await page.waitForFunction(()=>AISet.viewport.container.dataset.focusPicking==='false');await page.locator('[data-action="play"]').click();
  await page.waitForFunction(()=>document.querySelector('#saved').textContent==='已保存到本机');await page.reload();await page.waitForFunction(()=>window.AISet?.project.shots[0]?.keys?.length===2);await page.locator('[data-action="camera-edit"]').click();await page.locator('[data-camera-section="lens"]>summary').click();await page.locator('[data-camera-section="transform"]>summary').click();assert.equal(await tool.getAttribute('aria-pressed'),'false');assert.deepEqual(await page.evaluate(()=>AISet.project.shots[0].keys),keys);await page.waitForFunction(()=>AISet.viewport.view().focusTarget==='near'&&document.querySelector('#camera-focus-target').value==='near');assert.equal(await page.evaluate(()=>AISet.viewport.resolvedFocusDistance),8);assert.deepEqual(errors,[]);await tool.scrollIntoViewIfNeeded();await page.screenshot({path:resolve(out,'画面点选对焦.png')});
  await writeFile(resolve(out,process.env.AI_SET_WEB_ROOT?'安装版点选验收.json':'点选验收.json'),JSON.stringify({web,keys,blankAndDragProtected:true,cancelled:true,compositionPreserved:true,autoKey:true,reopened:true,errors},null,2));
});
test('光学关键帧兼容旧工程，数值插值、开关与跟焦对象离散切换，非法参数拒绝',()=>{
  const p=freshProject();p.duration=2;
  const end={...clone(view),dof:true,aperture:1.4,focusDistance:3,focusTarget:'actor'};
  p.shots=[putCameraKey(putCameraKey({id:'s',name:'s',duration:2,from:clone(view),to:clone(view)},0,view,'linear'),2,end)];
  validate(p);const middle=sampleShot(p,1).view;assert.equal(middle.dof,false);assert.equal(middle.focusTarget,'');assert.ok(Math.abs(middle.aperture-2.1)<1e-8);assert.equal(middle.focusDistance,6.5);assert.deepEqual(sampleShot(p,2).view,end);
  const start={...clone(end),focusTarget:'first',focusDistance:7};p.shots[0]=putCameraKey(p.shots[0],0,start,'linear');assert.equal(sampleShot(p,1).view.focusTarget,'first');assert.equal(sampleShot(p,1).view.focusDistance,5);
  for(const [k,n]of [['aperture',0],['focusDistance',NaN],['dof',1],['focusTarget',4]]){const invalid=clone(p);invalid.shots[0].keys[0].value[k]=n;assert.throws(()=>validate(invalid));}
  for(const mm of [8,200,600,1200]){p.shots[0].keys[0].value.fov=focalToFov(mm);validate(p);}
  assert.equal(cameraKeys({from:view,to:{...clone(view),dof:true},duration:2}).length,2,'仅光学变化也产生兼容端点');
});

test('真实WebGL：摄影机光圈/焦段交互、物理景深、动画跟焦、全属性K帧与PNG/MP4',{timeout:180000},async t=>{
  await mkdir(out,{recursive:true});
  const server=createServer(async(req,res)=>{try{const path=new URL(req.url,'http://localhost').pathname;if(path.startsWith('/api/')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(path.includes('providers')?{providers:[]}:{versions:false,control:false}));return;}const file=resolve(web,decodeURIComponent(path.replace(/^\/static\//,'')));if(!path.startsWith('/static/')||!file.startsWith(web+'\\')&&!file.startsWith(web+'/'))throw Error('path');res.setHeader('Content-Type',{'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8'}[extname(file)]||'application/octet-stream');res.end(await readFile(file));}catch(e){res.writeHead(500);res.end(e.message);}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});t.after(()=>browser.close());const page=await browser.newPage({viewport:{width:1600,height:1000},acceptDownloads:true}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text());});
  const p=freshProject();p.duration=1;p.environment.whitebox=false;p.world.enabled=false;p.script=[];p.events=[];
  for(let i=-14;i<=14;i++){const o=object('wall',[i*.35,0,-8],{width:.35,height:4,depth:.2});o.color=i%2?'#111111':'#ffffff';p.objects.push(o);}
  const actor=object('person',[0,0,0]);actor.id='actor';actor.name='跟焦角色';actor.motion.path=[[0,0,2]];actor.motion.speed=2;p.objects.push(actor);
  p.shots=[{id:'lens',name:'光学验收',duration:1,from:clone(view),to:clone(view)}];
  await page.addInitScript(p=>{if(!localStorage.getItem('shiyin.ai-set.standalone.v1'))localStorage.setItem('shiyin.ai-set.standalone.v1',JSON.stringify(p));},p);
  await page.goto(`http://127.0.0.1:${server.address().port}/static/ai-set/index.html`);await page.waitForFunction(()=>window.AISet?.viewport);
  await page.locator('[data-action="camera-edit"]').click();await page.locator('[data-camera-section="lens"]>summary').click();await page.locator('[data-camera-section="transform"]>summary').click();assert.equal(await page.locator('[data-action="camera"]').innerText(),'摄影机视角');assert.equal(await page.locator('#camera-dof').isVisible(),true);
  const field=k=>page.locator(`[data-camera-field="${k}"]`),preset=k=>page.locator(`[data-camera-preset="${k}"]`);
  await preset('focal').selectOption('200');assert.ok(Math.abs(await page.evaluate(()=>AISet.viewport.camera.fov)-focalToFov(200))<1e-8);
  await field('focal').fill('600');await field('focal').press('Enter');assert.equal(await preset('focal').inputValue(),'600');
  await field('focal').fill('73');await page.locator('#camera-key-panel h3').first().click();assert.equal(await preset('focal').inputValue(),'');assert.ok(Math.abs(await page.evaluate(()=>AISet.viewport.camera.fov)-focalToFov(73))<1e-8);
  await preset('focal').selectOption('50');await page.locator('#camera-dof').check();await preset('aperture').selectOption('1.4');
  await field('aperture').fill('0.9');await field('aperture').press('Enter');assert.equal(await page.evaluate(()=>AISet.viewport.view().aperture),.9);
  await field('aperture').fill('0.7');await page.locator('#camera-key-panel h3').first().click();assert.equal(await page.evaluate(()=>AISet.viewport.view().aperture),.7);
  await field('focusDistance').fill('6');await field('focusDistance').press('Enter');
  // 在同一光学状态下对比背景条纹高频能量；也校验离屏颜色没有整体变暗。
  const pixels=await page.evaluate(()=>{
    const vp=AISet.viewport,c=vp.renderer.domElement,v=vp.view();
    function measure(dof){vp.setView({...v,dof});vp.render();const canvas=document.createElement('canvas');canvas.width=c.width;canvas.height=c.height;const ctx=canvas.getContext('2d');ctx.drawImage(c,0,0);const {data,width,height}=ctx.getImageData(0,0,c.width,c.height);let edge=0,mean=0,n=0;for(let y=Math.floor(height*.15);y<height*.38;y++)for(let x=Math.floor(width*.1);x<width*.9;x++){const i=(y*width+x)*4;edge+=(data[i]-data[i-4])**2;mean+=data[i];n++;}return {edge:edge/n,mean:mean/n,url:canvas.toDataURL()};}
    const sharp=measure(false),blur=measure(true);return {sharp,blur};
  });
  for(const [name,values]of Object.entries(pixels))await writeFile(resolve(out,`${name}.png`),Buffer.from(values.url.split(',')[1],'base64'));
  assert.ok(pixels.blur.edge<pixels.sharp.edge*.85,JSON.stringify({sharp:pixels.sharp.edge,blur:pixels.blur.edge}));assert.ok(Math.abs(pixels.blur.mean-pixels.sharp.mean)<12,'景深保持亮度');
  await page.locator('#camera-focus-target').selectOption('actor');await page.locator('[data-camera-record]').click();
  const first=await page.evaluate(()=>AISet.project.shots[0].keys[0].value);for(const key of ['dof','aperture','focusDistance','focusTarget'])assert.ok(Object.hasOwn(first,key));assert.equal(first.focusTarget,'actor');assert.equal(first.dof,true);
  const distances=[];for(const f of [0,15,30]){await page.locator('#camera-current-frame').fill(String(f));await page.locator('#camera-current-frame').press('Enter');distances.push(await page.evaluate(()=>{const vp=AISet.viewport,g=vp.meshes.get('actor');return {distance:vp.resolvedFocusDistance,z:g.position.z,target:vp.view().target};}));}
  for(const d of distances){assert.ok(Math.abs(d.distance-(6-d.z))<.001);assert.deepEqual(d.target,view.target);}assert.ok(distances[0].distance-distances[2].distance>1.9);
  const visibility=await page.evaluate(()=>{const vp=AISet.viewport,before=vp.view(),focus=vp.resolvedFocusDistance;vp.setView({...before,target:[100,1.5,6]});vp.render();const outside=vp.resolvedFocusDistance;vp.setView({...before,focusTarget:'missing-model'});vp.render();const missing=vp.resolvedFocusDistance;vp.setView(before);vp.render();return {focus,outside,missing};});assert.equal(visibility.outside,visibility.focus);assert.ok(Number.isFinite(visibility.missing));
  const trackingEdges=await page.evaluate(()=>{
    const vp=AISet.viewport,g=vp.meshes.get('actor'),before=vp.view();
    g.position.z=1.25;vp.draw();const actualMeshFocus=vp.resolvedFocusDistance;
    vp.setView({...before,target:[100,1.5,6]});vp.camera.lookAt(vp.target);vp.draw();const offscreen=vp.resolvedFocusDistance;
    vp.setView(before);g.visible=false;vp.draw();const hidden=vp.resolvedFocusDistance;
    vp.setView({...before,focusTarget:'deleted-target'});vp.draw();const missing=vp.resolvedFocusDistance;
    vp.setView(before);vp.render();return {actualMeshFocus,offscreen,hidden,missing};
  });
  assert.ok(Math.abs(trackingEdges.actualMeshFocus-4.75)<.001);assert.equal(trackingEdges.offscreen,trackingEdges.actualMeshFocus);assert.equal(trackingEdges.hidden,trackingEdges.offscreen);assert.ok(Number.isFinite(trackingEdges.missing));
  await page.locator('#camera-auto-key').check();await field('focusDistance').fill('2');await field('focusDistance').press('Enter');await preset('aperture').selectOption('8');await preset('focal').selectOption('85');
  const last=await page.evaluate(()=>AISet.project.shots[0].keys.at(-1));assert.equal(last.time,1);assert.equal(last.value.focusTarget,'');assert.equal(last.value.focusDistance,2);assert.equal(last.value.aperture,8);assert.ok(Math.abs(last.value.fov-focalToFov(85))<1e-8);
  await field('aperture').fill('0');await field('aperture').press('Enter');assert.equal(await page.evaluate(()=>AISet.viewport.view().aperture),8);assert.match(await page.locator('#status').innerText(),/光圈范围/);
  await page.locator('#camera-current-frame').fill('15');await page.locator('#camera-current-frame').press('Enter');const middle=await page.evaluate(()=>AISet.viewport.view());assert.ok(Math.abs(middle.aperture-4.35)<1e-8);assert.equal(middle.focusTarget,'actor');
  await page.locator('[data-action="camera"]').click();await page.keyboard.press('Escape');assert.equal(await page.locator('[data-action="camera"]').innerText(),'世界视角');await page.locator('[data-action="camera-edit"]').click();await page.locator('[data-camera-section="lens"]>summary').click();await page.locator('[data-camera-section="transform"]>summary').click();
  await page.evaluate(()=>{window.opticalExport=[];const draw=AISet.viewport.draw.bind(AISet.viewport);AISet.viewport.draw=()=>{draw();if(AISet.viewport.exporting)opticalExport.push({time:AISet.viewport.time,view:AISet.viewport.view(),focus:AISet.viewport.depthOfField?.material.uniforms.focus.value});};});
  const png=await page.evaluate(async()=>{const blob=await AISet.viewport.capture({width:640,height:360,time:.5,shot:true});return [...new Uint8Array(await blob.arrayBuffer())];});await writeFile(resolve(out,'景深导出.png'),Buffer.from(png));
  const download=page.waitForEvent('download');await page.locator('[data-action="export-video"]').click();const video=await download,mp4=resolve(out,'景深跟焦.mp4');await video.saveAs(mp4);execFileSync('ffmpeg',['-v','error','-i',mp4,'-f','null','-']);
  const samples=await page.evaluate(()=>opticalExport);assert.ok(samples.length>=31);assert.ok(samples.every(s=>s.view.dof&&Number.isFinite(s.focus)));assert.ok(samples.some(s=>s.view.aperture>1&&s.view.aperture<7));
  const saved=await page.evaluate(()=>structuredClone(AISet.project));await page.waitForFunction(()=>document.querySelector('#saved').textContent==='已保存到本机');await page.reload();await page.waitForFunction(()=>window.AISet?.project.shots[0]?.keys?.length===2);assert.deepEqual(await page.evaluate(()=>AISet.project.shots),saved.shots);
  await page.locator('[data-action="camera-edit"]').click();await page.locator('[data-camera-section="lens"]>summary').click();await page.locator('[data-camera-section="transform"]>summary').click();await page.locator('#camera-key-panel h3').first().scrollIntoViewIfNeeded();await page.screenshot({path:resolve(out,'摄影机光学面板.png')});assert.deepEqual(errors,[]);
  await writeFile(resolve(out,process.env.AI_SET_WEB_ROOT?'安装版验收.json':'专项验收.json'),JSON.stringify({web,sharpness:{sharp:pixels.sharp.edge,blur:pixels.blur.edge},distances,trackingEdges,saved,samples,errors},null,2));
});
