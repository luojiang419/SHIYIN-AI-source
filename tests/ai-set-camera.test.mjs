import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {execFileSync} from 'node:child_process';
import {chromium} from 'playwright';
import {cameraShotAt,putCameraKey} from '../src/ai-set/camera-track.mjs';
import {freshProject,template,clone,sampleShot,validate} from '../src/ai-set/core.mjs';

const root=resolve(import.meta.dirname,'..'),web=resolve(process.env.AI_SET_WEB_ROOT||resolve(root,'static')),out=resolve(root,'本地资料/产出/验证输出/ai-set/camera-keyframes');
const view={position:[0,5,12],target:[0,1,0],fov:45};
test('镜头末帧在剪辑边界保留所属镜头，同一秒覆盖且位置/目标/视野共同插值',()=>{
  const p=freshProject(),a={id:'a',name:'A',duration:4,from:view,to:clone(view)},b={...clone(a),id:'b'};
  p.shots=[a,b];assert.equal(cameraShotAt(p,4).shot.id,'b');assert.equal(cameraShotAt(p,4,'a').shot.id,'a');assert.equal(cameraShotAt(p,4.01,'a').shot.id,'b');
  const next={position:[8,7,4],target:[2,2,1],fov:65};p.shots[0]=putCameraKey(a,4,next,'linear');p.shots[0]=putCameraKey(p.shots[0],0,view,'linear');
  assert.deepEqual(sampleShot(p,2).view,{position:[4,6,8],target:[1,1.5,.5],fov:55});
  p.shots[0]=putCameraKey(p.shots[0],2,next);p.shots[0]=putCameraKey(p.shots[0],2,view);assert.equal(p.shots[0].keys.length,3);assert.deepEqual(p.shots[0].keys[1].value,view);validate(p);
});

test('真实WebGL：K录帧、编辑不回弹、末帧定位、撤销、持久化及MP4运动导出',{timeout:120000},async t=>{
  await mkdir(out,{recursive:true});
  const server=createServer(async(req,res)=>{try{
    const path=new URL(req.url,'http://localhost').pathname;
    if(path.startsWith('/api/')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(path.includes('providers')?{providers:[]}:{versions:false,control:false}));return;}
    const file=resolve(web,decodeURIComponent(path.replace(/^\/static\//,'')));if(!path.startsWith('/static/')||!file.startsWith(web+'/')&&!file.startsWith(web+'\\')){res.writeHead(404);res.end();return;}
    res.setHeader('Content-Type',{'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8'}[extname(file)]||'application/octet-stream');res.end(await readFile(file));
  }catch(e){res.writeHead(500);res.end(e.message);}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1600,height:1000},acceptDownloads:true}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.emulateMedia({colorScheme:'dark'});
  const p=template('plaza');p.duration=1;p.shots=[];p.script=[];p.events=[];p.mapAttribution={origin:[31.2,121.4],text:'© OpenStreetMap contributors · ODbL',license:'https://www.openstreetmap.org/copyright'};
  await page.addInitScript(p=>{if(!localStorage.getItem('shiyin.ai-set.standalone.v1'))localStorage.setItem('shiyin.ai-set.standalone.v1',JSON.stringify(p));},p);
  const url=`http://127.0.0.1:${server.address().port}/static/ai-set/index.html`;await page.goto(url);await page.waitForFunction(()=>window.AISet?.project.objects.length);
  for(const width of [1600,993,720]){
    await page.setViewportSize({width,height:900});
    const toolbar=await page.locator('.camera-track-controls').evaluate(row=>{
      const canvas=document.createElement('canvas').getContext('2d');
      const controls=[...row.querySelectorAll('select')].map(select=>{
        const style=getComputedStyle(select),rect=select.getBoundingClientRect();
        canvas.font=`${style.fontSize} ${style.fontFamily}`;
        return {
          id:select.id,
          height:rect.height-parseFloat(style.paddingTop)-parseFloat(style.paddingBottom)-parseFloat(style.borderTopWidth)-parseFloat(style.borderBottomWidth),
          lineHeight:parseFloat(style.lineHeight)||Math.ceil(parseFloat(style.fontSize)*1.4),
          availableWidth:rect.width-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)-20,
          textWidth:Math.max(...[...select.options].map(option=>canvas.measureText(option.textContent).width))
        };
      });
      const state=row.querySelector('#camera-state'),track=row.getBoundingClientRect(),collapse=row.querySelector('.timeline-collapse').getBoundingClientRect();
      return {controls,right:track.right,collapseRight:collapse.right,stateVisible:state.getClientRects().length>0,stateCenter:state.getBoundingClientRect().top+state.offsetHeight/2,rowCenter:track.top+track.height/2};
    });
    for(const control of toolbar.controls){
      assert.ok(control.height>=control.lineHeight,`${width}px ${control.id} 的文字内容高度不足`);
      assert.ok(control.availableWidth>=control.textWidth,`${width}px ${control.id} 的文字内容宽度不足`);
    }
    assert.ok(toolbar.collapseRight<=toolbar.right+1);
    if(toolbar.stateVisible)assert.ok(Math.abs(toolbar.stateCenter-toolbar.rowCenter)<=1);
    if(width===993)await page.locator('.camera-track-controls').screenshot({path:resolve(out,'运镜工具栏-993px.png')});
  }
  await page.setViewportSize({width:1600,height:1000});
  const canvas=page.locator('#viewport canvas');await canvas.focus();await page.keyboard.press('k');
  assert.equal(await page.evaluate(()=>AISet.project.shots.length),1);assert.deepEqual(await page.evaluate(()=>AISet.project.shots[0].keys.map(k=>k.time)),[0]);
  await page.locator('#camera-time').fill('0.5');await page.locator('#camera-time').press('Tab');
  const r=await canvas.boundingBox();await page.mouse.move(r.x+r.width*.5,r.y+r.height*.4);await page.mouse.down({button:'right'});await page.mouse.move(r.x+r.width*.68,r.y+r.height*.48,{steps:8});await page.mouse.up({button:'right'});
  await page.locator('#fov').fill('58');await page.locator('#fov').press('Tab');const middle=await page.evaluate(()=>AISet.viewport.view());assert.equal(middle.fov,58);await canvas.focus();await page.keyboard.press('k');
  assert.equal(await page.evaluate(()=>AISet.project.shots[0].keys.length),2);assert.deepEqual(await page.evaluate(()=>AISet.project.shots[0].keys[1].value),middle);
  await page.locator('#instruction').fill('k');await page.locator('#instruction').press('k');assert.equal(await page.evaluate(()=>AISet.project.shots[0].keys.length),2,'输入框K不触发录帧');
  await page.locator('#camera-time').fill('1');await page.locator('#camera-time').press('Tab');await page.mouse.move(r.x+r.width*.5,r.y+r.height*.4);await page.mouse.wheel(0,-220);await canvas.focus();await page.keyboard.press('k');
  const end=await page.evaluate(()=>AISet.viewport.view());assert.deepEqual(await page.evaluate(()=>AISet.project.shots[0].keys.at(-1).value),end);
  await page.keyboard.press('Control+z');assert.notDeepEqual(await page.evaluate(()=>AISet.project.shots[0].keys.at(-1).value),end);await page.keyboard.press('Control+Shift+z');assert.deepEqual(await page.evaluate(()=>AISet.project.shots[0].keys.at(-1).value),end);
  await page.locator('[data-camera-track-key="0"]').click();await page.locator('[data-action="play"]').click();await page.waitForFunction(()=>Number(document.querySelector('#timeline').value)>.08);await page.mouse.move(r.x+r.width*.5,r.y+r.height*.4);await page.mouse.down({button:'right'});await page.mouse.move(r.x+r.width*.6,r.y+r.height*.4,{steps:5});await page.mouse.up({button:'right'});
  const moved=await page.evaluate(()=>AISet.viewport.view());await page.waitForTimeout(150);assert.deepEqual(await page.evaluate(()=>AISet.viewport.view()),moved,'预演后手动取景不被轨道拉回');assert.match(await page.locator('#camera-state').innerText(),/自由取景/);
  const saved=await page.evaluate(()=>structuredClone(AISet.project));await page.waitForFunction(()=>document.querySelector('#saved').textContent==='已保存到本机');await page.reload();await page.waitForFunction(()=>window.AISet?.project.shots[0]?.keys?.length===3);assert.deepEqual(await page.evaluate(()=>AISet.project.shots[0].keys),saved.shots[0].keys);
  await page.locator('#camera-time').fill('0.25');await page.locator('#camera-time').press('Tab');const expected=sampleShot(saved,.25).view;const actual=await page.evaluate(()=>AISet.viewport.view());for(const k of ['position','target'])actual[k].forEach((v,i)=>assert.ok(Math.abs(v-expected[k][i])<1e-7));assert.ok(Math.abs(actual.fov-expected.fov)<1e-7);
  // 编码期间记录采样后的真实渲染相机，以验证导出没有退回固定视角。
  await page.evaluate(()=>{window.exportDrawnText=[];for(const name of ['fillText','strokeText']){const original=CanvasRenderingContext2D.prototype[name];CanvasRenderingContext2D.prototype[name]=function(text,...args){exportDrawnText.push(String(text));return original.call(this,text,...args);};}window.exportCameraViews=[];const render=AISet.viewport.render.bind(AISet.viewport);AISet.viewport.render=(time,options)=>{render(time,options);if(AISet.viewport.exporting&&options?.shot)exportCameraViews.push({time,view:AISet.viewport.view()});};});
  const dp=page.waitForEvent('download');await page.locator('[data-action="export-video"]').click();const dl=await dp;const mp4=resolve(out,'K关键帧-真实运镜预演.mp4');await dl.saveAs(mp4);
  assert.deepEqual(await page.evaluate(()=>exportDrawnText.filter(t=>/OpenStreetMap|openstreetmap\.org/.test(t))),[],'导出MP4不烧录左下角地图署名');assert.equal(await page.evaluate(()=>AISet.project.mapAttribution.license),'https://www.openstreetmap.org/copyright');const samples=await page.evaluate(()=>exportCameraViews);assert.ok(samples.length>=30);assert.ok(Math.hypot(...samples[0].view.position.map((v,i)=>v-samples.at(-1).view.position[i]))>1);
  const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-show_format','-of','json',mp4],{encoding:'utf8'}));assert.ok(Math.abs(+probe.format.duration-1)<.05);execFileSync('ffmpeg',['-v','error','-i',mp4,'-f','null','-']);
  await page.locator('[data-action="add-shot"]').first().click();await page.locator('#camera-shot').selectOption(saved.shots[0].id);await page.locator('#camera-time').fill('1');await page.locator('#camera-time').press('Tab');await canvas.focus();await page.keyboard.press('k');
  assert.equal(await page.evaluate(()=>AISet.project.shots[1].keys),undefined,'第一镜头末帧不能误写到第二镜头');assert.equal(await page.locator('#camera-shot').inputValue(),saved.shots[0].id);
  await page.getByRole('button',{name:'拍摄',exact:true}).click();await page.locator('[data-action="camera-edit"]').click();await page.screenshot({path:resolve(out,'K镜头关键帧-界面验收.png')});
  assert.deepEqual(errors,[]);await writeFile(resolve(out,'浏览器验收.json'),JSON.stringify({web,savedProject:saved,exportSamples:samples,probe,manualEditStable:true,boundaryPreserved:true,errors},null,2));await writeFile(resolve(out,'K关键帧示例.ai-set.json'),JSON.stringify(saved,null,2));
});
