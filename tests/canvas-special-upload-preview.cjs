const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const base=process.env.CANVAS_SPECIAL_UPLOAD_TEST_URL||'http://127.0.0.1:8993';
const sample=path.resolve(process.env.CANVAS_UPLOAD_SAMPLE||'.codex-tmp/task333/upload-sample.png');
(async()=>{
    const browser=await chromium.launch();
    try{
        const page=await browser.newPage({viewport:{width:1440,height:1000},serviceWorkers:'block'});const errors=[];page.on('pageerror',e=>errors.push(e.message));
        const credentials={account:'specialupload333',password:'specialupload-test'};
        if((await page.request.post(base+'/api/account/register',{data:credentials})).status()!==201)await page.request.post(base+'/api/account/login',{data:credentials});
        const {canvas}=await (await page.request.post(base+'/api/canvases',{data:{title:'特殊上传即时预览',kind:'classic'}})).json();
        await page.goto(base+'/static/canvas.html?id='+canvas.id);await page.waitForFunction(()=>window.CanvasEngine?.active&&eval('canvas?.id')&&!canvasEntryPreparing);
        await page.evaluate(()=>{
            stopCanvasRemotePolling();viewport.x=20;viewport.y=20;viewport.scale=.7;
            nodes=[{id:'special',type:'angle',x:0,y:0},{id:'ecom',type:'ecom-product',x:600,y:0},{id:'lookbook',type:'lookbook',x:1100,y:0}];connections=[];render();applyViewport();
        });
        let pending;await page.route('**/api/ai/upload',r=>new Promise(resolve=>{pending={release:async fail=>{fail?await r.fulfill({status:500,json:{detail:'模拟失败'}}):await r.continue();resolve();}};}));
        const results=[];
        for(const kind of ['angle','ecom','lookbook']){
            if(kind==='lookbook')await page.evaluate(()=>CanvasLookbookNode.openPicker(nodes.find(n=>n.id==='lookbook'),{}));
            const input=kind==='angle'?page.locator('[data-special-file="angle"]'):kind==='ecom'?page.locator('[data-ecom-file]'):page.locator('[data-lookbook-cover]').first();
            const selector=kind==='angle'?'[data-id="special"] [data-edit-preview]':kind==='ecom'?'[data-id="ecom"] .ecom-node-thumb img':'#lookbookStyleModal .lookbook-card-cover img';
            await input.evaluate(el=>{el.addEventListener('change',()=>{window.__selectedAt=performance.now();},{once:true});});
            await input.setInputFiles(sample);
            await page.waitForFunction(selector=>[...document.querySelectorAll(selector)].some(img=>img.getAttribute('src')?.startsWith('blob:')&&img.complete&&img.naturalWidth>0),selector,{timeout:1000});
            const ms=await page.evaluate(()=>performance.now()-__selectedAt);
            assert.ok(ms<100,kind+'预览延迟'+ms);
            assert.equal(await page.evaluate(()=>JSON.stringify(serializableCanvasNodes()).includes('blob:')),false,'本机预览写入保存数据');
            await page.waitForTimeout(2100);
            assert.equal(await page.evaluate(selector=>[...document.querySelectorAll(selector)].some(img=>img.getAttribute('src')?.startsWith('blob:')),selector),true,'上传完成前丢失预览');
            assert.ok(pending);await pending.release(false);pending=null;
            await page.waitForFunction(selector=>!document.querySelector(selector)?.getAttribute('src')?.startsWith('blob:'),selector);
            results.push({kind,ms});
        }
        await page.locator('[data-lookbook-close]').click();
        const previous=await page.evaluate(()=>nodes.find(n=>n.id==='special').angleSourceUrl);
        await page.locator('[data-special-file="angle"]').setInputFiles(sample);
        await page.waitForFunction(()=>document.querySelector('[data-id="special"] [data-edit-preview]')?.getAttribute('src')?.startsWith('blob:'));
        while(!pending)await page.waitForTimeout(10);
        await pending.release(true);pending=null;
        await page.waitForFunction(()=>!document.querySelector('[data-id="special"] [data-edit-preview]')?.getAttribute('src')?.startsWith('blob:'));
        assert.equal(await page.evaluate(()=>nodes.find(n=>n.id==='special').angleSourceUrl),previous,'上传失败改写了原节点');
        assert.deepEqual(errors,[]);console.log(JSON.stringify({ok:true,results,rollback:true}));
    }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
