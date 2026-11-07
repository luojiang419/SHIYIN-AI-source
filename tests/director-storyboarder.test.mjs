import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {chromium} from 'playwright';

const root=resolve(import.meta.dirname,'..'),output=resolve(root,'本地资料/产出/验证输出/director-storyboarder');
test('Storyboarder 原生骨骼、旋转环、IK、模型切换、保存恢复及主题背景',{timeout:120000},async t=>{
  const server=createServer(async(req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname;
    try{
      if(path==='/host'){
        res.setHeader('Content-Type','text/html;charset=utf-8');res.end(`<!doctype html><html><head><link rel="stylesheet" href="/static/css/director-3d.css"></head><body style="margin:0"><script src="/static/js/director-3d.js"></script><script>
          window.StudioTheme={get:()=> 'dark'};window.node={id:'storyboarder-test',directorProject:null};window.director=Director3DNode.open(node,{onChange:()=>{},uploadBlob:async()=>({})});
          </script></body></html>`);return;
      }
      if(path==='/api/providers'){res.setHeader('Content-Type','application/json');res.end('{"providers":[]}');return;}
      if(!path.startsWith('/static/')){res.writeHead(404);res.end();return;}
      const file=resolve(root,decodeURIComponent(path.slice(1)));if(!file.startsWith(resolve(root,'static')+'\\')&&!file.startsWith(resolve(root,'static')+'/'))throw new Error('非法路径');
      res.setHeader('Content-Type',({'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8','.glb':'model/gltf-binary'}[extname(file)]||'application/octet-stream'));res.end(await readFile(file));
    }catch(error){res.writeHead(500);res.end(error.message);}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));page.on('response',response=>{if(response.status()>=400&&/director/.test(response.url()))errors.push(`${response.status()} ${response.url()}`);});
  await page.goto(`http://127.0.0.1:${server.address().port}/host`);
  let frame=await (await page.waitForSelector('iframe')).contentFrame();
  await frame.waitForFunction(()=>window.ShiyinDirector?.engine.instances.size===1,undefined,{timeout:20000});
  await frame.getByRole('button',{name:'开始创作',exact:true}).click();
  await frame.getByRole('button',{name:'关节控制',exact:true}).click();
  await mkdir(output,{recursive:true});
  await page.screenshot({path:resolve(output,'初始关节界面.png')});
  await frame.waitForTimeout(600);
  await page.screenshot({path:resolve(output,'原生控件初始.png')});
  assert.deepEqual(errors,[]);
  assert.deepEqual(await frame.evaluate(()=>[...ShiyinDirector.engine.errors]),[]);
  const id=await frame.evaluate(()=>ShiyinDirector.store.getState().selectedObjectId);
  async function positionOf(name,midpoint){return frame.evaluate(({id,name,midpoint})=>{const e=ShiyinDirector.engine,i=e.instances.get(id),p=i.bones.get(name).getWorldPosition(i.root.position.clone());if(midpoint)p.lerp(i.bones.get(midpoint).getWorldPosition(i.root.position.clone()),0.5);p.project(e.context.camera);const rect=e.context.gl.domElement.getBoundingClientRect();return {x:rect.left+(p.x+1)*rect.width/2,y:rect.top+(1-p.y)*rect.height/2};},{id,name,midpoint});}
  const bonePoint=await positionOf('LeftArm','LeftForeArm');await page.mouse.click(bonePoint.x,bonePoint.y);
  await frame.waitForFunction(()=>ShiyinDirector.engine.helpers.rotation.object?.name==='LeftArm');
  const before=await frame.evaluate(id=>ShiyinDirector.engine.getBonePosition(id,'LeftHand'),id);
  const ring=await frame.evaluate(()=>{
    const e=ShiyinDirector.engine,c=e.helpers.rotation.control,picker=c.children[0].picker.rotate,mesh=picker.children.find(item=>item.name==='Z'),rect=e.context.gl.domElement.getBoundingClientRect();
    const vector=c.position.clone(),ray=new (e.context.raycaster.constructor)();
    for(let n=0;n<mesh.geometry.attributes.position.count;n+=5){vector.fromBufferAttribute(mesh.geometry.attributes.position,n).applyMatrix4(mesh.matrixWorld).project(e.context.camera);ray.setFromCamera(vector,e.context.camera);if(ray.intersectObjects(picker.children,true)[0]?.object.name==='Z')return {x:rect.left+(vector.x+1)*rect.width/2,y:rect.top+(1-vector.y)*rect.height/2};}
    throw new Error('原生 Z 旋转环未命中');
  });
  await page.mouse.move(ring.x,ring.y);await page.mouse.down();await page.mouse.move(ring.x+20,ring.y+20,{steps:8});await page.mouse.up();
  await frame.waitForFunction(id=>Boolean(ShiyinDirector.store.getState().project.objects.find(item=>item.id===id).characterRig.storyboarder),id);
  const after=await frame.evaluate(id=>ShiyinDirector.engine.getBonePosition(id,'LeftHand'),id);assert.ok(after.some((value,index)=>Math.abs(value-before[index])>0.02),'原生旋转环必须改变手腕位置');
  const hand=await positionOf('RightHand');await page.mouse.move(hand.x,hand.y);await frame.waitForTimeout(100);
  const ikBefore=await frame.evaluate(id=>ShiyinDirector.engine.getBonePosition(id,'RightHand'),id);
  await page.mouse.down();await page.mouse.move(hand.x-30,hand.y-20,{steps:10});await frame.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await page.mouse.up();await frame.waitForTimeout(100);
  const ikAfter=await frame.evaluate(id=>ShiyinDirector.engine.getBonePosition(id,'RightHand'),id);assert.ok(ikAfter.some((value,index)=>Math.abs(value-ikBefore[index])>0.02),'原生 IK 控制点必须改变手腕位置');
  await page.screenshot({path:resolve(output,'原生旋转与IK完成.png')});
  const pose=await frame.evaluate(id=>structuredClone(ShiyinDirector.store.getState().project.objects.find(item=>item.id===id).characterRig.storyboarder),id);
  assert.ok(pose.skeleton.RightHand.rotation);assert.ok(pose.poleTargets);
  await frame.evaluate(()=>ShiyinDirector.store.getState().undo());await frame.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const undo=await frame.evaluate(id=>ShiyinDirector.engine.getBonePosition(id,'RightHand'),id);assert.ok(undo.some((value,index)=>Math.abs(value-ikAfter[index])>0.02),'一次撤销应回退完整 IK 拖动');
  await frame.evaluate(()=>ShiyinDirector.store.getState().redo());
  for(const model of ['adult-female','teen-male','teen-female','child','baby','adult-male']){
    await frame.getByLabel('Storyboarder 人物模型',{exact:true}).selectOption(model);
    await frame.waitForFunction(({id,model})=>ShiyinDirector.engine.instances.get(id)?.model.id===model,{id,model});
    const invalid=await frame.evaluate(id=>{const i=ShiyinDirector.engine.instances.get(id);i.root.updateWorldMatrix(true,true);const bad=[];for(const [name,bone] of i.bones)if(bone.matrixWorld.elements.some(value=>!Number.isFinite(value)))bad.push(name);const v=i.root.position.clone();for(let n=0;n<i.mesh.geometry.attributes.position.count;n++){i.mesh.getVertexPosition(n,v);if(!Number.isFinite(v.x+v.y+v.z))bad.push(`vertex-${n}`);}return bad;},id);
    assert.deepEqual(invalid,[],`${model} 的全部骨骼和蒙皮顶点必须完整有效`);await page.screenshot({path:resolve(output,`原生人物-${model}.png`)});
  }
  for(const theme of ['light','pure-white','dark']){
    await page.evaluate(theme=>window.dispatchEvent(new CustomEvent('studio-theme-change',{detail:{theme}})),theme);
    await frame.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme);
    await frame.waitForFunction(expected=>ShiyinDirector.engine.context.scene.background.getHexString()===expected,theme==='dark'?'171b22':theme==='pure-white'?'ffffff':'edf0f4');
    await page.screenshot({path:resolve(output,`原生主题-${theme}.png`)});
  }
  await frame.getByLabel('背景跟随主题',{exact:true}).uncheck();await frame.evaluate(()=>ShiyinDirector.store.getState().updateScene({backgroundColor:'#314159'}));
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('studio-theme-change',{detail:{theme:'light'}})));
  await frame.waitForFunction(()=>ShiyinDirector.engine.context.scene.background.getHexString()==='314159');await frame.getByLabel('背景跟随主题',{exact:true}).check();
  await frame.evaluate(id=>ShiyinDirector.store.getState().toggleObjectLocked(id),id);await assert.rejects(frame.evaluate(id=>ShiyinDirector.engine.setBoneRotation(id,'Head',[0,1,0]),id),/不可编辑/);await frame.evaluate(id=>ShiyinDirector.store.getState().toggleObjectLocked(id),id);
  await page.waitForFunction(()=>node.directorProject?.objects.some(item=>item.characterRig?.storyboarder));
  const saved=await page.evaluate(()=>structuredClone(node.directorProject));await page.evaluate(()=>{director.close();director=Director3DNode.open(node,{onChange:()=>{},uploadBlob:async()=>({})});});
  frame=await (await page.waitForSelector('iframe')).contentFrame();await frame.waitForFunction(()=>window.ShiyinDirector?.engine.instances.size===1);
  assert.deepEqual(await frame.evaluate(()=>ShiyinDirector.store.getState().project),saved);
  await frame.getByRole('button',{name:'关节控制',exact:true}).click();await frame.waitForTimeout(100);
  assert.deepEqual(await frame.evaluate(()=>[...ShiyinDirector.engine.errors]),[]);assert.deepEqual(errors,[]);
  await writeFile(resolve(output,'原生交互验证.json'),JSON.stringify({models:6,originalControls:true,fk:{before,after},ik:{before:ikBefore,after:ikAfter},saved:true,errors},null,2));
});
