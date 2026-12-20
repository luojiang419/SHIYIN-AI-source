const {chromium}=require('playwright');
const assert=require('node:assert/strict');
(async()=>{
 const b=await chromium.launch();
 try{
 const p=await b.newPage({viewport:{width:1500,height:950}});
 p.on('pageerror',e=>console.log(e.message));p.setDefaultTimeout(8500);
 await p.goto(process.env.ATLAS_TEST_URL||'http://127.0.0.1:8950/');
 await p.waitForFunction(()=>window.atlasLocalEditor&&window.atlasLocalHost&&!document.querySelector('#templateInput').disabled);
 const [base,alpha]=await p.evaluate(()=>{
   const c=document.createElement('canvas');c.width=c.height=512;
   const g=c.getContext('2d');g.fillStyle='#397aa0';g.fillRect(0,0,512,512);
   const base=c.toDataURL();g.clearRect(0,0,512,512);g.fillStyle='orange';g.fillRect(100,100,300,300);
   return [base,c.toDataURL()];
 });
 await p.setInputFiles('#templateInput',{name:'circle.png',mimeType:'image/png',buffer:Buffer.from(base.split(',')[1],'base64')});
 await p.waitForFunction(()=>atlasLocalHost.getDocument()?.width===512);
 await p.evaluate(async()=>{
   slots.push({id:'01',name:'前景',meta:'scene',x:0,y:0,w:512,h:512,z:1,ai:{protected_boxes:[]}});
   state.selected=0;build();select(0,false);await atlasLocalHost.saveDocument();await atlasLocalEditor.reload(atlasLocalHost.getDocument().document_id);
 });
 const model='nano-banana-3';
 await p.route('**/api/runtime/image-models/grsai',r=>r.fulfill({json:{provider:{id:'grsai',image_generation_ready:true,image_models:[model]}}}));
 let result=base;
 await p.route('**/api/online-image',r=>{
   const data=r.request().postDataJSON();
   assert.equal(data.reference_images[0].kind,'image');assert.match(data.reference_images[0].url,/^data:image\/png/);assert.equal(data.model,model);assert.equal(data.provider_id,'grsai');
   return r.fulfill({json:{provider_id:'grsai',model,images:[result]}});
 });
 await p.click('#atlasLayersHandle');await p.click('#atlasTransparent');
 await p.click('#atlasAlpha [data-gen]');
 await p.waitForFunction(()=>document.querySelector('#atlasAlpha').innerText.includes('未检测'));
 assert.ok(await p.isDisabled('#atlasAlpha [data-apply]'));
 result=process.env.ALPHA_SAMPLE?'data:image/png;base64,'+require('fs').readFileSync(process.env.ALPHA_SAMPLE).toString('base64'):alpha;
 await p.click('#atlasAlpha [data-gen]');await p.click('#atlasAlpha [data-apply]');
 await p.waitForSelector('#atlasAlpha',{state:'hidden'});
 console.log(await p.locator('#atlasAlpha [role=status]').textContent());
 await p.waitForFunction(()=>!!atlasLocalEditor.getState()?.active.SLOT_01);
 await p.reload();await p.waitForFunction(()=>!!window.atlasLocalEditor?.getState()?.active.SLOT_01);
 await p.click('#atlasLayersHandle');await p.locator('#atlasLayers article').first().click();
 await p.locator('#atlasLayers input[type=range]').first().evaluate(el=>{
   el.value=50;for(const type of ['input','change'])el.dispatchEvent(new Event(type,{bubbles:true}));
 });
 await p.evaluate(()=>AtlasLayers.flush());
 await p.click('#atlasTransparent');
 await p.waitForSelector('#atlasAlpha[open]');const pixels=await p.evaluate(()=>[0,256].map(i=>document.querySelector('#atlasAlpha canvas').getContext('2d').getImageData(i,i,1,1).data[3]));
 assert.equal(pixels[0],0);assert.ok(Math.abs(pixels[1]-128)<=1);
 const download=p.waitForEvent('download');await p.click('#atlasAlpha [data-save]');
 assert.equal((await download).suggestedFilename(),'SLOT_01-alpha.png');
 console.log('PASS',pixels);
 }finally{await b.close()}
})();
