// 使用 canvas_startup_fixture.py，验证联网增强随生成请求传递。
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');

(async () => {
    const base=process.argv[2] || 'http://127.0.0.1:3023';
    const browser=await chromium.launch({headless:true,channel:'chrome'});
    try {
        const page=await browser.newPage({viewport:{width:1440,height:1000}});
        const requests=[];
        await page.route('**/api/canvas-video-tasks', async route => {
            if(route.request().method() !== 'POST') return route.continue();
            const payload=route.request().postDataJSON();
            requests.push(payload);
            await route.fulfill({json:{id:payload.task_id,status:'submitting'}});
        });
        await page.route('**/api/canvas-video-tasks/*',route=>route.fulfill({json:{status:'succeeded',result:{videos:['/fixture.mp4']}}}));
        await page.goto(`${base}/static/canvas.html?id=prompt-search-agent-${Date.now()}`);
        const node=page.locator('[data-id="h3"]');
        await page.waitForFunction(()=>nodes.some(n=>n.id==='h3'));
        await page.evaluate(()=>{
            const video=nodes.find(n=>n.id==='h3');
            video.prompt='';
            connections.push({id:'fixture-video-input',from:'image',to:video.id});
            viewport.scale=.9;
            viewport.x=80-video.x*viewport.scale;
            viewport.y=100-video.y*viewport.scale;
            render();
            applyViewport();
        });
        const toggle=node.locator('[data-video-prompt-search]');
        assert.equal(await toggle.isChecked(),false);
        await toggle.evaluate(input=>input.click());
        const submitted=page.waitForResponse(r=>r.url().endsWith('/api/canvas-video-tasks') && r.request().method()==='POST');
        await node.locator('.gen-btn').dispatchEvent('click');
        await submitted;
        assert.equal(requests.length,1);
        assert.equal(requests[0].prompt_web_search,true);
        assert.equal(requests[0].prompt_agent,true);
        assert.equal(requests[0].auto_parse_media,true);
        assert.equal(requests[0].images.length,1);
        assert.equal(await node.locator('.generator-prompt-input').inputValue(),'');
        await page.waitForFunction(()=>nodes.find(n=>n.id==='h3').runStatus==='done');
        await page.evaluate(()=>saveCanvas());
        await page.reload();
        await page.waitForFunction(()=>nodes.some(n=>n.id==='h3' && n.promptWebSearch===true));
        await toggle.waitFor({state:'attached'});
        assert.equal(await toggle.isChecked(),true);
        console.log('空词解析、联网选项和持久化均通过');
    } finally {
        await browser.close();
    }
})().catch(error=>{console.error(error);process.exitCode=1;});
