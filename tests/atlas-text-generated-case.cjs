// 已生成的当前牛仔裤原图案例：只读取现成模型结果，不再提交生成请求。
const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const output=path.resolve('输出/重构视界文本替换-当前牛仔裤-GRSAI-GPT25-20261019');
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const context=await browser.newContext({viewport:{width:1560,height:1050},acceptDownloads:true}),page=await context.newPage(),errors=[],requests=[];
    page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.method()==='POST'&&/canvas-image-tasks|\/jobs\/(run|prepare)$/.test(r.url()))requests.push(r.url());});
    await page.goto('http://127.0.0.1:8963/?text-demo=1&case=grsai-gpt25');
    await page.waitForFunction(()=>window.AtlasTextDemo&&!AtlasTextDemo.snapshot().switching&&AtlasTextDemo.snapshot().layers.some(l=>l.caseId==='grsai-gpt25-jeans-20261019'),{},{timeout:45000});
    const snapshot=await page.evaluate(()=>AtlasTextDemo.snapshot()),layer=snapshot.layers.find(l=>l.caseId==='grsai-gpt25-jeans-20261019');
    assert.equal(layer.repair,'ai');assert.ok(layer.backgroundPatch.startsWith('data:image/png;base64,'));assert.equal(layer.text,'自在阔腿牛仔裤');assert.equal(layer.font,'kaiti');assert.equal(layer.autoFit,false);
    assert.equal(await page.evaluate(()=>atlasLocalHost.getSlots().length),9);assert.equal(await page.locator('#atlasTextLayerList article').count(),1);
    await page.evaluate(()=>AtlasTextDemo.flush());
    const original=await fs.readFile(path.join(output,'original.png'));
    const pixelCheck=await page.evaluate(async({encoded,region})=>{
      const img=new Image();img.src='data:image/png;base64,'+encoded;await img.decode();const c=document.createElement('canvas');c.width=img.width;c.height=img.height;const x=c.getContext('2d');x.drawImage(img,0,0);
      const a=x.getImageData(0,0,c.width,c.height).data,b=document.querySelector('#atlasTextCanvas').getContext('2d').getImageData(0,0,c.width,c.height).data;let outside=0,inside=0;
      for(let y=0;y<c.height;y++)for(let px=0;px<c.width;px++){const i=(y*c.width+px)*4;const differs=[0,1,2,3].some(k=>a[i+k]!==b[i+k]);if(!differs)continue;if(px>=region.x&&px<region.x+region.w&&y>=region.y&&y<region.y+region.h)inside++;else outside++;}
      return {outsideChangedPixels:outside,insideChangedPixels:inside,width:c.width,height:c.height};
    },{encoded:original.toString('base64'),region:layer});
    assert.equal(pixelCheck.outsideChangedPixels,0);assert.ok(pixelCheck.insideChangedPixels>1000);
    const pending=page.waitForEvent('download');await page.locator('#atlasExport').click();await(await pending).saveAs(path.join(output,'replaced.png'));
    await page.screenshot({path:path.join(output,'actual-page-editable.png')});
    await page.getByRole('button',{name:'隐藏文本图层',exact:true}).click();assert.equal(await page.locator('#atlasTextCanvas').isHidden(),true);await page.getByRole('button',{name:'显示文本图层',exact:true}).click();
    const changed='轻松穿出好身形';await page.locator('#atlasTextContent').fill(changed);await page.locator('#atlasTextContent').blur();await page.evaluate(()=>AtlasTextDemo.flush());
    await page.reload();await page.waitForFunction(()=>window.AtlasTextDemo&&AtlasTextDemo.snapshot().layers.some(l=>l.text==='轻松穿出好身形'),{},{timeout:45000});
    await page.waitForFunction(()=>!document.querySelector('#atlasTextPanel').hidden);await page.locator('#atlasTextContent').fill('自在阔腿牛仔裤');await page.locator('#atlasTextContent').blur();await page.evaluate(()=>AtlasTextDemo.flush());
    await page.locator('#atlasTextDone').click();await page.screenshot({path:path.join(output,'actual-page-finished.png')});
    assert.deepEqual(errors,[]);assert.deepEqual(requests,[]);
    const result={status:'passed',source:'当前项目 Collage-03 牛仔裤原图',provider:'grsai',model:'gpt-image-2.5',replacement:'自在阔腿牛仔裤',font:'楷体',fontSize:layer.size,sizeDetection:layer.sizeDetection,...pixelCheck,originalSlotCount:9,editableAfterReload:true,backgroundAndTextHideTogether:true,pageErrors:errors,extraGenerationRequests:requests};
    await fs.writeFile(path.join(output,'ui-verification.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
