// 使用 canvas_startup_fixture.py，拦截视频任务以验证节点更新与失败收尾。
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

(async () => {
    const base = process.argv[2] || 'http://127.0.0.1:3024';
    const browser = await chromium.launch({headless:true,channel:'chrome'});
    try {
        const page = await browser.newPage({viewport:{width:1440,height:1000}});
        const errors = [];
        const requests = [];
        const queries = new Map();
        let legacyCalls = 0;
        page.on('pageerror', error => errors.push(error.message));
        await page.route(/\/api\/canvas-(?:prompt-polish|video-auto-parse)-tasks$/, async route => {
            legacyCalls++;
            await route.fulfill({status:500,json:{}});
        });
        await page.route('**/api/canvas-video-tasks', async route => {
            if(route.request().method() !== 'POST') return route.continue();
            const body=route.request().postDataJSON();
            requests.push(body);
            queries.set(body.task_id,0);
            await route.fulfill({json:{id:body.task_id,status:'submitting'}});
        });
        await page.route('**/api/canvas-video-tasks/*', async route => {
            const id=new URL(route.request().url()).pathname.split('/').pop();
            const count=(queries.get(id) || 0)+1;
            queries.set(id,count);
            const request=requests.find(body=>body.task_id===id);
            const task=request?.prompt==='第二次原始创意'
                ? {status:'failed',error:'助手响应超时，本次未提交视频。'}
                : count===1
                    ? {status:'submitting',message:'正在自动恢复（2/3）…'}
                    : {status:'succeeded',result:{videos:['/fixture.mp4'],request:{prompt:'已润色的内部正文'}}};
            await route.fulfill({json:task});
        });
        const canvasId=`video-prompt-agent-${Date.now()}`;
        await page.route(`**/api/canvases/${canvasId}`, async route => {
            if(route.request().method() !== 'GET') return route.continue();
            await route.fulfill({json:{canvas:{
                id:canvasId,kind:'classic',title:'视频提示词回归',project:'default',updated_at:1,
                viewport:{x:120,y:100,scale:.9},connections:[],
                nodes:[
                    {id:'h3',type:'video',x:120,y:0,apiProvider:'minimax-h3',model:'MiniMax H3'},
                    {id:'image',type:'image',x:-700,y:0,url:'/fixture.png',name:'图1.png'},
                ],
            }}});
        });
        await page.goto(`${base}/static/canvas.html?id=${canvasId}`,{waitUntil:'domcontentloaded'});
        const node=page.locator('[data-id="h3"]');
        await page.waitForFunction(()=>nodes.some(n=>n.id==='h3'));
        await page.evaluate(()=>{
            const video=nodes.find(n=>n.id==='h3');
            video.prompt='旧版回填';
            video.videoPromptTaskResult={source:'保留原始创意',result:'旧版回填'};
            connections.push({id:'fixture-ref-h3',from:'image',to:video.id});
            viewport.scale=.9;
            viewport.x=80-video.x*viewport.scale;
            viewport.y=100-video.y*viewport.scale;
            render();
            applyViewport();
        });
        const editor=node.locator('.generator-prompt-input');
        const status=node.locator('[data-video-prompt-agent]');
        assert.equal(await editor.inputValue(),'保留原始创意');
        assert.equal(await node.locator('[data-video-prompt-polish]').count(),0);
        await node.locator('.gen-btn').dispatchEvent('click');
        await status.filter({hasText:'正在自动恢复'}).waitFor();
        assert.equal(await editor.inputValue(),'保留原始创意');
        await page.waitForFunction(()=>nodes.find(n=>n.id==='h3').runStatus==='done');
        assert.equal(await editor.inputValue(),'保留原始创意');
        assert.equal(requests.length,1);
        assert.equal(requests[0].prompt,'保留原始创意');
        assert.equal(requests[0].images.length,1);
        assert.equal(requests[0].prompt_agent,true);
        await page.evaluate(()=>{
            nodes.find(n=>n.id==='h3').prompt='第二次原始创意';
            render();
        });
        await node.locator('.gen-btn').dispatchEvent('click');
        await status.filter({hasText:'本次未提交视频'}).waitFor();
        assert.equal(await editor.inputValue(),'第二次原始创意');
        assert.equal(requests.length,2);
        assert.equal(legacyCalls,0);
        assert.deepEqual(errors,[]);
        console.log('原词、后台恢复、结果回收、失败提示及提交次数均通过');
    } finally {
        await browser.close();
    }
})().catch(error=>{console.error(error);process.exitCode=1;});
