const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const path=require('node:path');
(async()=>{
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage({viewport:{width:355,height:650}});
  page.setDefaultTimeout(4000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{
    const fixture=window.fixture={running:0,max:0,loaded:0,full:0,ready:false,account:"testA"};
    const works=Array.from({length:80},(_,i)=>({id:String(i),name:'测试图片 '+i,url:'/assets/'+i+'.png',preview_url:'/api/media-preview?w=512&url='+i+'&rev=1'}));
    const modules={
      process:{env:{LOCALAPPDATA:'local'}},path:{join:(...parts)=>parts.join('/')},
      fs:{readFileSync:()=>JSON.stringify({port:18968,key:'a'.repeat(64)})},
      buffer:{Buffer:{byteLength:s=>s.length,concat:chunks=>chunks[0]}},
      http:{request:({path,headers},cb)=>({setTimeout(){},on(){},async end(){
        let data='{}',statusCode=200;
        if(path==='/api/photoshop/session'){
          if(!fixture.account)statusCode=401;
          data=JSON.stringify({account:fixture.account,session:fixture.account});
        }else if(headers['X-Shiying-Session']!==fixture.account)statusCode=409;
        if(path.startsWith('/api/works')){
          if(!path.includes('indexed-page')){
            fixture.full++;
            if(!fixture.ready)await new Promise(r=>fixture.release=r);
            fixture.ready=true;
          }
          data=JSON.stringify({works:fixture.ready?[{id:'new',url:'/assets/new.png',name:'新作品'},...works]:works});
        }else if(path.startsWith('/api/media-preview')){
          fixture.max=Math.max(fixture.max,++fixture.running);
          await new Promise(r=>setTimeout(r,50));
          fixture.running--;fixture.loaded++;
          const c=document.createElement('canvas');c.width=c.height=96;
          const g=c.getContext('2d');g.fillStyle='#367889';g.fillRect(0,0,96,96);
          g.fillStyle='#ff9944';g.beginPath();g.arc(48,48,32,0,7);g.fill();
          data=await new Promise(resolve=>c.toBlob(resolve));
        }
        const events={};cb({headers:{},statusCode,on:(k,v)=>events[k]=v});events.data(data);events.end();
      }})}
    };
    window.cep_node={require:k=>modules[k]};
  });
  const root=process.argv[2]||'tools/plugins/photoshop-works/extension';
  const start=Date.now();await page.goto(pathToFileURL(path.resolve(root,'index.html')).href);
  assert.equal(await page.locator('form,input[type=password]').count(),0);
  await page.waitForFunction(()=>document.querySelector('#identity').textContent.includes('testA'));
  await page.waitForFunction(()=>document.querySelector('#grid img')?.naturalWidth);
  console.log('首图毫秒',Date.now()-start);
  assert.equal(await page.locator('#grid button').count(),24);
  await page.click('#grid button:nth-child(2)');
  await page.click('#more');
  assert.equal(await page.locator('#grid button').count(),48);
  await page.evaluate(()=>fixture.release());
  await page.waitForFunction(()=>document.querySelector('#grid button').title==='新作品');
  assert.equal(await page.locator('.selected').getAttribute('title'),'测试图片 1');
  for(const [width,height] of [[355,650],[440,800],[275,480],[600,900]]){
    await page.setViewportSize({width,height});
    await page.waitForTimeout(240);
    const metrics=await page.evaluate(()=>{
      const g=document.querySelector('#grid'),cards=[...g.children].map(c=>c.getBoundingClientRect());
      return [cards.every(c=>c.height===130),g.scrollHeight>g.clientHeight,cards.every((c,i)=>cards.slice(i+1).every(b=>b.top>=c.bottom||b.left>=c.right)),g.getBoundingClientRect().bottom<=document.querySelector('#more').getBoundingClientRect().top,fixture.max,fixture.loaded];
    });
    console.log(width,height,metrics);assert.deepEqual(metrics.slice(0,4),[true,true,true,true]);assert.ok(metrics[4]<=3&&metrics[5]<48);
    if(width===355&&process.env.PANEL_PREVIEW)await page.screenshot({path:process.env.PANEL_PREVIEW});
  }
  await page.locator('#grid button').last().scrollIntoViewIfNeeded();
  await page.waitForFunction(()=>document.querySelector('#grid button:last-child img').naturalWidth);
  await page.evaluate(()=>{fixture.account='testB';window.dispatchEvent(new Event('focus'));});
  await page.waitForFunction(()=>document.querySelector('#identity').textContent.includes('testB'));
  assert.equal(await page.locator('.selected').count(),0);
  await page.evaluate(()=>{fixture.account='';window.dispatchEvent(new Event('focus'));});
  await page.waitForSelector('#waiting');
  assert.equal(await page.locator('#grid button').count(),0);
  await page.evaluate(()=>{fixture.account='testC';});
  await page.waitForFunction(()=>document.querySelector('#identity').textContent.includes('testC'));
  await page.waitForSelector('#grid button');
  for(const [w,h] of [[4500,4500],[3001,6017],[9600,640],[640,480]]){
    const result=await page.evaluate(async([w,h])=>{
      const c=document.createElement('canvas');c.width=w;c.height=h;
      const decoded=await decode(await new Promise(resolve=>c.toBlob(resolve)));
      return [decoded.width,decoded.height,decoded.originalWidth,decoded.originalHeight];
    },[w,h]);
    const [width,height]=result;
    assert.deepEqual(result.slice(2),[w,h]);
    assert.ok(width*height<=8388608&&Math.max(width,height)<=4096);
    assert.ok(Math.abs(width*h-height*w)<=w+h);
    if(w===640)assert.deepEqual(result,[640,480,640,480]);
  }
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
})();
