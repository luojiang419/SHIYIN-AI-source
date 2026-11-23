const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');
const base=process.env.CANVAS_SELECTED_TEST_URL||'http://127.0.0.1:8993';
const sample=path.resolve(process.env.CANVAS_SELECTED_SAMPLE||'本地资料/测试/任务333/selected-large.png');
const fixturePath=path.resolve('.codex-tmp/task333/selected-media-fixture.json');
(async()=>{
    const browser=await chromium.launch();
    try{
        const page=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:1,serviceWorkers:'block'});
        const credentials={account:'selected333',password:'selected-preview-test'};
        if((await page.request.post(base+'/api/account/register',{data:credentials})).status()!==201)await page.request.post(base+'/api/account/login',{data:credentials});
        let file;
        if(fs.existsSync(fixturePath)){
            const old=JSON.parse(fs.readFileSync(fixturePath));if((await page.request.head(base+old.url)).status()===200)file=old;
        }
        if(!file){
            const uploaded=await page.request.post(base+'/api/ai/upload',{multipart:{files:{name:'large.png',mimeType:'image/png',buffer:fs.readFileSync(sample)}}});
            assert.equal(uploaded.status(),200);file=(await uploaded.json()).files[0];fs.writeFileSync(fixturePath,JSON.stringify(file));
        }
        const {canvas}=await (await page.request.post(base+'/api/canvases',{data:{title:'选中大图预览验收',kind:'classic'}})).json();
        await page.goto(base+'/static/canvas.html?id='+canvas.id);await page.waitForFunction(()=>typeof render==='function'&&window.CanvasEngine?.active&&eval('canvas?.id')&&!canvasEntryPreparing);
        await page.evaluate(file=>{stopCanvasRemotePolling();viewport.x=20;viewport.y=20;viewport.scale=1;nodes=[{id:'large',type:'image',url:file.url,name:'large.png',x:0,y:0,w:300,h:300}];connections=[];render();applyViewport();},file);
        await page.waitForFunction(()=>canvasNodeDomIndex.get('large')?.querySelector('img')?.complete);
        const originals=[],previews=[],cacheHeaders=[];let metadata=0;
        page.on('response',async response=>{const u=new URL(response.url());if(u.pathname==='/api/media-preview'&&['1024','2048'].includes(u.searchParams.get('w'))){const headers=await response.allHeaders();cacheHeaders.push(headers['cache-control']||'');}});
        page.on('request',r=>{const u=new URL(r.url());if(u.pathname===file.url)originals.push(r.url());if(u.pathname==='/api/media-preview')previews.push(u);if(u.pathname==='/api/media-metadata')metadata++;});
        await page.evaluate(()=>{selected.clear();selected.add('large');refreshSelectionVisuals();});
        await page.waitForTimeout(900);
        assert.equal(originals.length,0,'选中节点下载了原图');
        assert.ok(previews.some(u=>u.searchParams.get('w')==='1024'),'未使用1024档选中预览');
        await page.evaluate(()=>{nodes[0].w=1500;refreshNodes(['large']);});
        await page.waitForTimeout(900);
        assert.equal(originals.length,0);assert.ok(previews.some(u=>u.searchParams.get('w')==='2048'),'大尺寸节点未使用2048档');
        assert.ok(previews.filter(u=>['1024','2048'].includes(u.searchParams.get('w'))).every(u=>/^[a-f0-9]+-[a-f0-9]+$/.test(u.searchParams.get('rev')||'')),'选中预览没有内容版本');
        assert.ok(metadata<=2,'同一节点重复读取元数据');
        assert.ok(cacheHeaders.length&&cacheHeaders.every(value=>value.includes('immutable')),'内容版本预览未启用长缓存');
        assert.deepEqual(await page.evaluate(()=>[nodes[0].natural_w,nodes[0].natural_h]),[4000,3000]);
        console.log(JSON.stringify({ok:true,originalBytes:fs.statSync(sample).size,originalRequests:originals.length,previewWidths:[...new Set(previews.map(u=>u.searchParams.get('w')))],metadata}));
    }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
