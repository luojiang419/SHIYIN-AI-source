import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {chromium} from 'playwright';
import {catalog,freshProject} from '../src/ai-set/core.mjs';

const root=resolve(import.meta.dirname,'..'),out=resolve(root,'本地资料/产出/验证输出/ai-set/construction');
test('全目录真实拖拽：几何、缩略图、地形落点、取消、选择属性、撤销和持久化',{timeout:300000},async t=>{
  await mkdir(out,{recursive:true});
  const server=createServer(async(req,res)=>{try{const path=new URL(req.url,'http://localhost').pathname;if(path.startsWith('/api/')){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(path.includes('providers')?{providers:[]}:{versions:false,control:false}));return;}const file=resolve(root,decodeURIComponent(path.slice(1)));if(!file.startsWith(resolve(root,'static')+'/')&&!file.startsWith(resolve(root,'static')+'\\')){res.writeHead(404);res.end();return;}res.setHeader('Content-Type',{'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8'}[extname(file)]||'application/octet-stream');res.end(await readFile(file));}catch(e){res.writeHead(500);res.end(e.message);}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});t.after(()=>browser.close());const page=await browser.newPage({viewport:{width:1600,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  const p=freshProject();p.name='构件拖拽验收';p.terrain.heights.fill(1.5);
  await page.addInitScript(p=>{if(!localStorage.getItem('shiyin.ai-set.standalone.v1'))localStorage.setItem('shiyin.ai-set.standalone.v1',JSON.stringify(p));},p);
  await page.goto(`http://127.0.0.1:${server.address().port}/static/ai-set/index.html`);await page.waitForFunction(()=>window.AISet?.viewport);await page.getByRole('button',{name:'素材',exact:true}).click();
  const kinds=Object.keys(catalog).filter(k=>k!=='model');assert.equal(kinds.length,65);await page.waitForFunction(()=>[...document.querySelectorAll('img[data-kind-preview]')].every(e=>e.complete&&e.naturalWidth>0),undefined,{timeout:60000});
  const canvas=page.locator('#viewport canvas'),rect=await canvas.boundingBox(),dest={x:rect.x+rect.width*.55,y:rect.y+rect.height*.44};
  async function drag(kind,target=dest,release=true){const button=page.locator(`[data-construction-kind="${kind}"]`).first();await button.scrollIntoViewIfNeeded();const b=await button.boundingBox();await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.mouse.move(target.x,target.y,{steps:9});if(release)await page.mouse.up();}
  const results=[];
  for(const kind of kinds){await drag(kind);await page.waitForFunction(()=>AISet.project.objects.length===1);const result=await page.evaluate(()=>{const o=AISet.project.objects[0],g=AISet.viewport.meshes.get(o.id);let meshes=0,vertices=0;g.traverse(c=>{if(c.isMesh){meshes++;vertices+=c.geometry.attributes.position.count;}});return {kind:o.kind,position:o.position,meshes,vertices,selected:AISet.viewport.selected===o.id,previewCleared:!AISet.viewport.placementPreview};});assert.equal(result.kind,kind);assert.ok(result.meshes>0&&result.vertices>0,kind+'必须有真实几何');assert.equal(result.position[1],1.5,kind+'必须落在当前地形');assert.equal(result.selected,true);assert.equal(result.previewCleared,true);results.push(result);if(results.length%16===0)console.log(`已验证 ${results.length}/${kinds.length} 个构件`);await canvas.focus();await page.keyboard.press('Control+z');await page.waitForFunction(()=>AISet.project.objects.length===0);}
  // 取消和拖出区域不生成对象，也不留下悬浮模型。
  await drag('house',{x:dest.x,y:dest.y},false);assert.equal(await page.evaluate(()=>!!AISet.viewport.placementPreview?.visible),true);await page.keyboard.press('Escape');await page.mouse.up();assert.equal(await page.evaluate(()=>AISet.project.objects.length),0);assert.equal(await page.evaluate(()=>!!AISet.viewport.placementPreview),false);
  await drag('house',{x:1200,y:30});assert.equal(await page.evaluate(()=>AISet.project.objects.length),0);
  // 普通场景卡片与素材库使用相同的拖拽路径，搜索后仍能放置。
  await page.getByRole('button',{name:'场景',exact:true}).click();await page.locator('#construction-search').fill('住宅');assert.equal(await page.locator('.catalog [data-construction-kind]:visible').count(),1);await drag('house');await page.locator('[data-object-section="transform"]>summary').click();await page.locator('[data-field="rotation"]').fill('45');await page.locator('[data-field="rotation"]').press('Tab');assert.equal(await page.evaluate(()=>AISet.project.objects[0].rotation),45);
  const before=await page.evaluate(()=>structuredClone(AISet.project));await page.waitForFunction(()=>document.querySelector('#saved').textContent==='已保存到本机');await page.reload();await page.waitForFunction(()=>window.AISet?.project.objects.length===1);assert.deepEqual(await page.evaluate(()=>AISet.project.objects),before.objects);
  // 导入项打开文件选择器，不创建没有资源的空模型。
  const chooser=page.waitForEvent('filechooser');await page.locator('[data-place="model"]').click();await (await chooser).setFiles([]);assert.equal(await page.evaluate(()=>AISet.project.objects.length),1);
  await page.getByRole('button',{name:'场景',exact:true}).click();await page.locator('#construction-search').fill('');
  for(const [i,kind]of ['road','shop','tree','bench','car','lamp'].entries()){await drag(kind,{x:rect.x+rect.width*(.2+i%3*.27),y:rect.y+rect.height*(.32+Math.floor(i/3)*.2)});}
  await page.locator('#construction-search').fill('');await page.screenshot({path:resolve(out,'全构件拖拽搭建-真实界面.png')});assert.deepEqual(errors,[]);
  await writeFile(resolve(out,'全目录拖拽验收.json'),JSON.stringify({results,cancelledDropCreatesNothing:true,importOpensPicker:true,searchAndPersistence:true,errors},null,2));await writeFile(resolve(out,'拖拽搭建示例.ai-set.json'),JSON.stringify(await page.evaluate(()=>AISet.project),null,2));
});
