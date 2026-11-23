// 在独立测试后端和测试画布中执行；图片接口用本地结果替身，避免产生付费请求。
const {chromium} = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

(async()=>{
    const input = JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
    const browser = await chromium.launch({headless:true,channel:'msedge'});
    try {
        const context = await browser.newContext({viewport:{width:1440,height:1100}});
        await context.addCookies(input.cookies);
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror',error=>errors.push(error.message));
        const ready = async()=>{
            await page.waitForFunction(()=>window.CanvasSessionLifecycle?.state().id && !window.canvasEntryOverlay);
            await page.evaluate(()=>{
                apiProviders = [{id:'fixture',name:'测试平台',enabled:true,image_models:['fixture-model']}];
                const node = nodes.find(item=>item.id==='multi');
                node.apiProvider = 'fixture'; node.model = 'fixture-model';
                window.__mvRequests = []; window.__mvResolvers = {};
                createCanvasImageTask = async payload=>{
                    const task_id = String(window.__mvRequests.push(payload));
                    return {task_id};
                };
                waitCanvasImageTaskResult = id=>new Promise(resolve=>window.__mvResolvers[id]=resolve);
                render();
            });
        };
        const finish = async()=>{
            await page.waitForFunction(()=>Object.keys(window.__mvResolvers).length===window.__mvRequests.length);
            await page.evaluate(()=>{
                const url = nodes.find(item=>item.id==='ref').url;
                Object.entries(window.__mvResolvers).forEach(([id,resolve])=>resolve({images:[{url,name:`fixture-${id}.png`}]}));
            });
            await page.waitForFunction(()=>nodes.find(item=>item.id==='multi').multiViewStatus==='done');
        };
        const box = page.locator('.node[data-id="multi"]');
        await page.goto(`${input.base}/static/canvas.html?id=${input.id}&canvasEngine=legacy`);
        await ready();
        // 每次运行恢复默认选择，避免上一轮测试画布的保存状态影响首次断言。
        await page.evaluate(()=>{
            const node=nodes.find(item=>item.id==='multi');
            node.multiViewOptionalOutputs=[];
            render();
        });
        assert.equal(await box.locator('[data-multi-view-output]:checked').count(),0);
        assert.equal(await box.locator('[data-multi-view-prompt]').count(),1);
        const layout = await box.evaluate(el=>{
            const shell = el.getBoundingClientRect();
            const elements = [...el.querySelectorAll('.classic-multi-view-slot, .multi-view-prompt, .multi-view-output-options, .classic-multi-view-settings, .classic-multi-view-run-row')];
            const rows=[...el.querySelectorAll('.classic-multi-view-slot')];
            const prompt=el.querySelector('.multi-view-prompt').getBoundingClientRect();
            return {height:shell.height,overflow:elements.some(item=>item.getBoundingClientRect().bottom>shell.bottom+1),overlap:rows.some(item=>item.getBoundingClientRect().bottom>prompt.top+1)};
        });
        assert.equal(layout.overflow,false,'新增编辑区不能把按钮和输入槽挤出节点');
        assert.equal(layout.overlap,false,'提示词编辑框不能遮挡底部输入槽');
        await box.locator('[data-multi-view-prompt]').fill('搭配白色运动鞋与黑色手提包');
        await box.locator('[data-multi-view-run]').click();
        await page.waitForFunction(()=>window.__mvRequests.length===1);
        assert.equal(await box.locator('[data-multi-view-prompt]').isDisabled(),true);
        assert.equal(await page.locator('.output-node .loading-wrap').count(),1);
        await finish();
        const defaultResult = await page.evaluate(()=>({requests:window.__mvRequests.length,outputs:nodes.find(item=>item.id==='multi').multiViewOutputs.filter(Boolean).length,prompt:window.__mvRequests[0].prompt}));
        assert.equal(defaultResult.outputs,1);
        assert.match(defaultResult.prompt,/搭配白色运动鞋与黑色手提包/);
        await page.screenshot({path:path.join(input.outputDir,'actual-default.png')});
        await box.locator('[data-multi-view-output="side"]').check();
        await box.locator('[data-multi-view-output="back"]').check();
        await page.waitForFunction(async()=>{
            const data = await fetch(`/api/canvases/${canvas.id}`).then(response=>response.json());
            const saved = data.canvas?.nodes?.find(item=>item.id==='multi');
            return saved?.multiViewOptionalOutputs?.join(',')==='side,back' && saved.multiViewPrompt==='搭配白色运动鞋与黑色手提包';
        });
        await page.reload(); await ready();
        assert.equal(await box.locator('[data-multi-view-output]:checked').count(),2);
        assert.equal(await box.locator('[data-multi-view-prompt]').inputValue(),'搭配白色运动鞋与黑色手提包');
        await box.locator('[data-multi-view-run]').click();
        await page.waitForFunction(()=>window.__mvRequests.length===3);
        assert.equal(await page.locator('.output-node .loading-wrap').count(),3);
        await finish();
        const optionalResult = await page.evaluate(()=>({requests:window.__mvRequests.length,outputs:nodes.find(item=>item.id==='multi').multiViewOutputs.filter(Boolean).length,indices:nodes.find(item=>item.id==='multi').multiViewRunIndices,prompts:window.__mvRequests.map(item=>item.prompt)}));
        assert.equal(optionalResult.outputs,3);
        assert.deepEqual(optionalResult.indices,[0,3,4]);
        optionalResult.prompts.forEach(prompt=>assert.match(prompt,/搭配白色运动鞋与黑色手提包/));
        await page.screenshot({path:path.join(input.outputDir,'actual-optional.png')});
        await box.locator('[data-multi-view-mode="building"]').click();
        assert.equal(await box.locator('[data-building-prompt]').count(),1);
        assert.equal(await box.locator('[data-multi-view-prompt]').count(),0);
        await box.locator('[data-multi-view-mode="person"]').click();
        assert.equal(await box.locator('[data-multi-view-output]:checked').count(),2);
        assert.deepEqual(errors,[]);
        console.log(JSON.stringify({default_requests:defaultResult.requests,optional_requests:optionalResult.requests,optional_indices:optionalResult.indices,saved_and_restored:true,layout,page_errors:errors}));
    } finally { await browser.close(); }
})().catch(error=>{console.error(error.stack);process.exit(1);});
