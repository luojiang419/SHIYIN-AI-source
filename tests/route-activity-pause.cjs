// 任务333：同源 iframe 路由暂停、恢复、任务降频；真实浏览器定时器验证。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
(async()=>{
    const source=fs.readFileSync('static/js/route-activity.js','utf8');
    const browser=await chromium.launch();
    try {
        const page=await browser.newPage();
        await page.route('http://route.test/**',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}));
        await page.goto('http://route.test/');
        for(let i=0;i<2;i++){
            await page.evaluate(i=>{const f=document.createElement('iframe');f.id='f'+i;f.dataset.routeActive='1';f.src='/child';document.body.append(f);},i);
        }
        await page.waitForFunction(()=>document.querySelectorAll('iframe').length===2&&[...document.querySelectorAll('iframe')].every(f=>f.contentDocument?.readyState==='complete'));
        for(const f of page.frames().slice(1)){
            await f.addScriptTag({content:source});
            await f.evaluate(()=>{
                window.refreshes=0;window.ticks=0;window.events=[];
                window.cancelPoll=StudioRouteActivity.poll(()=>{refreshes++;},200);
                window.cancelTask=StudioRouteActivity.poll(()=>{ticks++;},200,{backgroundMs:15000});
                StudioRouteActivity.subscribe(active=>events.push(active));
            });
        }
        const frame=page.frames()[1];
        await page.evaluate(()=>{const f=document.getElementById('f0');f.dataset.routeActive='0';f.contentWindow.postMessage({type:'studio-route-active',active:false},location.origin);});
        await frame.waitForFunction(()=>!StudioRouteActivity.isActive());
        const before=await frame.evaluate(()=>({refreshes,ticks}));
        await page.waitForTimeout(20200);
        const hidden=await frame.evaluate(()=>({refreshes,ticks}));
        assert.equal(hidden.refreshes,before.refreshes,'隐藏页轮询必须停止');
        assert.equal(hidden.ticks-before.ticks,1,'后台生成任务每15秒继续轮询');
        await page.evaluate(()=>{const f=document.getElementById('f0');f.dataset.routeActive='1';f.contentWindow.postMessage({type:'studio-route-active',active:true},location.origin);});
        await frame.waitForFunction(n=>refreshes>n,hidden.refreshes,{timeout:1000});
        assert.deepEqual(await frame.evaluate(()=>events),[false,true]);
        await frame.evaluate(()=>{cancelPoll();cancelTask();});
        const stopped=await frame.evaluate(()=>({refreshes,ticks}));
        await page.waitForTimeout(400);
        assert.deepEqual(await frame.evaluate(()=>({refreshes,ticks})),stopped,'销毁后无定时器');
        console.log('PASS route activity pause/resume/background tasks',hidden);
    } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exit(1);});
