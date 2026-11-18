// 任务332 A8：同一文档内 GET /api/app-settings 合并，焦点事件不再重复请求，保存后失效。
// 用法：先按避坑指南以独立 CANVAS_DATA_DIR 启动源码后端，再设置 CANVAS_SETTINGS_TEST_URL 运行。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const base=process.env.CANVAS_SETTINGS_TEST_URL||'http://127.0.0.1:8994';
(async()=>{
    const browser=await chromium.launch();
    const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
    const page=await context.newPage();
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    const settingsGets=[];
    const counter=target=>target.on('request',r=>{if(new URL(r.url()).pathname==='/api/app-settings'&&r.method()==='GET') settingsGets.push(Date.now());});
    counter(page);
    try{
        const credentials={account:'settingsshare',password:'settings-test'};
        const registered=await page.request.post(base+'/api/account/register',{data:credentials});
        if(registered.status()!==201) assert.equal((await page.request.post(base+'/api/account/login',{data:credentials})).status(),200,'测试账号登录失败');
        const created=await page.request.post(base+'/api/canvases',{data:{title:'设置请求合并验收',kind:'classic'}});
        assert.equal(created.status(),200,'创建隔离画布失败');
        const {canvas}=await created.json();
        settingsGets.length=0;
        await page.goto(`${base}/static/canvas.html?id=${encodeURIComponent(canvas.id)}`);
        await page.waitForFunction(()=>window.ShiyinAppSettings&&window.CanvasEngine?.active&&eval('canvas?.id'));
        await page.waitForTimeout(2500);
        const loadCount=settingsGets.length;
        console.log('load GET /api/app-settings:',loadCount);
        assert.ok(loadCount<=2,`页面加载期间 app-settings 请求过多: ${loadCount}`);

        // 焦点事件：画布快捷键与两个间距设置同时刷新，应合并为一次。
        await page.waitForTimeout(1600);
        settingsGets.length=0;
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
        await page.waitForTimeout(800);
        console.log('one focus burst GET:',settingsGets.length);
        assert.equal(settingsGets.length,1,`一次焦点应只请求一次，实际 ${settingsGets.length}`);

        // 缓存窗口内重复读取不发请求。
        settingsGets.length=0;
        await page.evaluate(async()=>{await window.ShiyinAppSettings.get();await window.ShiyinAppSettings.get();});
        assert.ok(settingsGets.length<=1,`缓存窗口内重复读取: ${settingsGets.length}`);

        // 返回值是独立 Response，可各自读取 body 且字段完整。
        const shapes=await page.evaluate(async()=>{
            const [a,b]=await Promise.all([window.ShiyinAppSettings.get(),window.ShiyinAppSettings.get()]);
            const [da,db]=await Promise.all([a.json(),b.json()]);
            da.__mutated=true;
            return {sameStatus:a.ok===b.ok,independent:db.__mutated===undefined,keys:Object.keys(db).length};
        });
        assert.ok(shapes.sameStatus&&shapes.independent&&shapes.keys>0,JSON.stringify(shapes));

        // 保存后失效：同文档 notifyChanged 与跨文档广播都会触发重新读取。
        await page.waitForTimeout(1700);
        await page.evaluate(()=>window.ShiyinAppSettings.get());
        settingsGets.length=0;
        await page.evaluate(()=>window.ShiyinAppSettings.notifyChanged());
        await page.evaluate(()=>window.ShiyinAppSettings.get());
        assert.equal(settingsGets.length,1,'notifyChanged 后应重新读取');
        await page.evaluate(()=>window.ShiyinAppSettings.get());
        assert.equal(settingsGets.length,1,'重新读取后应命中缓存');

        const other=await context.newPage();
        await other.goto(`${base}/static/personal-preferences.html`);
        await other.waitForFunction(()=>window.ShiyinAppSettings);
        settingsGets.length=0;
        await other.evaluate(()=>window.ShiyinAppSettings.notifyChanged());
        await page.waitForTimeout(300);
        await page.evaluate(()=>window.ShiyinAppSettings.get());
        assert.equal(settingsGets.length,1,'另一页面保存后本页应失效并重新读取');

        // 失效发生在请求进行中：新读取不能复用旧请求。
        settingsGets.length=0;
        await page.evaluate(()=>window.ShiyinAppSettings.invalidate());
        const raced=await page.evaluate(async()=>{
            const first=window.ShiyinAppSettings.get();
            window.ShiyinAppSettings.invalidate();
            const second=window.ShiyinAppSettings.get();
            await Promise.all([first,second]);
            return true;
        });
        assert.ok(raced);
        assert.equal(settingsGets.length,2,'进行中失效后应发起新请求');

        for(const path of ['ecommerce.html','atlas/index.html','depth-map-tuner.html']){
            const child=await context.newPage();counter(child);settingsGets.length=0;
            await child.goto(base+'/static/'+path);
            await child.waitForFunction(()=>window.ShiyinAppSettings);
            await child.waitForTimeout(2000);
            const requests=settingsGets.length;
            assert.ok(requests<=1,`${path}加载重复读取app-settings: ${requests}`);
            console.log(path+' GET app-settings:',requests);
            await child.close();
        }
        assert.deepEqual(errors,[],'页面异常: '+errors.join('; '));
        console.log('PASS app-settings request sharing');
    } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exit(1);});
