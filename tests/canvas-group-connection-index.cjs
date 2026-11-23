const {chromium}=require('playwright');const assert=require('node:assert/strict');
const base=process.env.CANVAS_GROUP_INDEX_TEST_URL||'http://127.0.0.1:8997';
(async()=>{
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage({serviceWorkers:'block'});
  const credentials={account:'groupindex333',password:'group-index-fixture'};
  if((await page.request.post(base+'/api/account/register',{data:credentials})).status()!==201)await page.request.post(base+'/api/account/login',{data:credentials});
  const {canvas}=await(await page.request.post(base+'/api/canvases',{data:{title:'组输入索引验证',kind:'classic'}})).json();
  await page.goto(base+'/static/canvas.html?id='+canvas.id);await page.waitForFunction(()=>CanvasSessionLifecycle.state().id&&!canvasEntryPreparing);
  const result=await page.evaluate(()=>{
   stopCanvasRemotePolling();
   nodes=Array.from({length:500},(_,i)=>({id:'n'+i,type:i<83?'output':'image',x:i%25*500,y:Math.floor(i/25)*500,w:300,h:180,images:[],items:[]}));
   connections=Array.from({length:1000},(_,i)=>({from:'n'+(83+i%417),to:'unknown'+i}));
   let scans=0;const filter=connections.filter;connections.filter=function(fn){return filter.call(this,(...args)=>{scans++;return fn(...args);});};
   CanvasPlatformGroups.prepare();const fullScans=scans;
   const url='/assets/input/fixture.png';
   nodes=[{id:'a',type:'output',x:0,y:0,w:300,h:180,images:[],items:['removed'],platformMedia:[{key:'old',id:'removed',url}]},
    {id:'b',type:'group',x:700,y:0,w:300,h:180,items:[]},
    {id:'removed',type:'image',x:20,y:50,w:240,h:240,url,platformOwnerId:'a',platformMediaKey:'old'}];
   connections=[{id:'edge',from:'removed',to:'b'}];
   CanvasPlatformGroups.prepare();
   return {fullScans,remaining:connections.length,childRemoved:!nodes.some(n=>n.id==='removed'),laterGroupType:nodes.find(n=>n.id==='b').type};
  });
  assert.equal(result.fullScans,0);assert.equal(result.remaining,0);assert.ok(result.childRemoved);assert.equal(result.laterGroupType,'group');
  console.log(JSON.stringify({ok:true,...result}));
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
