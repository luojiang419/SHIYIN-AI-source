import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {chromium} from 'playwright';
import {freshProject,object,clone} from '../src/ai-set/core.mjs';
const root=resolve(import.meta.dirname,'..'),web=resolve(process.env.AI_SET_WEB_ROOT||resolve(root,'static')),out=resolve(root,'本地资料/产出/验证输出/ai-set/reference-view');
test('视角预演、参考名称、实时改色/白模及自由俯仰',{timeout:180000},async t=>{
 await mkdir(out,{recursive:true});const p=freshProject();p.name='参考标记与世界预演验收';p.duration=4;p.environment.fog=0;const a=object('person',[0,0,0]);a.id='a';a.name='A';a.motion.path=[[4,0,0]];a.motion.speed=1;const b=object('person',[-3,0,0]);b.id='b';b.name='B';const tree=object('tree',[5,0,0]);tree.id='tree';const m1=object('model',[0,0,-4]);m1.id='m1';m1.assetUrl='/assets/triangle.glb';const m2=clone(m1);m2.id='m2';m2.position=[-3,0,-4];p.objects=[a,b,tree,m1,m2];
 const from={position:[0,3,9],target:[0,1,0],fov:45},to={position:[-4,5,6],target:[0,1,0],fov:52};p.shots=[{id:'cam',name:'运动摄影机',duration:4,from,to,keys:[{time:0,value:clone(from)},{time:4,value:clone(to)}]}];
 const raw=Buffer.alloc(36);[0,0,0,1,0,0,0,1,0].forEach((v,i)=>raw.writeFloatLE(v,i*4));let json=Buffer.from(JSON.stringify({asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],meshes:[{primitives:[{attributes:{POSITION:0}}]}],buffers:[{byteLength:36}],bufferViews:[{buffer:0,byteLength:36}],accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3',min:[0,0,0],max:[1,1,0]}]}));json=Buffer.concat([json,Buffer.alloc((4-json.length%4)%4,32)]);const glb=Buffer.alloc(28+json.length+36);glb.writeUInt32LE(0x46546c67);glb.writeUInt32LE(2,4);glb.writeUInt32LE(glb.length,8);glb.writeUInt32LE(json.length,12);glb.writeUInt32LE(0x4e4f534a,16);json.copy(glb,20);glb.writeUInt32LE(36,20+json.length);glb.writeUInt32LE(0x004e4942,24+json.length);raw.copy(glb,28+json.length);
 const server=createServer(async(req,res)=>{try{const path=new URL(req.url,'http://localhost').pathname;if(path==='/assets/triangle.glb'){res.setHeader('Content-Type','model/gltf-binary');res.end(glb);return;}if(path.startsWith('/api/')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(path.includes('providers')?{providers:[]}:{versions:false,control:false}));return;}const f=resolve(web,decodeURIComponent(path.replace(/^\/static\//,'')));if(!path.startsWith('/static/')||!f.startsWith(web+'\\')&&!f.startsWith(web+'/'))throw Error('path');res.setHeader('Content-Type',{'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8'}[extname(f)]||'application/octet-stream');res.end(await readFile(f));}catch(e){res.writeHead(500);res.end(e.message);}});await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});t.after(()=>browser.close());const page=await browser.newPage({viewport:{width:1600,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.addInitScript(p=>{if(!localStorage.getItem('shiyin.ai-set.standalone.v1'))localStorage.setItem('shiyin.ai-set.standalone.v1',JSON.stringify(p));},p);await page.goto(`http://127.0.0.1:${server.address().port}/static/ai-set/index.html`);await page.waitForFunction(()=>window.AISet?.viewport.assetCache.size===1);
 const world={position:[11,9,17],target:[1,1,0],fov:45},view=()=>page.evaluate(()=>AISet.viewport.view());await page.evaluate(v=>AISet.viewport.setView(v),world);await page.locator('#play').click();await page.waitForFunction(()=>+document.querySelector('#timeline').value>.15);assert.deepEqual(await view(),world);assert.equal(await page.locator('[data-action="camera"]').innerText(),'世界视角');await page.locator('#play').click();const canvas=page.locator('#viewport canvas');await canvas.focus();await page.keyboard.press('Space');await page.waitForFunction(()=>AISet.viewport.playing);assert.deepEqual(await view(),world);await page.locator('[data-action="camera"]').click();await page.waitForFunction(()=>AISet.viewport.camera.position.x<1&&AISet.viewport.camera.position.x>-5);assert.notDeepEqual(await view(),world);await page.keyboard.press('Escape');assert.deepEqual(await view(),world);await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));assert.deepEqual(await view(),world);assert.equal(await page.evaluate(()=>AISet.viewport.playing),false);await page.locator('#timeline').fill('1');await page.locator('#timeline').dispatchEvent('input');assert.deepEqual(await view(),world);
 await page.getByRole('button',{name:'角色',exact:true}).click();await page.locator('[data-select="a"]').click();await page.locator('[data-field="showName"]').check();await page.locator('[data-field="name"]').fill('主角A');await page.locator('[data-field="name"]').press('Tab');assert.equal(await page.evaluate(()=>AISet.viewport.nameLabels.items.get('a').sprite.userData.labelText),'主角A');const label=await page.evaluate(async()=>{const THREE=await import('/static/vendor/js/three-0.160.0.module.js'),v=AISet.viewport;v.render(2);const model=v.meshes.get('a'),sprite=v.nameLabels.items.get('a').sprite,box=new THREE.Box3().setFromObject(model);return {x:sprite.position.x,modelX:model.position.x,y:sprite.position.y,top:box.max.y,visible:sprite.visible};});assert.ok(Math.abs(label.x-label.modelX)<.01);assert.ok(label.y>label.top);assert.equal(label.visible,true);
 await page.evaluate(()=>AISet.viewport.setView({position:[7,6,10],target:[1,1,0],fov:45}));const captures=await page.evaluate(async()=>{const v=AISet.viewport;v.nameLabels.root.visible=true;const a=await v.capture({width:640,height:360,time:1,shot:false});v.nameLabels.root.visible=false;const b=await v.capture({width:640,height:360,time:1,shot:false});v.nameLabels.root.visible=true;return [Array.from(new Uint8Array(await a.arrayBuffer())),Array.from(new Uint8Array(await b.arrayBuffer()))];});assert.notDeepEqual(captures[0],captures[1],'名称卡片确实进入参考PNG');await writeFile(resolve(out,'名称参考图.png'),Buffer.from(captures[0]));const videoLabel=await page.evaluate(async()=>AISet.viewport.capture({width:640,height:360,time:1,shot:false,video:async(c,renderFrame)=>{renderFrame(2);return !AISet.viewport.helpers.visible&&AISet.viewport.nameLabels.root.visible&&AISet.viewport.nameLabels.items.get('a').sprite.visible;}}));assert.equal(videoLabel,true);
 const allActorNames=page.locator('#show-actor-names'),nameEditor=page.getByRole('textbox',{name:'角色名称',exact:true});
 const actorLabel=id=>page.locator(`[data-select="${id}"] [data-actor-name]`);
 const heading=await page.locator('.scene-object-heading > span').boundingBox();
 const toggle=await allActorNames.boundingBox();
 assert.ok(toggle.x>heading.x+heading.width&&Math.abs(heading.y-toggle.y)<8);
 assert.equal(await allActorNames.evaluate(el=>el.indeterminate),true);
 await actorLabel('a').dblclick();
 await nameEditor.fill('主角 <甲>');
 await nameEditor.press('Enter');
 assert.equal(await actorLabel('a').innerText(),'主角 <甲>');
 assert.equal(await page.locator('[data-field="name"]').inputValue(),'主角 <甲>');
 assert.equal(await page.evaluate(()=>AISet.viewport.nameLabels.items.get('a').sprite.userData.labelText),'主角 <甲>');
 await page.locator('[data-action="undo"]').click();
 assert.equal(await actorLabel('a').innerText(),'主角A');
 await page.locator('[data-action="redo"]').click();
 assert.equal(await actorLabel('a').innerText(),'主角 <甲>');
 await actorLabel('b').dblclick();
 await nameEditor.fill('取消的名称');
 await nameEditor.press('Escape');
 assert.equal(await actorLabel('b').innerText(),'B');
 await actorLabel('b').dblclick();
 await nameEditor.fill('  配角乙  ');
 await allActorNames.click();
 assert.equal(await actorLabel('b').innerText(),'配角乙','失焦保存之后仍响应紧接的复选操作');
 assert.equal(await allActorNames.isChecked(),true);
 assert.deepEqual(await page.evaluate(()=>[...AISet.viewport.nameLabels.items.keys()]),['a','b']);
 const hideActors=page.getByRole('checkbox',{name:'隐藏角色',exact:true});
 await page.locator('[data-select="a"]').click();
 const visibility=id=>page.locator(`[data-object-visibility="${id}"]`);
 await page.getByRole('button',{name:'隐藏 配角乙',exact:true}).click();
 assert.equal(await visibility('b').innerText(),'显示');
 assert.equal(await page.locator('[data-field="name"]').inputValue(),'主角 <甲>','单个显隐不改变选中对象');
 const sceneState=()=>page.evaluate(()=>{
   const view=AISet.viewport;
   return {
     models:['a','b','tree'].map(id=>view.meshes.get(id).visible),
     labels:['a','b'].map(id=>view.nameLabels.items.get(id).sprite.visible),
     actorPath:view.motionPaths.routes.get('a').group.visible,
     selection:view.selection.visible,
     savedVisibility:AISet.project.objects.slice(0,2).map(actor=>actor.visible)
   };
 });
 const snapshot=()=>page.evaluate(async()=>Array.from(new Uint8Array(await (await AISet.viewport.capture({width:640,height:360,time:0,shot:false})).arrayBuffer())));
 const withActor=await snapshot();
 await hideActors.check();
 assert.deepEqual(await sceneState(),{models:[false,false,true],labels:[false,false],actorPath:false,selection:false,savedVisibility:[true,false]});
 const emptyScene=await snapshot();
 assert.notDeepEqual(emptyScene,withActor,'清场视口状态同步到截图');
 await writeFile(resolve(out,'清场参考图.png'),Buffer.from(emptyScene));
 await page.getByRole('button',{name:'环境',exact:true}).click();
 await page.getByRole('button',{name:'角色',exact:true}).click();
 assert.equal(await hideActors.isChecked(),true);
 await hideActors.uncheck();
 assert.deepEqual(await sceneState(),{models:[true,false,true],labels:[true,false],actorPath:true,selection:true,savedVisibility:[true,false]});
 assert.deepEqual(await snapshot(),withActor,'关闭清场后恢复原构图和角色显隐');
 await page.locator('[data-select="b"]').click();
 await page.locator('[data-field="visible"]').check();
 assert.equal(await visibility('b').innerText(),'隐藏','属性面板和列表同步显隐状态');
 await page.locator('[data-field="locked"]').check();
 await visibility('b').click();
 assert.equal(await page.locator('[data-field="visible"]').isChecked(),false);
 assert.equal(await page.locator('[data-field="locked"]').isChecked(),true);
 await visibility('b').press('Space');
 assert.equal(await page.locator('[data-field="visible"]').isChecked(),true);
 assert.equal(await page.evaluate(()=>AISet.viewport.playing),false,'空格操作显隐按钮不播放时间轴');
 await allActorNames.uncheck();
 assert.deepEqual(await page.evaluate(()=>[...AISet.viewport.nameLabels.items.keys()]),[]);
 await allActorNames.check();
 assert.deepEqual(await page.evaluate(()=>[...AISet.viewport.nameLabels.items.keys()]),['a','b'],'批量显示包含锁定角色');
 await page.locator('[data-select="a"]').click();
 const colors=id=>page.evaluate(id=>{const a=new Set();AISet.viewport.meshes.get(id).traverse(c=>{for(const m of Array.isArray(c.material)?c.material:[c.material])if(m?.color)a.add(m.color.getHexString());});return [...a].sort();},id);
 async function color(value){await page.locator('[data-field="color"]').evaluate((el,v)=>{window.pickerElement=el;el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}));},value);}
 const whiteBefore=await colors('a');await color('#ff0000');assert.deepEqual(await colors('a'),whiteBefore,'白模保持覆盖所选颜色');assert.equal(await page.evaluate(()=>AISet.project.objects.find(o=>o.id==='a').color),'#ff0000');await page.getByRole('button',{name:'环境',exact:true}).click();await page.locator('[data-env="whitebox"]').uncheck();assert.deepEqual(await colors('a'),['ff0000']);
 await page.locator('[data-field="color"]').focus();for(const c of ['#55aa33','#1b44dd','#aabb11']){await color(c);assert.deepEqual(await colors('a'),[c.slice(1)]);assert.equal(await page.evaluate(()=>window.pickerElement===document.querySelector('[data-field="color"]')),true,'选色时保留原输入框');}assert.notDeepEqual(await colors('b'),['aabb11']);await page.locator('header [data-action="undo"]').click();assert.deepEqual(await colors('a'),['ff0000'],'一次撤销整段实时选色');await page.locator('header [data-action="redo"]').click();assert.deepEqual(await colors('a'),['aabb11']);
 await page.locator('[data-select="tree"]').click();await color('#2455dd');assert.deepEqual(await colors('tree'),['2455dd']);await page.getByRole('button',{name:'场景',exact:true}).click();await page.locator('[data-select="m1"]').click();await color('#c340ad');await page.locator('[data-field="color"]').dispatchEvent('change');assert.deepEqual(await colors('m1'),['c340ad']);assert.notDeepEqual(await colors('m2'),['c340ad'],'同资源GLB实例材质独立');await page.getByRole('button',{name:'环境',exact:true}).click();await page.locator('[data-env="whitebox"]').check();assert.deepEqual(await colors('a'),whiteBefore,'重新进入白模仍覆盖已应用颜色');assert.notDeepEqual(await colors('m1'),['c340ad']);await page.locator('[data-env="whitebox"]').uncheck();assert.deepEqual(await colors('a'),['aabb11']);assert.deepEqual(await colors('m1'),['c340ad']);await page.getByRole('button',{name:'场景',exact:true}).click();
 // 远/近视点和竖直方向下，右键均保持机位位置，仅改变朝向。
 const rotations=[];for(const distance of [.2,8,6000])for(const dy of [-220,220]){const initial={position:[0,2,distance],target:[0,2,0],fov:45};await page.evaluate(v=>AISet.viewport.setView(v),initial);const r=await canvas.boundingBox(),x=r.x+r.width*.5,y=r.y+r.height*.5;await page.mouse.move(x,y);await page.mouse.down({button:'right'});await page.mouse.move(x+35,y+dy,{steps:12});await page.mouse.up({button:'right'});const current=await view();assert.deepEqual(current.position,initial.position);const pitch=Math.asin((current.target[1]-current.position[1])/Math.hypot(...current.target.map((v,i)=>v-current.position[i])));assert.ok(dy<0?pitch>1:pitch< -1);rotations.push({distance,dy,pitch});}
 await page.evaluate(()=>AISet.viewport.setView({position:[0,2,8],target:[0,1002,8],fov:45}));let r=await canvas.boundingBox();await page.mouse.move(r.x+r.width*.5,r.y+r.height*.25);await page.mouse.down({button:'right'});await page.mouse.move(r.x+r.width*.5,r.y+r.height*.25+400,{steps:16});await page.mouse.up({button:'right'});assert.ok((await view()).target[1]<2,'极点仍可转回地面');
 await page.evaluate(()=>AISet.viewport.setView({position:[0,3,8],target:[0,1,0],fov:45}));const orbitBefore=await view();await page.keyboard.down('Alt');await page.mouse.move(r.x+r.width*.5,r.y+r.height*.5);await page.mouse.down();await page.mouse.move(r.x+r.width*.6,r.y+r.height*.6,{steps:10});await page.mouse.up();await page.keyboard.up('Alt');assert.notDeepEqual((await view()).position,orbitBefore.position);assert.deepEqual((await view()).target,orbitBefore.target,'Alt拖动保留环绕');
 await page.locator('[data-select="m1"]').click();await page.locator('[data-field="showName"]').check();
 await visibility('m2').click();
 assert.equal(await page.evaluate(()=>AISet.viewport.meshes.get('m2').visible),false);
 await page.locator('[data-action="undo"]').click();
 assert.equal(await visibility('m2').innerText(),'隐藏');
 await page.locator('[data-action="redo"]').click();
 assert.equal(await visibility('m2').innerText(),'显示');
 await page.waitForFunction(()=>document.querySelector('#saved').textContent==='已保存到本机');const saved=await page.evaluate(()=>structuredClone(AISet.project));await page.reload();await page.waitForFunction(()=>window.AISet?.viewport.assetCache.size===1);assert.deepEqual(await page.evaluate(()=>AISet.project.objects),saved.objects);assert.deepEqual(await colors('m1'),['c340ad']);assert.equal(await page.evaluate(()=>AISet.viewport.nameLabels.items.size),3);
 assert.equal(await visibility('m2').innerText(),'显示');
 await page.getByRole('button',{name:'角色',exact:true}).click();
 assert.equal(await allActorNames.isChecked(),true);
 assert.equal(await hideActors.isChecked(),false);
 assert.deepEqual(errors,[]);
 await writeFile(resolve(out,process.env.AI_SET_WEB_ROOT?'安装版验收.json':'专项验收.json'),JSON.stringify({web,worldPreview:true,spaceHonorsView:true,label,referencePNG:true,videoLabel:true,whiteboxPreserved:true,liveColor:true,pickerPreserved:true,undoGesture:true,independentGLBMaterials:true,rotations,polesRecover:true,altOrbit:true,reopened:true,errors},null,2));
});
