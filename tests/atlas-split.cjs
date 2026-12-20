const {chromium}=require('playwright');
const assert=require('node:assert/strict');
(async()=>{
 const b=await chromium.launch({headless:!process.env.SHOW_SPLIT});
 try{
 const p=await b.newPage({viewport:{width:1440,height:900}});
 p.on('pageerror',e=>console.log(e.message));p.setDefaultTimeout(6000);
 await p.goto(process.env.ATLAS_TEST_URL||'http://127.0.0.1:8950/');
 await p.waitForFunction(()=>window.atlasKeepSplitSource&&!document.querySelector('#templateInput').disabled);
 const [alpha,opaque]=await p.evaluate(()=>{
   const c=document.createElement('canvas');c.width=800;c.height=500;
   const g=c.getContext('2d');g.fillStyle='#ff924f';g.beginPath();g.arc(200,200,90,0,Math.PI*2);g.fill();
   g.fillStyle='#60bdad';g.fillRect(470,150,150,150);
   const a=c.toDataURL();g.globalCompositeOperation='destination-over';g.fillStyle='#f1ede0';g.fillRect(0,0,800,500);
   return [a,c.toDataURL()];
 });
 let calls=0;
 const model='nano-banana-3';
 await p.route('**/api/runtime/image-models/grsai',r=>r.fulfill({json:{provider:{id:'grsai',image_generation_ready:true,image_models:[model]}}}));
 await p.route('**/api/online-image',r=>{
   calls++;assert.equal(r.request().postDataJSON().model,model);
   return r.fulfill({json:{provider_id:'grsai',model,images:[alpha]}});
 });
 const upload=async url=>{
   const old=await p.evaluate(()=>atlasLocalHost.getDocument()?.document_id);
   await p.setInputFiles('#templateInput',{name:'objects.png',mimeType:'image/png',buffer:Buffer.from(url.split(',')[1],'base64')});
   await p.waitForFunction(id=>atlasLocalHost.getDocument()?.width===800&&atlasLocalHost.getDocument().document_id!==id,old);
   await p.click('#atlasSplit');await p.waitForSelector('#artboard #atlasSplitSurface:not([hidden])');
 };
 const count=()=>p.locator('#atlasLayers article.object-row').count();
 const act=id=>p.click(({undo:'#atlasLayerUndo',redo:'#atlasLayerRedo',export:'#atlasExport'})[id]||'#atlasObjectTools [data-do='+id+']');
 await upload(alpha);assert.equal(await count(),2);assert.equal(calls,0);
 await act('close');await upload(opaque);assert.equal(await count(),3);assert.equal(calls,1);
 await p.waitForTimeout(800);
 const box=await p.locator('#artboard #atlasSplitSurface').boundingBox();
 const move=(x,y)=>p.mouse.move(box.x+x*box.width/800,box.y+y*box.height/500,{steps:5});
 const pixel=(x,y)=>p.evaluate(([x,y])=>[...document.querySelector('#artboard #atlasSplitSurface').getContext('2d').getImageData(x,y,1,1).data],[x,y]);
 await move(200,200);await p.mouse.down();await move(330,350);await p.mouse.up();
 assert.deepEqual(await pixel(330,350),[255,146,79,255]);
 assert.deepEqual(await pixel(200,200),[241,237,224,255]);
 assert.equal(await p.locator('dialog[open]').count(),0);
 await p.keyboard.press('Control+z');assert.equal((await pixel(200,200))[0],255);
 await p.click('#redoBtn');assert.equal((await pixel(330,350))[0],255);
 await p.locator('#atlasLayers .object-row').first().click();
 assert.equal(await p.locator('#atlasObjectTools input[aria-label]').inputValue(),'对象 2');
 await p.locator('#atlasLayers .object-row').nth(1).click();
 await act('undo');assert.equal((await pixel(200,200))[0],255);
 await act('redo');await act('copy');assert.equal(await count(),4);await act('remove');
 await act('cut');await move(220,240);await p.mouse.down();await move(330,440);await p.mouse.up();
 assert.equal(await count(),4);await act('undo');
 const adjust=async(key,value)=>p.locator('#atlasObjectTools [data-key='+key+']').evaluate((el,v)=>{
   el.value=v;for(const type of ['input','change'])el.dispatchEvent(new Event(type,{bubbles:true}));
 },value);
 await adjust('scale',80);await adjust('angle',35);await adjust('opacity',50);
 assert.equal((await pixel(330,350))[0],248);
 await act('down');await act('up');
 await act('close');await p.reload();
 await p.waitForFunction(()=>window.atlasLocalHost?.getDocument()?.width===800);
 await p.waitForSelector('#artboard #atlasSplitSurface:not([hidden])');
 assert.equal(await count(),3);assert.equal(calls,1);
 assert.equal((await pixel(330,350))[0],248);
 assert.equal(await p.locator('#atlasObjectTools [data-key=angle]').inputValue(),'35');
 await adjust('opacity',100);
 const download=p.waitForEvent('download');await act('export');assert.equal((await download).suggestedFilename(),'atlas-layers.png');
 if(!process.env.SHOW_SPLIT){
   const id=await p.evaluate(()=>atlasLocalHost.getDocument().document_id);
   await act('project');
   await p.waitForFunction(old=>atlasLocalHost.getDocument()?.document_id!==old&&atlasLocalHost.getDocument()?.width===800,id);
   assert.equal(calls,1);
 }
 console.log('PASS',box,calls);
 if(process.env.SHOW_SPLIT){await p.unrouteAll();await p.waitForEvent('close',{timeout:0});}
 }finally{await b.close();}
})();
