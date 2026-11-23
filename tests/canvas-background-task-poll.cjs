const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const base=process.env.CANVAS_BACKGROUND_TEST_URL||'http://127.0.0.1:8993';
(async()=>{
    const browser=await chromium.launch();
    try{
        const page=await browser.newPage({serviceWorkers:'block'});const credentials={account:'background333',password:'background-test'};
        if((await page.request.post(base+'/api/account/register',{data:credentials})).status()!==201)await page.request.post(base+'/api/account/login',{data:credentials});
        const {canvas}=await (await page.request.post(base+'/api/canvases',{data:{title:'隐藏任务完成验收',kind:'classic'}})).json();
        const polls=[];
        await page.route('**/api/canvas-image-tasks/task333-background',r=>{
            polls.push(Date.now());return r.fulfill({json:polls.length===1?{status:'running'}:{status:'succeeded',result:{images:['/assets/input/task333-result.png']}}});
        });
        await page.goto(base+'/api/health');
        await page.setContent('<iframe id="editor" data-route-active="1" style="width:1200px;height:850px"></iframe>');
        await page.evaluate(id=>{document.getElementById('editor').src='/static/canvas.html?id='+id;},canvas.id);
        const frame=page.frames().find(f=>f.parentFrame());await frame.waitForFunction(()=>typeof pollCanvasImageTask==='function'&&window.CanvasEngine?.active&&eval('canvas?.id')&&!canvasEntryPreparing);
        await frame.evaluate(()=>{
            stopCanvasRemotePolling();nodes=[{id:'gen',type:'generator',x:0,y:0},{id:'out',type:'output',x:500,y:0,images:[],_pending:[{id:'pending',canvasTaskId:'task333-background',canvasTaskType:'online-image',startedAt:Date.now(),run:{node:{id:'gen',type:'generator'},refs:[]}}]}];connections=[];render();
            window.__nodesBefore=[...document.querySelectorAll('#nodes .node')];
        });
        await page.evaluate(()=>{const f=document.getElementById('editor');f.dataset.routeActive='0';f.contentWindow.postMessage({type:'studio-route-active',active:false},location.origin);});
        await frame.waitForFunction(()=>canvasSessionSuspended);
        await frame.evaluate(()=>{window.__result=pollCanvasImageTask('task333-background');});
        await frame.waitForFunction(()=>!findPendingTask('task333-background'),null,{timeout:20000});
        assert.equal(await frame.evaluate(()=>__result),'succeeded');assert.equal(polls.length,2);
        assert.ok(polls[1]-polls[0]>=14500,'隐藏任务没有降频');
        const result=await frame.evaluate(()=>({suspended:canvasSessionSuspended,images:nodes.find(n=>n.id==='out').images.length,retained:__nodesBefore.every(el=>el.isConnected)}));
        assert.ok(result.suspended&&result.images===1&&result.retained);
        console.log(JSON.stringify({ok:true,interval:polls[1]-polls[0],...result}));
    }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
