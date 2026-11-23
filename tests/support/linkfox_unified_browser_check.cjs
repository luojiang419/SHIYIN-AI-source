// 运行 linkfox_unified_fixture.py 后执行；所有生成请求在浏览器中拦截。
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
(async()=>{
    const base=process.argv[2] || 'http://127.0.0.1:3021';
    const output=process.argv[3] || '.codex-artifacts/linkfox-unified';
    fs.mkdirSync(output,{recursive:true});
    const browser=await chromium.launch({headless:true,channel:'chrome'});
    const page=await browser.newPage({viewport:{width:1600,height:1100}});
    const captured=[],errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    const tasks=new Map();
    await page.route('**/api/linkfox-config',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({configured:true,tool_gateway:'https://tool-gateway.linkfox.com'})}));
    await page.route('**/api/linkfox/balance',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({available:true,remaining_points:1420480})}));
    await page.route('**/api/canvas-video-tasks',async route=>{
        const payload=route.request().postDataJSON();captured.push(payload);
        tasks.set(payload.task_id,{status:'succeeded',upstream_task_id:'linkfox-browser-task',result:{videos:['/fixture.mp4'],request:{...payload,prompt:`${payload.model}已解析的实际提示词`,original_prompt:payload.prompt,prompt_adaptation:{status:'adapted'}}}});
        await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({id:payload.task_id,status:'running',upstream_task_id:'linkfox-browser-task',message:'视频正在生成中'})});
    });
    await page.route('**/api/canvas-video-tasks/*',async route=>{
        const id=route.request().url().split('/').at(-1);
        await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(tasks.get(id))});
    });
    try{
        await page.goto(base+'/static/canvas.html?id=linkfox-unified');
        const classic=page.locator('.video-node');
        const film=page.locator('.film-node-panel.film-video');
        await classic.locator('.video-provider').selectOption('linkfox');
        await classic.locator('.video-model').selectOption('海螺2.3');
        assert.equal(await classic.locator('[data-linkfox-unified="duration"]').inputValue(),'6');
        await film.locator('[data-film-field="apiProvider"]').selectOption('linkfox');
        await film.locator('[data-film-field="model"]').selectOption('HappyHorse');
        assert(await film.locator('[data-linkfox-unified="generateAudio"]').isChecked());
        assert(await film.locator('[data-linkfox-unified="generateAudio"]').isDisabled());
        assert.equal(await film.locator('[data-film-field="model"] option').count(),8);
        await page.waitForFunction(()=>[...document.querySelectorAll('[data-linkfox-balance]')].filter(el=>el.textContent.includes('1,420,480')).length>=2);
        await page.screenshot({path:path.join(output,'two-nodes.png'),fullPage:true});
        await classic.locator('.gen-btn').click();
        await page.waitForFunction(()=>document.querySelector('[data-linkfox-task-status="video"]').textContent.includes('linkfox-browser-task'));
        await page.waitForFunction(()=>nodes.find(node=>node.id==='video').runStatus==='done');
        const firstDelivery=await page.evaluate(()=>nodes.find(node=>node.id==='video').linkfoxDeliveredTaskId);
        await classic.locator('.video-model').selectOption('seedance2.0fast');
        await classic.locator('.gen-btn').click();
        await page.waitForFunction(previous=>nodes.find(node=>node.id==='video').linkfoxDeliveredTaskId!==previous,firstDelivery);
        const secondDelivery=await page.evaluate(()=>nodes.find(node=>node.id==='video').linkfoxDeliveredTaskId);
        await classic.locator('.video-model').selectOption('seedance2.0mini');
        assert.deepEqual(await classic.locator('[data-linkfox-unified="resolution"] option').allTextContents(),['480p','720p']);
        await classic.locator('.gen-btn').click();
        await page.waitForFunction(previous=>nodes.find(node=>node.id==='video').linkfoxDeliveredTaskId!==previous,secondDelivery);
        // 模态错误框可由正常页面关闭；不让其遮住下一节点。
        await page.keyboard.press('Escape');
        await page.evaluate(()=>runFilmNode('film'));
        assert.equal(captured.length,4);
        assert(captured.every(item=>item.provider_id==='linkfox' && item.auto_adapt_prompt));
        assert.equal(captured[0].model,'海螺2.3');
        assert.equal(captured[0].duration,6);
        assert.equal(captured[1].model,'seedance2.0fast');
        assert.equal(captured[1].prompt,'海螺2.3已解析的实际提示词');
        assert.equal(captured[1].prompt_source_model,'海螺2.3');
        assert.equal(captured[1].auto_parse_media,false);
        assert.equal(captured[2].model,'seedance2.0mini');
        assert.equal(captured[3].model,'HappyHorse');
        assert.equal(captured[3].generate_audio,true);
        assert(captured.every(item=>item.images.length===1));
        assert.equal(await page.evaluate(()=>nodes.find(node=>node.id==='video').prompt),'女子向左走，无配乐。');
        assert.deepEqual(errors,[]);
        fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({captured,errors},null,2));
        console.log('LinkFox双节点浏览器验证通过：模型切换使用上一模型实际提示词，关闭重复解析，保留编辑原词。');
    } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exit(1);});
