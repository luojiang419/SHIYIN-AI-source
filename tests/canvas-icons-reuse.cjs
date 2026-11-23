const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const base=process.env.CANVAS_ICONS_TEST_URL||'http://127.0.0.1:8993';
(async()=>{
    const browser=await chromium.launch();
    try{
        const page=await browser.newPage();const credentials={account:'icons333',password:'icons-test'};
        if((await page.request.post(base+'/api/account/register',{data:credentials})).status()!==201)await page.request.post(base+'/api/account/login',{data:credentials});
        const {canvas}=await (await page.request.post(base+'/api/canvases',{data:{title:'图标复用验收',kind:'classic'}})).json();
        await page.goto(base+'/static/canvas.html?id='+canvas.id);await page.waitForFunction(()=>window.CanvasEngine?.active&&eval('canvas?.id')&&!canvasEntryPreparing);
        const result=await page.evaluate(()=>{
            const root=document.createElement('section');root.innerHTML='<i data-lucide="image" class="custom-icon" stroke-width="1.8" aria-label="图像"></i>';document.body.append(root);
            refreshIcons(root);const original=root.querySelector('svg');
            root.insertAdjacentHTML('beforeend','<i data-lucide="play" class="play-icon"></i>');
            refreshIcons(root);for(let i=0;i<10;i++)refreshIcons(root);
            return {same:original===root.querySelector('svg'),count:root.querySelectorAll('svg').length,
                attributes:[original.getAttribute('stroke-width'),original.getAttribute('aria-label'),original.classList.contains('custom-icon')],pending:root.querySelectorAll('i[data-lucide]').length};
        });
        assert.ok(result.same,'刷新图标重建了现有SVG');assert.equal(result.count,2);assert.equal(result.pending,0);
        assert.deepEqual(result.attributes,['1.8','图像',true]);console.log(JSON.stringify({ok:true,...result}));
    }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
