// 使用隔离 canvas_startup_fixture.py，验证长文本与素材引用不会遮挡生成按钮，不调用生成 API。
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

(async () => {
    const base = process.argv[2] || 'http://127.0.0.1:3027';
    const output = '.codex-tmp/image-generator-prompt-layout';
    fs.mkdirSync(output, {recursive:true});
    const browser = await chromium.launch({headless:true, channel:'chrome'});
    try {
        const page = await browser.newPage({viewport:{width:1100,height:900}});
        const errors = [], results = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(`${base}/static/canvas.html?id=image-prompt-layout-${Date.now()}`);
        await page.waitForFunction(() => typeof nodes !== 'undefined' && nodes.some(n => n.id === 'generator'));
        await page.waitForFunction(() => !window.canvasEntryOverlay);
        await page.evaluate(() => {
            nodes = nodes.filter(n => n.id === 'generator'); connections = [];
            const node = nodes[0]; node.x = 0; node.y = 0;
            viewport = {x:30,y:30,scale:1}; render(); applyViewport();
        });
        const frame = page.locator('.node[data-id="generator"]');
        const editor = frame.locator('.pre-editor');
        const longPrompt = '南法地中海风格高级度假村，暖黄色室内灯光，露台摆放藤编家具与亚麻遮阳伞。\n'.repeat(100).trimEnd();
        for (const theme of ['light','dark','pure-white']) {
            await page.evaluate(theme => { document.body.classList.remove('theme-light','theme-dark','theme-pure-white'); document.body.classList.add(`theme-${theme}`); }, theme);
            await editor.fill('简短提示词');
            const shortHeight = (await frame.boundingBox()).height;
            await editor.fill(longPrompt);
            await page.waitForTimeout(100);
            assert.equal(await frame.locator('textarea').inputValue(), longPrompt);
            assert.ok(Math.abs((await frame.boundingBox()).height - shortHeight) <= 1, '长提示词不能撑高节点');
            const scroll = await editor.evaluate(el => { el.scrollTop=el.scrollHeight; return {top:el.scrollTop,scroll:el.scrollHeight,client:el.clientHeight}; });
            assert.ok(scroll.scroll > scroll.client && scroll.top > 0, '长提示词可内部滚动');
            // 同时覆盖旧固定高度布局及默认自适应布局，缩放后按钮仍可命中。
            for (const height of [null,500,360]) {
                await frame.evaluate((el,height) => { el.classList.toggle('sized',!!height); el.classList.toggle('auto-height-node',!height); el.style.height=height?`${height}px`:''; el.querySelector('.node-body').scrollTop=0; }, height);
                const state = await frame.evaluate(el => {
                    const rect=el.getBoundingClientRect(), button=el.querySelector('.gen-btn'), run=el.querySelector('.gen-run-row').getBoundingClientRect(), b=button.getBoundingClientRect();
                    const hit=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);
                    const body=el.querySelector('.node-body');
                    return {height:rect.height,buttonBottom:run.bottom,frameBottom:rect.bottom,clickable:hit===button||button.contains(hit),overflow:body.scrollWidth>body.clientWidth+1};
                });
                assert.ok(state.buttonBottom <= state.frameBottom, `${theme}/${height}: 按钮必须在节点内`);
                assert.equal(state.clickable,true, `${theme}/${height}: 按钮必须可点击`);
                assert.equal(state.overflow,false);
                results.push({theme,fixedHeight:height,...state});
            }
            await frame.evaluate(el => { el.classList.remove('sized'); el.classList.add('auto-height-node'); el.style.height=''; });
            await frame.screenshot({path:path.join(output,`${theme}.png`)});
        }
        // 引用缩略图保留，Ctrl+Enter 仍由编辑器转发；屏蔽运行函数以免发起生成。
        await page.evaluate(() => {
            const node=nodes[0], input=document.querySelector('.node[data-id="generator"] textarea');
            PromptReferenceEditor.get(input).insert({url:'/fixture.png',name:'参考图',kind:'image'},0,0);
            window.__promptRunCalls=[]; runCanvasGenerate=id=>window.__promptRunCalls.push(id);
        });
        assert.equal(await editor.locator('.pre-token').count(),1);
        await editor.press('Control+Enter');
        assert.deepEqual(await page.evaluate(() => window.__promptRunCalls),['generator']);
        // 自定义尺寸展开、级联运行及错误重试同时出现时仍保留底部操作。
        await page.evaluate(() => {
            const node=nodes[0]; node.ratio='custom'; node.resolution='custom'; node.runStatus='failed'; node._cascadeFailed=true; node.runError='布局回归测试';
            nodes.push({id:'upstream',type:'llm',x:-1000,y:0,outputText:'上游提示词'});
            connections.push({id:'upstream-link',from:'upstream',to:node.id}); refreshNodes([node.id]);
        });
        assert.equal(await frame.locator('.gen-cascade-btn').count(),1);
        assert.equal(await frame.locator('.node-retry-bar').count(),1);
        for (const scale of [.6,1.25]) {
            await page.evaluate(scale => { viewport.scale=scale; applyViewport(); },scale);
            await frame.evaluate(el => { el.classList.add('sized'); el.classList.remove('auto-height-node'); el.style.height='360px'; });
            assert.equal(await frame.evaluate(el => [...el.querySelectorAll('.gen-run-row button,.node-retry-bar button')].every(button => {
                const r=button.getBoundingClientRect(), frame=el.getBoundingClientRect(), hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
                return r.bottom<=frame.bottom && (hit===button || button.contains(hit));
            })),true,'展开参数、级联及重试按钮在缩放后仍可点击');
        }
        await frame.screenshot({path:path.join(output,'compact-custom.png')});
        // 兼容未挂载素材引用编辑器的原生输入框。
        await page.evaluate(() => { const node=nodes[0]; PromptReferenceEditor.detach(document.querySelector('.node[data-id="generator"]')); CanvasPromptReferences.mount=()=>null; refreshNodes([node.id]); });
        await frame.locator('textarea').fill(longPrompt);
        const fallback=await frame.locator('textarea').evaluate(el => ({height:el.offsetHeight,scroll:el.scrollHeight,client:el.clientHeight}));
        assert.ok(fallback.height<=112 && fallback.scroll>fallback.client);
        assert.deepEqual(errors,[]);
        fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({results,fallback,errors},null,2));
        console.log(JSON.stringify({cases:results.length,fallback,errors}));
    } finally { await browser.close(); }
})().catch(error => {console.error(error);process.exitCode=1;});
