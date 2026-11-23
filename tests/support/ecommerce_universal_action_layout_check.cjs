const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

(async () => {
    const browser = await chromium.launch({ headless: true, channel: 'chrome' });
    try {
        const page = await browser.newPage();
        await page.setContent(`
            <style>${fs.readFileSync('static/css/ecommerce.css', 'utf8')}</style>
            <main class="ec-page is-universal">
                <section class="ec-universal-dock">
                    <div class="ec-universal-dock-inputs"></div>
                    <div class="ec-universal-dock-actions"><section class="ec-generate-actions">
                        <button class="ec-add-reference ec-add-reference-action" type="button"></button>
                        <div class="ec-inline-error">功能参数过大</div>
                        <button class="ec-primary-button" type="button">开始生成</button>
                    </section></div>
                </section>
            </main>
        `);

        for (const viewport of [{ width: 1689, height: 700 }, { width: 1000, height: 700 }, { width: 800, height: 700 }]) {
            await page.setViewportSize(viewport);
            const geometry = await page.evaluate(() => {
                const box = element => {
                    const rect = element.getBoundingClientRect();
                    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
                };
                return {
                    dock: box(document.querySelector('.ec-universal-dock')),
                    error: box(document.querySelector('.ec-inline-error')),
                    generate: box(document.querySelector('.ec-primary-button')),
                };
            });
            for (const name of ['error', 'generate']) {
                const rect = geometry[name];
                const dock = geometry.dock;
                assert.ok(rect.left >= dock.left && rect.right <= dock.right, `${viewport.width}px: ${name} 横向越出素材坞`);
                assert.ok(rect.top >= dock.top && rect.bottom <= dock.bottom, `${viewport.width}px: ${name} 纵向越出素材坞`);
            }
        }
        await page.evaluate(() => document.querySelector('.ec-inline-error').classList.add('hidden'));
        await page.setViewportSize({width:1280, height:720});
        const centered = await page.evaluate(() => {
            const rect = selector => document.querySelector(selector).getBoundingClientRect();
            const add = rect('.ec-add-reference-action');
            const generate = rect('.ec-primary-button');
            return { add, generate };
        });
        assert.ok(Math.abs((centered.add.top + centered.add.bottom) / 2 - (centered.generate.top + centered.generate.bottom) / 2) <= 1, '无错误时生成按钮应与添加按钮垂直居中对齐');

        await page.setContent(`
            <style>${fs.readFileSync('static/css/ecommerce.css', 'utf8')}</style>
            <main class="ec-page is-universal">
                <header class="ec-topbar">
                    <nav class="ec-operation-tabs"><button class="active"><b>全能模式</b></button></nav>
                </header>
                <section class="ec-workspace">
                    <aside class="ec-control-panel">
                        <div class="ec-control-content">
                            <div id="controlInputMount"> </div>
                            <div class="ec-operation-controls">
                                <button class="ec-generation-style-trigger"><span>生成风格</span><b>标准产品图</b><span>↗</span></button>
                                <label class="ec-field"><span>手动提示词（可不填）</span><textarea class="ec-universal-instruction"></textarea></label>
                            </div>
                            <section class="ec-model-panel">
                                <button class="ec-model-panel-toggle"><span class="ec-model-panel-heading"><span><b>模型设置</b></span></span></button>
                                <div class="ec-model-panel-body">
                                    <div class="ec-field-grid ec-model-route-grid"><label><span>平台</span><select></select></label><label><span>模型</span><select></select></label></div>
                                    <div class="ec-field-grid ec-parameter-grid"><label><span>比例</span><select></select></label><label><span>分辨率</span><select></select></label><label><span>质量</span><select></select></label><label><span>生成数量</span><select></select></label></div>
                                </div>
                            </section>
                        </div>
                        <div id="controlActionMount"> </div>
                    </aside>
                    <section class="ec-result-panel">
                        <div class="ec-section-head ec-result-head"><div><h2>结果预览</h2></div></div>
                        <div class="ec-result-body"><div class="ec-empty-result"><h3>准备好素材后开始生成</h3></div></div>
                    </section>
                    <section class="ec-universal-dock">
                        <div class="ec-universal-dock-inputs"><section class="ec-input-module"><div class="ec-section-head"><h2>参考素材</h2></div><div class="ec-input-slots"></div></section></div>
                        <div class="ec-universal-dock-actions"><section class="ec-generate-actions"><button class="ec-add-reference ec-add-reference-action"></button><button class="ec-primary-button">开始生成</button></section></div>
                    </section>
                </section>
            </main>
        `);

        // 使用正式富文本编辑器，覆盖 textarea 被替换后的最小高度、工具栏和长文本滚动。
        await page.addStyleTag({content:fs.readFileSync('static/css/prompt-reference-editor.css','utf8')});
        await page.addScriptTag({content:fs.readFileSync('static/js/prompt-reference-editor.js','utf8')});
        await page.evaluate(() => window.PromptReferenceEditor.attach(document.querySelector('.ec-universal-instruction'), {candidates:() => []}));
        await page.locator('.pre-editor').fill('保留人物特征与服装细节，参考街景光线。\n'.repeat(80));

        for (const viewport of [{width:1600,height:1000},{width:1280,height:720},{width:1000,height:700},{width:800,height:700},{width:646,height:715}]) {
            await page.setViewportSize(viewport);
            const layout = await page.evaluate(() => {
                const geometry = selector => {
                    const element = document.querySelector(selector);
                    const rect = element.getBoundingClientRect();
                    return {top:rect.top,bottom:rect.bottom,left:rect.left,right:rect.right,clientHeight:element.clientHeight,scrollHeight:element.scrollHeight};
                };
                return {
                    viewportHeight:window.innerHeight,
                    documentHeight:document.documentElement.scrollHeight,
                    bodyHeight:document.body.scrollHeight,
                    control:geometry('.ec-control-panel'),
                    model:geometry('.ec-model-panel'),
                    operation:geometry('.ec-operation-controls'),
                    result:geometry('.ec-result-panel'),
                    dock:geometry('.ec-universal-dock'),
                    editor:geometry('.pre-editor'),
                    toolbar:geometry('.pre-toolbar'),
                };
            });
            assert.equal(layout.documentHeight, layout.viewportHeight, `${viewport.width}×${viewport.height}: 页面不应产生纵向滚动`);
            assert.equal(layout.bodyHeight, layout.viewportHeight, `${viewport.width}×${viewport.height}: body 不应产生纵向滚动`);
            assert.ok(Math.abs(layout.model.top - layout.result.top) <= 1, `${viewport.width}×${viewport.height}: 左侧面板应与结果区顶部对齐`);
            assert.ok(Math.abs(layout.control.bottom - layout.result.bottom) <= 1, `${viewport.width}×${viewport.height}: 左侧完整面板应与结果区底部对齐`);
            assert.ok(layout.operation.bottom <= layout.control.bottom, `${viewport.width}×${viewport.height}: 左侧操作区应完整显示`);
            assert.ok(layout.control.scrollHeight <= layout.control.clientHeight, `${viewport.width}×${viewport.height}: 左侧面板不应需要滚动`);
            assert.ok(layout.toolbar.bottom <= layout.control.bottom, `${viewport.width}×${viewport.height}: 引用工具栏应完整显示`);
            assert.ok(layout.editor.scrollHeight > layout.editor.clientHeight, `${viewport.width}×${viewport.height}: 长提示词应在编辑器内部滚动`);
            assert.ok(layout.dock.top >= layout.control.bottom && layout.dock.bottom <= layout.viewportHeight, `${viewport.width}×${viewport.height}: 素材区应固定显示且不遮挡主操作区`);
        }
        console.log('ecommerce universal action layout passed');
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
