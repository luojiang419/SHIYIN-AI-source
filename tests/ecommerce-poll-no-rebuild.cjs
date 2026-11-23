// 任务332 B1：真实电商页在任务轮询期间，未变化的候选缩略图与任务列表项不被重建。
// 用法：先以独立 CANVAS_DATA_DIR 启动源码后端，再设置 CANVAS_ECOM_TEST_URL 运行。任务接口由 page.route 提供替身。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const base=process.env.CANVAS_ECOM_TEST_URL||'http://127.0.0.1:8994';
const png='data:image/gif;base64,R0lGODlhAQABAAAAACw=';
(async()=>{
    const browser=await chromium.launch();
    const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
    const page=await context.newPage();
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    try{
        const credentials={account:'ecomrender',password:'ecom-test'};
        const registered=await page.request.post(base+'/api/account/register',{data:credentials});
        if(registered.status()!==201) assert.equal((await page.request.post(base+'/api/account/login',{data:credentials})).status(),200);
        const now=Date.now()/1000;
        const done={id:'t-done',task_id:'t-done',operation:'universal',status:'succeeded',created_at:now-100,updated_at:now-90,
            options:{prompt_policy:'standard'},result:{images:[png+'#1',png+'#2'],image_items:[{},{}]}};
        let pollCount=0;
        const running=()=>({id:'t-run',task_id:'t-run',operation:'universal',status:'running',created_at:now-10,updated_at:now,options:{prompt_policy:'standard'},parameters:{count:2}});
        await page.route(url=>['/api/ecommerce/tasks','/api/ecommerce/task-summaries'].includes(new URL(url).pathname),route=>route.fulfill({json:{tasks:[done,running()]}}));
        await page.route(url=>new URL(url).pathname==='/api/ecommerce/tasks/status',route=>{pollCount++;route.fulfill({json:{tasks:[{...running(),updated_at:Date.now()/1000}]}});});
        await page.goto(`${base}/static/ecommerce.html`);
        await page.waitForSelector('#candidateList [data-task-candidate]',{timeout:20000});
        await page.waitForSelector('#taskList .ec-task-item');
        const mark=()=>page.evaluate(()=>{
            document.querySelectorAll('#candidateList img, #taskList img, #candidateList .ec-candidate-shell, #taskList .ec-task-item').forEach(node=>{node.__mark=node.__mark||Math.random().toString(36).slice(2);});
            return [...document.querySelectorAll('#candidateList img, #taskList img, #candidateList .ec-candidate-shell, #taskList .ec-task-item')].map(node=>node.__mark);
        });
        const before=await mark();
        assert.ok(before.length>=4,`渲染节点过少: ${before.length}`);
        await page.waitForFunction(()=>true);
        const target=pollCount+3;
        await page.waitForFunction(()=>window.__never===undefined,null,{timeout:1000}).catch(()=>{});
        const deadline=Date.now()+15000;
        while(pollCount<target&&Date.now()<deadline) await page.waitForTimeout(250);
        assert.ok(pollCount>=target,`轮询次数不足: ${pollCount}`);
        const after=await page.evaluate(()=>[...document.querySelectorAll('#candidateList img, #taskList img, #candidateList .ec-candidate-shell, #taskList .ec-task-item')].map(node=>node.__mark||'NEW'));
        console.log(JSON.stringify({polls:pollCount,nodes:before.length,rebuilt:after.filter(mark=>mark==='NEW').length}));
        assert.deepEqual(after,before,'轮询期间节点被重建');
        // 点击候选缩略图（事件委托）与任务项仍可用
        await page.click('#candidateList [data-task-candidate="t-done"][data-candidate-index="1"]');
        await page.waitForTimeout(300);
        assert.equal(await page.evaluate(()=>document.querySelector('#candidateList .ec-candidate.active')?.dataset.candidateIndex),'1');
        assert.deepEqual(errors,[],'页面异常: '+errors.join('; '));
        console.log('PASS ecommerce poll keeps nodes');
    } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exit(1);});
