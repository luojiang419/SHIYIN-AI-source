// 任务333：真实主壳加载三个页面，隐藏页零轮询，一小时空闲请求验收。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const base=process.env.CANVAS_IDLE_TEST_URL||'http://127.0.0.1:8993';
(async()=>{
    const browser=await chromium.launch();
    try {
        const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
        const page=await context.newPage();const requests=[];
        const credentials={account:'settingsshare',password:'settings-test'};
        const response=await page.request.post(base+'/api/account/login',{data:credentials});assert.equal(response.status(),200);
        page.on('request',r=>{if(r.url().startsWith(base))requests.push({at:Date.now(),url:r.url(),frame:r.frame().url()});});
        await page.goto(base+'/');await page.waitForFunction(()=>typeof switchUI==='function'&&eval('currentStudioAccount'));
        await page.waitForFunction(()=>!document.documentElement.classList.contains('studio-route-booting'));
        for(const id of ['atlas','app-settings','ecommerce']){
            await page.evaluate(id=>switchUI(null,id),id);await page.waitForTimeout(3000);
        }
        const settings=page.frames().find(f=>f.url().includes('/static/app-settings.html'));
        const atlas=page.frames().find(f=>f.url().includes('/static/atlas/index.html'));
        assert.ok(settings&&atlas);assert.equal(await settings.evaluate(()=>StudioRouteActivity.isActive()),false);
        assert.equal(await atlas.evaluate(()=>StudioRouteActivity.isActive()),false);
        await page.waitForTimeout(2000);
        const started=Date.now();const minutes=Number(process.env.CANVAS_IDLE_MINUTES||60);
        console.log(JSON.stringify({state:'monitoring',minutes,started}));
        await page.waitForTimeout(minutes*60000);
        const observed=requests.filter(r=>r.at>=started);
        const hidden=observed.filter(r=>/app-settings\.html|atlas\/index\.html/.test(r.frame));
        assert.deepEqual(hidden,[],'隐藏页仍发出后台请求');
        if(minutes>=60)assert.ok(observed.length<100,JSON.stringify(observed));
        const result={minutes,total:observed.length,hidden:hidden.length,paths:observed.map(r=>new URL(r.url).pathname)};
        if(process.env.CANVAS_IDLE_OUTPUT)fs.writeFileSync(process.env.CANVAS_IDLE_OUTPUT,JSON.stringify(result,null,2));
        console.log(JSON.stringify(result));
        // 恢复立即请求，不必等待60秒定时器。
        const resumed=Date.now();await Promise.all([page.waitForResponse(r=>new URL(r.url()).pathname==='/api/atlas/jobs',{timeout:1000}),page.evaluate(()=>switchUI(null,'atlas'))]);
        console.log('PASS idle routes, resume ms='+String(Date.now()-resumed));
    } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
