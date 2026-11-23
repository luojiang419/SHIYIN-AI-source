const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
(async()=>{
    const browser=await chromium.launch();
    try{
        const page=await browser.newPage();
        await page.route('http://warm.test/**',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}));
        await page.goto('http://warm.test/');
        await page.evaluate(()=>{
            const frame=document.createElement('iframe');frame.id='frame-canvas';frame.className='active';document.body.append(frame);
            window.__idle=[];window.__cancelled=[];
            window.requestIdleCallback=(callback,options)=>{__idle.push({callback,options});return __idle.length;};
            window.cancelIdleCallback=id=>__cancelled.push(id);
        });
        await page.addScriptTag({content:fs.readFileSync('static/js/canvas-session-host.js','utf8')});
        await page.evaluate(()=>CanvasSessionHost.schedulePrewarm());
        assert.equal(await page.evaluate(()=>__idle[0].options.timeout),5000);
        assert.equal(await page.locator('iframe[src*="warm=1"]').count(),0,'预热未等空闲回调');
        await page.waitForTimeout(1050);
        await page.evaluate(()=>{
            CanvasSessionHost.open('/static/canvas.html?id=clicked');
            // 模拟已入队的空闲回调晚到，仍不能再创建预热文档。
            for(const item of __idle)item.callback();
        });
        assert.equal(await page.locator('iframe[src*="warm=1"]').count(),0,'点击打开后仍预热');
        assert.equal(await page.locator('iframe[src*="id=clicked"]').count(),1);
        assert.ok(await page.evaluate(()=>__cancelled.length>0));
        console.log('PASS prewarm waits for idle and cancels after opening');
    }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
