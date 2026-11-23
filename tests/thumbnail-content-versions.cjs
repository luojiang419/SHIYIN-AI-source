const {chromium}=require('playwright');const assert=require('node:assert/strict');
const base=process.env.CANVAS_THUMBNAIL_TEST_URL||'http://127.0.0.1:8997';
(async()=>{
 const browser=await chromium.launch();
 try{
  const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'}),page=await context.newPage();
  const credentials={account:'thumbversion333',password:'thumbnail-fixture'};
  if((await page.request.post(base+'/api/account/register',{data:credentials})).status()!==201)assert.equal((await page.request.post(base+'/api/account/login',{data:credentials})).status(),200);
  const image=Buffer.from(await page.evaluate(()=>{const c=document.createElement('canvas');c.width=64;c.height=48;c.getContext('2d').fillRect(0,0,64,48);return c.toDataURL('image/png').split(',')[1];}),'base64');
  const uploaded=await page.request.post(base+'/api/ai/upload',{multipart:{files:{name:'sample.png',mimeType:'image/png',buffer:image}}});assert.equal(uploaded.status(),200);
  const file=(await uploaded.json()).files[0];
  const {canvas}=await(await page.request.post(base+'/api/canvases',{data:{title:'缩略图内容版本',kind:'classic'}})).json();
  const saved=await page.request.put(base+'/api/canvases/'+canvas.id,{data:{title:canvas.title,nodes:[{id:'img',type:'image',url:file.url,mediaRevision:'stale-node-version',natural_w:512,natural_h:512,x:0,y:0,w:520,h:340}],connections:[],viewport:{x:20,y:20,scale:1},logs:[],base_revision:canvas.revision}});assert.equal(saved.status(),200);
  const loaded=await(await page.request.get(base+'/api/canvases/'+canvas.id)).json();
  assert.equal(loaded.media_revisions[file.url],file.media_revision);
  const previews=[];page.on('request',request=>{const url=new URL(request.url());if(url.pathname==='/api/media-preview'&&url.searchParams.get('url')===file.url)previews.push(url);});
  await page.goto(base+'/static/canvas.html?id='+canvas.id);await page.waitForFunction(()=>CanvasSessionLifecycle.state().id&&!canvasEntryPreparing);
  await page.waitForFunction(()=>canvasNodeDomIndex.get('img')?.querySelector('img')?.naturalWidth>0);
  assert.ok(previews.length);assert.ok(previews.every(url=>url.searchParams.get('rev')===file.media_revision),'首批缩略图使用了旧节点版本或URL哈希');
  const asset=await context.newPage();await asset.goto(base+'/static/asset-manager.html');await asset.waitForFunction(()=>typeof assetPreviewUrl==='function'&&window.ShiyinMediaMetadata);
  const assetUrl=await asset.evaluate(({url,revisions})=>{ShiyinMediaMetadata.registerBatch(revisions);return assetPreviewUrl(url,256);},{url:file.url,revisions:loaded.media_revisions});
  const response=await asset.request.get(base+assetUrl);assert.equal(response.status(),200);assert.ok(response.headers()['cache-control'].includes('immutable'));
  const u=new URL(assetUrl,base);assert.equal(u.searchParams.get('w'),'256');assert.equal(u.searchParams.get('rev'),file.media_revision);
  console.log(JSON.stringify({ok:true,canvasWidths:[...new Set(previews.map(url=>url.searchParams.get('w')))],assetWidth:256,contentRevision:true,assetImmutable:true}));
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
