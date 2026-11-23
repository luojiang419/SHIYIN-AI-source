const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const base=process.env.CANVAS_TRANSCODE_TEST_URL||'http://127.0.0.1:8994';
(async()=>{
    const browser=await chromium.launch();
    try{
        const page=await browser.newPage({serviceWorkers:'block'});const credentials={account:'videotranscode333',password:'video-transcode-test'};
        if((await page.request.post(base+'/api/account/register',{data:credentials})).status()!==201)await page.request.post(base+'/api/account/login',{data:credentials});
        const {canvas}=await (await page.request.post(base+'/api/canvases',{data:{title:'后台视频播放版本验收',kind:'classic'}})).json();
        const id='b'.repeat(24),times=[];
        await page.route('**/api/ai/upload',r=>r.fulfill({json:{files:[{url:'/assets/input/source.mov',name:'clip.mov',kind:'video',transcode:{id,status:'pending'}}]}}));
        await page.route('**/api/media-preview?**',r=>r.fulfill({contentType:'image/png',body:fs.readFileSync('.codex-tmp/task333/upload-sample.png')}));
        await page.route('**/api/media-transcodes/'+id,r=>{
            times.push(Date.now());return r.fulfill({json:{id,status:times.length===1?'processing':'ready',preview_url:times.length===1?undefined:'/assets/input/proxy.mp4',preview_media_revision:'123-456'}});
        });
        await page.goto(base+'/api/health');await page.setContent('<iframe id="editor" data-route-active="1" style="width:1200px;height:850px"></iframe>');
        await page.evaluate(id=>{document.getElementById('editor').src='/static/canvas.html?id='+id;},canvas.id);
        const frame=page.frames().find(f=>f.parentFrame());
        await frame.waitForFunction(()=>typeof uploadMediaFiles==='function'&&window.CanvasEngine?.active&&eval('canvas?.id')&&!canvasEntryPreparing);
        await frame.evaluate(()=>{stopCanvasRemotePolling();const el=document.createElement('input');el.type='file';el.id='movie-input';document.body.append(el);});
        await frame.locator('#movie-input').setInputFiles({name:'clip.mov',mimeType:'video/quicktime',buffer:Buffer.from('test-video')});
        await frame.evaluate(()=>uploadMediaFiles([...document.getElementById('movie-input').files],{x:0,y:0}));
        await frame.waitForFunction(()=>nodes.some(n=>n.mediaTranscode?.id),null,{timeout:1000});
        await page.waitForTimeout(150);
        await page.evaluate(()=>{const f=document.getElementById('editor');f.dataset.routeActive='0';f.contentWindow.postMessage({type:'studio-route-active',active:false},location.origin);});
        await frame.waitForFunction(()=>nodes.some(n=>n.previewUrl==='/assets/input/proxy.mp4'),null,{timeout:18000});
        assert.equal(times.length,2);assert.ok(times[1]-times[0]>=14500,'隐藏转换任务没有降频');
        assert.equal(await frame.evaluate(()=>nodes.find(n=>n.type==='image').url),'/assets/input/source.mov','覆盖了原视频地址');
        assert.equal(await frame.evaluate(()=>canvasSessionSuspended),true);
        await page.evaluate(()=>{const f=document.getElementById('editor');f.dataset.routeActive='1';f.contentWindow.postMessage({type:'studio-route-active',active:true},location.origin);});
        await frame.waitForFunction(()=>document.querySelector('#nodes img[data-original-src="/assets/input/proxy.mp4"]'));
        assert.equal(await frame.evaluate(()=>JSON.stringify(serializableCanvasNodes()).includes('blob:')),false);
        console.log(JSON.stringify({ok:true,polls:times.length,interval:times[1]-times[0],originalKept:true}));
    }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
