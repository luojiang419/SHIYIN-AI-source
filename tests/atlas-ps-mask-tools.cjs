// 正式页面和真实 HTTP；只导入确定性颜色，不提交模型请求。
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs/promises');
(async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1560,height:1050}}),errors=[],requests=[];
  page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(r.method()==='POST'&&/\/local\/(masks|candidates)$|\/jobs\/(prepare|run)$/.test(new URL(r.url()).pathname))requests.push(r.url());});
  await page.goto(process.env.ATLAS_TEST_URL||'http://127.0.0.1:8958/');
  // 安装版恢复账号/能力目录期间已可读文档，但上传仍锁定，必须等待初始化解锁。
  await page.waitForFunction(()=>window.atlasLocalEditor&&window.atlasLocalHost&&!document.querySelector('#templateInput').disabled);
  await page.locator('#templateInput').setInputFiles(path.resolve('atlas-reconstruct-vision/atlas-architecture-package/reference.jpg'));
  await page.waitForFunction(()=>atlasLocalHost.getSlots().length===0&&!document.querySelector('#templateInput').disabled);
  // 合并后仅有一个矩形入口：没有完成图层也能用 M 新建标定框。
  const rectangle=page.locator('[data-tool=rect]');
  assert.equal(await rectangle.count(),1);assert.equal(await page.locator('[data-tool=region]').count(),0);
  assert.equal(await rectangle.getAttribute('id'),'cutBtn');assert.equal(await rectangle.locator('kbd').textContent(),'M');
  await page.locator('body').click({position:{x:4,y:4}});await page.keyboard.press('m');
  await page.waitForFunction(()=>state.cutMode);assert.equal(await rectangle.getAttribute('aria-pressed'),'true');
  await page.evaluate(()=>{const input=document.createElement('textarea');input.id='rectangleTyping';document.body.append(input);input.focus();});
  await page.keyboard.press('m');assert.equal(await page.evaluate(()=>state.cutMode),true);
  await page.evaluate(()=>document.getElementById('rectangleTyping').remove());
  await page.locator('body').click({position:{x:4,y:4}});await page.keyboard.press('m');
  assert.equal(await page.evaluate(()=>state.cutMode),false);await page.keyboard.press('m');
  await page.evaluate(()=>AtlasLayers.maskTools.sync(null));assert.equal(await rectangle.getAttribute('aria-pressed'),'true');
  await page.keyboard.press('Escape');await page.waitForFunction(()=>!state.cutMode);
  assert.equal(await rectangle.getAttribute('aria-pressed'),'false');
  await rectangle.click();await page.waitForFunction(()=>state.cutMode);
  const board=await page.locator('#artboard').boundingBox();
  await page.mouse.move(board.x+board.width*.6,board.y+board.height*.6);await page.mouse.down();
  await page.mouse.move(board.x+board.width*.8,board.y+board.height*.8,{steps:4});await page.mouse.up();
  await page.keyboard.press('Enter');await page.waitForFunction(()=>atlasLocalHost.getSlots().length===1&&!state.cutMode);
  assert.ok(await page.evaluate(()=>slots[0].w>=12&&slots[0].h>=12));
  assert.equal(await rectangle.getAttribute('aria-pressed'),'false');
  await page.evaluate(async()=>{await atlasLocalHost.saveDocument();slots.splice(0);build();await atlasLocalHost.saveDocument();await atlasLocalEditor.reload();});
  await rectangle.click();await page.waitForFunction(()=>state.cutMode);
  await page.locator('[data-tool=hand]').click();await page.waitForFunction(()=>state.panMode&&!state.cutMode);
  assert.equal(await rectangle.getAttribute('aria-pressed'),'false');
  await page.locator('[data-tool=select]').click();await page.waitForFunction(()=>!state.panMode);
  await page.evaluate(async()=>{
   slots.push({id:'01',name:'上层',meta:'scene',x:200,y:200,w:240,h:240,z:1,ai:{protected_boxes:[]}},
    {id:'02',name:'下层',meta:'scene',x:180,y:180,w:300,h:300,z:2,ai:{protected_boxes:[]}},
    {id:'03',name:'待生成',meta:'scene',x:500,y:500,w:100,h:100,z:3,ai:{protected_boxes:[]}});
   state.selected=0;build();select(0,false);await atlasLocalHost.saveDocument();await atlasLocalEditor.reload();
  });
  assert.equal(await page.locator('.atlas-edit-layer').count(),3);assert.equal(await page.locator('#atlasLayerCount').textContent(),'3');
  assert.match(await page.locator('#atlasLayers').textContent(),/待编辑/);
  await page.evaluate(async()=>{
   const base='/api/atlas/documents/'+atlasLocalHost.getDocument().document_id+'/local';
   for(const [sid,color,size] of [['SLOT_02','#ff0000',300],['SLOT_01','#0000ff',240]]){
    const c=document.createElement('canvas');c.width=c.height=size;const ctx=c.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,size,size);
    const body=new FormData();body.append('image',await new Promise(r=>c.toBlob(r,'image/png')),'result.png');body.append('expected_revision',atlasLocalEditor.getState().revision);body.append('auto_apply','true');
    const r=await fetch(base+'/layers/'+sid+'/import',{method:'POST',body});if(!r.ok)throw Error(await r.text());await atlasLocalEditor.reload();
   }
  });
  await page.waitForFunction(()=>AtlasLayers.snapshot().preview.ready);
  assert.equal(await page.locator('.atlas-edit-layer').count(),3);assert.equal(await page.locator('#atlasLayerCount').textContent(),'3');
  assert.equal(await page.locator('.atlas-edit-layer[data-id=SLOT_03]').count(),1);
  const upper=()=>page.locator('.atlas-edit-layer[data-id=SLOT_01]');
  let a,b;
  async function flush(){await page.evaluate(()=>AtlasLayers.flush());await page.waitForFunction(()=>!AtlasLayers.maskTools.snapshot().pending);}
  async function pixel(x=300,y=300){return page.evaluate(async({x,y})=>{const r=await fetch(atlasLocalEditor.getState().export_url),image=await createImageBitmap(await r.blob()),c=document.createElement('canvas');c.width=image.width;c.height=image.height;c.getContext('2d').drawImage(image,0,0);return [...c.getContext('2d').getImageData(x,y,1,1).data];},{x,y});}
  async function at(x,y){const r=await page.locator('#artboard').boundingBox(),d=await page.evaluate(()=>atlasLocalHost.getDocument());return{x:r.x+x/d.width*r.width,y:r.y+y/d.height*r.height};}
  async function clickPixel(x,y){const p=await at(x,y);await page.mouse.click(p.x,p.y);await flush();}
  assert.deepEqual(await pixel(),[0,0,255,255]);
  await upper().locator('[data-action=mask]').click();await page.waitForFunction(()=>AtlasLayers.maskTools.snapshot().loaded&&AtlasLayers.maskTools.snapshot().editing);
  // 闭合套索/椭圆选区可填充，Ctrl+D 清除选区。
  await page.locator('#atlasMaskWhite').click();await flush();await page.locator('[data-tool=lasso]').click();
  const points=await Promise.all([[270,270],[330,270],[330,330],[270,330],[270,270]].map(([x,y])=>at(x,y)));
  await page.mouse.move(points[0].x,points[0].y);await page.mouse.down();for(const p of points.slice(1))await page.mouse.move(p.x,p.y,{steps:3});await page.mouse.up();
  await page.locator('#atlasMaskFillBlack').click();await flush();assert.deepEqual(await pixel(),[255,0,0,255]);
  await page.locator('#atlasMaskOptions b').click();await page.keyboard.press('Control+d');assert.equal(await page.locator('#atlasMaskFillBlack').isEnabled(),false);
  await page.locator('[data-tool=ellipse]').click();a=await at(280,280);b=await at(320,320);await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(b.x,b.y,{steps:3});await page.mouse.up();
  await page.locator('#atlasMaskFillWhite').click();await flush();assert.deepEqual(await pixel(),[0,0,255,255]);
  await page.locator('#atlasMaskDeselect').click();
  // 保存新草稿不移除仍在显示的历史完成图层。
  await page.evaluate(async()=>{const state=atlasLocalEditor.getState(),base='/api/atlas/documents/'+atlasLocalHost.getDocument().document_id+'/local';const r=await fetch(base+'/drafts/SLOT_01',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({prompt:'下一轮修改草稿',target:'region',expected_revision:state.drafts.SLOT_01?.revision||0})});if(!r.ok)throw Error(await r.text());await atlasLocalEditor.reload();});
  assert.equal(await page.locator('.atlas-edit-layer').count(),3);assert.equal(await page.evaluate(()=>atlasLocalEditor.getState().candidates.find(c=>c.id===atlasLocalEditor.getState().active.SLOT_01).stale),true);
  await page.locator('[data-tool=brush]').click();await page.waitForFunction(()=>AtlasLayers.maskTools.snapshot().loaded);
  assert.equal(await page.locator('#atlasToolRail').isVisible(),true);
  await page.locator('#atlasMaskSize').fill('50');await clickPixel(300,300);
  assert.deepEqual(await pixel(),[255,0,0,255]);assert.deepEqual(await pixel(230,230),[0,0,255,255]);
  let historyRevision=await page.evaluate(()=>atlasLocalEditor.getState().revision);await page.locator('#atlasLayerUndo').click();await page.waitForFunction(r=>atlasLocalEditor.getState().revision>r,historyRevision);
  assert.deepEqual(await pixel(),[0,0,255,255]);
  historyRevision=await page.evaluate(()=>atlasLocalEditor.getState().revision);await page.locator('#atlasLayerRedo').click();await page.waitForFunction(r=>atlasLocalEditor.getState().revision>r,historyRevision);assert.deepEqual(await pixel(),[255,0,0,255]);
  await page.locator('[data-tool=eraser]').click();await clickPixel(300,300);assert.deepEqual(await pixel(),[0,0,255,255]);
  await page.locator('#atlasMaskBlack').click();await flush();assert.deepEqual(await pixel(),[255,0,0,255]);
  await page.locator('#atlasMaskDisable').click();await flush();assert.deepEqual(await pixel(),[0,0,255,255]);
  assert.equal(await page.evaluate(()=>atlasLocalEditor.getState().layers.SLOT_01.mask_enabled),false);
  await page.locator('#atlasMaskDisable').click();await flush();assert.deepEqual(await pixel(),[255,0,0,255]);
  await page.locator('#atlasMaskInvert').click();await flush();assert.deepEqual(await pixel(),[0,0,255,255]);
  await rectangle.click();await page.waitForFunction(()=>AtlasLayers.maskTools.snapshot().tool==='rect');
  await page.locator('#atlasMaskOptions b').click();await page.keyboard.press('m');
  await page.waitForFunction(()=>AtlasLayers.maskTools.snapshot().tool==='rect');
  assert.equal(await page.evaluate(()=>state.cutMode),false);assert.equal(await page.evaluate(()=>slots.length),3);
  a=await at(270,270);b=await at(330,330);
  await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(b.x,b.y,{steps:4});await page.mouse.up();
  assert.equal(await page.locator('#atlasMaskFillBlack').isEnabled(),true);await page.locator('#atlasMaskFillBlack').click();await flush();
  assert.deepEqual(await pixel(),[255,0,0,255]);assert.deepEqual(await pixel(240,240),[0,0,255,255]);
  await page.locator('#atlasMaskDeselect').click();await page.locator('#atlasMaskGray').click();
  assert.equal(await page.locator('#atlasLayerMask').getAttribute('data-view'),'gray');
  await page.locator('#atlasMaskOverlay').click();
  // 输入框不触发工具快捷键，画布恢复焦点后 B/E/X/[ ] 生效。
  await page.locator('#atlasMaskSize').focus();await page.keyboard.press('b');
  assert.equal(await page.evaluate(()=>AtlasLayers.maskTools.snapshot().tool),'rect');
  await page.locator('#atlasMaskOptions b').click();await page.keyboard.press('b');
  await page.waitForFunction(()=>AtlasLayers.maskTools.snapshot().tool==='brush');
  await page.keyboard.press('x');assert.equal(await page.evaluate(()=>AtlasLayers.maskTools.snapshot().foreground),255);
  await clickPixel(300,300);assert.deepEqual(await pixel(),[0,0,255,255]);
  // 快速连续笔画，等待网络期间切层：每笔绑定原文档/图层。
  await page.keyboard.press('x');await page.locator('#atlasMaskSize').fill('24');await page.locator('#atlasMaskOptions b').click();
  a=await at(280,280);b=await at(340,340);await page.mouse.click(a.x,a.y);await page.mouse.click(b.x,b.y);
  await page.locator('.atlas-edit-layer[data-id=SLOT_02] [data-action=mask]').click();await flush();
  assert.deepEqual(await pixel(280,280),[255,0,0,255]);assert.deepEqual(await pixel(340,340),[255,0,0,255]);
  assert.equal(await page.evaluate(()=>!!atlasLocalEditor.getState().layers.SLOT_02.mask_id),false);
  await upper().locator('[data-action=mask]').click({modifiers:['Alt']});await page.waitForFunction(()=>AtlasLayers.maskTools.snapshot().view==='gray');
  await upper().locator('[data-action=mask]').click({modifiers:['Shift']});await flush();assert.deepEqual(await pixel(280,280),[0,0,255,255]);
  await upper().locator('[data-action=mask]').click({modifiers:['Shift']});await flush();assert.deepEqual(await pixel(280,280),[255,0,0,255]);
  await page.reload();await page.waitForFunction(()=>atlasLocalEditor?.getState()?.layers?.SLOT_01?.mask_id&&AtlasLayers.snapshot().preview.ready);
  assert.equal(await page.locator('.atlas-edit-layer').count(),3);assert.deepEqual(await pixel(280,280),[255,0,0,255]);
  await upper().locator('[data-action=mask]').click();await page.waitForFunction(()=>AtlasLayers.maskTools.snapshot().loaded);await page.locator('#atlasMaskDelete').click();await flush();assert.deepEqual(await pixel(280,280),[0,0,255,255]);
  // 软边/不透明度使用灰度 alpha，导出保持半透明混合。
  await page.locator('[data-tool=brush]').click();await page.locator('#atlasMaskSize').fill('80');
  await page.locator('#atlasMaskHardness').fill('0');await page.locator('#atlasMaskOpacity').fill('50');await clickPixel(300,300);
  const center=await pixel(),edge=await pixel(330,300);assert.ok(center[0]>100&&center[0]<160,JSON.stringify(center));assert.ok(edge[0]>0&&edge[0]<center[0],JSON.stringify(edge));
  await page.locator('#atlasMaskWhite').click();await flush();
  await page.locator('#atlasMaskHardness').fill('100');a=await at(280,300);b=await at(320,300);await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(b.x,b.y,{steps:12});await page.mouse.move(a.x,a.y,{steps:12});await page.mouse.up();await flush();
  const overlap=await pixel();assert.ok(overlap[0]>=126&&overlap[0]<=129,'同一笔内不透明度不能反复叠加：'+overlap);await page.locator('#atlasMaskWhite').click();await flush();
  await page.locator('#atlasMaskHardness').fill('100');await page.locator('#atlasMaskOpacity').fill('100');await page.locator('#atlasMaskSize').fill('40');
  // 取消笔画恢复起笔快照，不增加服务器修订。
  const revision=await page.evaluate(()=>atlasLocalEditor.getState().revision);a=await at(300,300);await page.mouse.move(a.x,a.y);await page.mouse.down();await page.keyboard.press('Escape');await page.mouse.up();await flush();
  assert.equal(await page.evaluate(()=>atlasLocalEditor.getState().revision),revision);assert.deepEqual(await pixel(),[0,0,255,255]);
  // 上传期间快速改变显隐，不得以旧配置丢弃新蒙版，也不得丢失第二次点击。
  let delay=true;await page.route('**/local/layers/SLOT_01/mask',async route=>{if(delay)await new Promise(r=>setTimeout(r,350));await route.continue();});
  await page.mouse.click(a.x,a.y);await upper().locator('[data-action=eye]').click();await upper().locator('[data-action=eye]').click();await flush();delay=false;
  assert.equal(await page.evaluate(()=>atlasLocalEditor.getState().layers.SLOT_01.visible),true);assert.deepEqual(await pixel(),[255,0,0,255]);await page.unroute('**/local/layers/SLOT_01/mask');
  // 失败笔画跨图层保留，恢复连接后显式刷新可重试，不串写。
  await page.locator('#atlasMaskWhite').click();await flush();let reject=true;
  await page.route('**/local/layers/SLOT_01/mask',route=>reject?route.fulfill({status:503,json:{detail:'测试：蒙版保存失败'}}):route.continue());
  await page.waitForFunction(()=>AtlasLayers.maskTools.snapshot().loaded);a=await at(300,300);await page.mouse.click(a.x,a.y);await page.waitForFunction(()=>AtlasLayers.maskTools.snapshot().dirty&&AtlasLayers.maskTools.snapshot().recoverable>0);
  await page.locator('.atlas-edit-layer[data-id=SLOT_02] [data-action=image]').click();await page.waitForFunction(()=>AtlasLayers.maskTools.snapshot().recoverable>0&&!AtlasLayers.maskTools.snapshot().pending);
  reject=false;await flush();await page.unroute('**/local/layers/SLOT_01/mask');assert.deepEqual(await pixel(),[255,0,0,255]);
  await upper().locator('[data-action=mask]').click();await page.waitForFunction(()=>AtlasLayers.maskTools.snapshot().loaded&&AtlasLayers.maskTools.snapshot().editing);
  for(const viewport of [{width:1560,height:1050},{width:1050,height:820},{width:600,height:850}]){
   await page.setViewportSize(viewport);await page.waitForTimeout(250);
   const boxes=await page.evaluate(()=>{const a=document.querySelector('#atlasToolRail').getBoundingClientRect(),b=document.querySelector('#canvasArea').getBoundingClientRect();return {rail:a.width,canvas:b.width,overlap:a.right>b.left+1};});assert.ok(boxes.rail>=40&&boxes.canvas>100&&!boxes.overlap,JSON.stringify(boxes));
   const output=path.resolve('.codex-artifacts/atlas-ps-mask');await fs.mkdir(output,{recursive:true});await page.screenshot({path:path.join(output,`editor-${viewport.width}.png`),fullPage:true});
   await page.locator('#maskBtn').scrollIntoViewIfNeeded();await page.locator('#maskBtn').click();await page.waitForTimeout(50);
   const menu=await page.locator('#maskMenu').boundingBox(),body=await page.locator('.atlas-canvas-body').boundingBox();assert.ok(menu.x>=body.x&&menu.x+menu.width<=body.x+body.width+1&&menu.y>=body.y-1&&menu.y+menu.height<=body.y+body.height+1,JSON.stringify({menu,body}));await page.locator('#maskBtn').click();
  }
  assert.deepEqual(errors,[]);assert.deepEqual(requests,[]);console.log(JSON.stringify({passed:true,errors,modelRequests:requests.length}));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
