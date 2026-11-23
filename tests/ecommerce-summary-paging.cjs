const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const base=process.env.CANVAS_ECOM_SUMMARY_TEST_URL||'http://127.0.0.1:8993';
(async()=>{
    const browser=await chromium.launch();
    try{
        const page=await browser.newPage({viewport:{width:1440,height:900},serviceWorkers:'block'});
        const credentials={account:'summarypaging333',password:'summarypaging-test'};
        if((await page.request.post(base+'/api/account/register',{data:credentials})).status()!==201)await page.request.post(base+'/api/account/login',{data:credentials});
        const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=';
        const tasks=Array.from({length:130},(_,i)=>({id:'paged-'+(129-i),task_id:'paged-'+(129-i),created_at:130-i,updated_at:130-i,
            status:'succeeded',operation:'universal',options:{prompt_policy:''},parameters:{count:1},result:{images:[image]},_summary_only:true}));
        const requests=[];let details=0;
        await page.route(url=>url.pathname==='/api/ecommerce/task-summaries',r=>{
            const url=new URL(r.request().url());const offset=Number(url.searchParams.get('cursor')||0);requests.push({offset,limit:Number(url.searchParams.get('limit'))});
            return r.fulfill({json:{tasks:tasks.slice(offset,offset+60),next_cursor:offset+60<tasks.length?String(offset+60):'',summary:true}});
        });
        await page.route(url=>/^\/api\/ecommerce\/tasks\/paged-/.test(url.pathname),r=>{
            details++;const id=new URL(r.request().url()).pathname.split('/').pop();
            const item=tasks.find(t=>t.id===id);return r.fulfill({json:{...item,_summary_only:false,request:{provider_id:'test',model:'test',parameters:{count:1}},options:{prompt_policy:'',instruction:'完整任务详情'}}});
        });
        await page.goto(base+'/static/ecommerce.html');
        await page.waitForFunction(()=>document.querySelectorAll('#taskList .ec-task-item').length===60);
        assert.ok(requests.every(r=>r.limit===60));assert.equal(details,0,'加载期读取了完整任务');
        await page.evaluate(()=>{window.__firstCard=document.querySelector('#taskList .ec-task-item');window.__firstThumb=__firstCard.querySelector('img');});
        await page.locator('#historyToggle').click();
        await page.waitForTimeout(350);
        const more=()=>page.evaluate(()=>{const list=document.getElementById('taskList');list.style.height='240px';list.style.overflowY='auto';list.scrollTop=list.scrollHeight;list.dispatchEvent(new Event('scroll'));});
        await more();await page.waitForFunction(()=>document.querySelectorAll('#taskList .ec-task-item').length===120);
        assert.equal(await page.evaluate(()=>__firstCard.isConnected&&__firstCard.querySelector('img')===__firstThumb),true,'分页重建了已有缩略图');
        await more();await page.waitForFunction(()=>document.querySelectorAll('#taskList .ec-task-item').length===130);
        assert.ok(requests.some(r=>r.offset===60)&&requests.some(r=>r.offset===120));
        await page.locator('[data-open-task="paged-129"]').click();
        await page.waitForTimeout(300);assert.equal(details,1,'选中任务应按需读取一次完整内容');
        console.log(JSON.stringify({ok:true,requests,details,cards:130}));
    }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
