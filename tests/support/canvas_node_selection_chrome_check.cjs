// 隔离画布中的真实鼠标回归；可传入安装版 app/web 目录验证部署后的前端。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

(async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        if (process.argv[3]) {
            const web = path.resolve(process.argv[3]);
            await page.route('**/static/**', route => {
                const file = path.resolve(web, decodeURIComponent(new URL(route.request().url()).pathname).slice('/static/'.length));
                if (!file.startsWith(web + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
                return route.fulfill({ path: file });
            });
        }
        await page.goto(`${process.argv[2] || 'http://127.0.0.1:3035'}/static/canvas.html?id=node-chrome-check-${Date.now()}`, { waitUntil: 'networkidle' });
        await page.evaluate(() => {
            const url = '/static/img/lookbook-covers/fashion-advertising.webp';
            nodes = [
                { id: 'image-a', type: 'image', x: 0, y: 0, w: 520, url },
                { id: 'image-b', type: 'image', x: 620, y: 0, w: 520, url },
                { id: 'prompt-c', type: 'prompt', x: 0, y: 560, w: 310, h: 220, text: '保留原有文字' }
            ];
            connections = [];
            selected.clear();
            viewport = { x: 120, y: 240, scale: .8 };
            render(); applyViewport();
            window.beforeClickNode = document.querySelector('[data-id="image-a"]');
        });
        const image = id => page.locator(`.image-node[data-id="${id}"]`);
        const selection = () => page.evaluate(() => [...selected].sort());
        const visibleChrome = async id => {
            await image(id).locator('[data-node-media-toolbar]').waitFor({ state: 'visible' });
            await image(id).locator('[data-image-node-prompt-panel]').waitFor({ state: 'visible' });
        };
        await image('image-a').locator('img').click();
        assert.deepEqual(await selection(), ['image-a'], '图片单击应选中节点');
        assert.equal(await page.evaluate(() => beforeClickNode === document.querySelector('[data-id="image-a"]')), true,
            '单击松手不应替换节点而丢失 click');
        await visibleChrome('image-a');

        // 输入面板必须能真实聚焦、编辑并保留节点选择。
        const prompt = image('image-a').locator('[data-image-quick-prompt]');
        const editor = image('image-a').locator('[data-image-node-prompt-panel] [contenteditable="true"]');
        await editor.fill('把背景改成柔和的蓝色');
        assert.equal(await prompt.inputValue(), '把背景改成柔和的蓝色');
        assert.deepEqual(await selection(), ['image-a']);
        assert.equal(await page.evaluate(() => document.activeElement?.isContentEditable), true);
        // “更多”沿用原工具栏事件，不能误触发节点拖动或取消选择。
        await image('image-a').locator('[data-media-toolbar-action="more"]').click();
        await page.locator('#canvasSettingsModal.open').waitFor();
        await page.evaluate(() => closeCanvasSettings());

        await image('image-a').locator('.node-head').click({ modifiers: ['Control'] });
        assert.deepEqual(await selection(), []);
        await image('image-b').locator('.node-head').click();
        assert.deepEqual(await selection(), ['image-b'], '标题单击应选中节点');
        await visibleChrome('image-b');
        // Ctrl 多选时隐藏单图控件，再次切回单选应恢复。
        await image('image-a').locator('.node-head').click({ modifiers: ['Control'] });
        assert.deepEqual(await selection(), ['image-a', 'image-b']);
        assert.equal(await page.locator('.image-node [data-image-node-prompt-panel]:visible').count(), 0);
        await image('image-b').locator('.node-head').click({ modifiers: ['Control'] });
        assert.deepEqual(await selection(), ['image-a']);
        await visibleChrome('image-a');

        await image('image-a').locator('.node-head').click({ modifiers: ['Control'] });
        const before = await page.evaluate(() => ({ x: nodes[0].x, y: nodes[0].y }));
        const box = await image('image-a').locator('img').boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 + 2, box.y + box.height / 2 + 1);
        await page.mouse.up();
        assert.deepEqual(await selection(), ['image-a'], '轻微手抖仍应按单击处理');
        assert.deepEqual(await page.evaluate(() => ({ x: nodes[0].x, y: nodes[0].y })), before);
        await visibleChrome('image-a');

        const head = await image('image-a').locator('.node-head').boundingBox();
        await page.mouse.move(head.x + 70, head.y + 12);
        await page.mouse.down();
        await page.mouse.move(head.x + 110, head.y + 36, { steps: 4 });
        assert.equal(await page.evaluate(() => dragNode?.moved), true);
        await page.mouse.up();
        const after = await page.evaluate(() => ({ x: nodes[0].x, y: nodes[0].y }));
        assert.ok(Math.abs(after.x - before.x - 50) < 1 && Math.abs(after.y - before.y - 30) < 1,
            '真实拖动仍应按画布缩放换算位移');
        await visibleChrome('image-a');
        await image('image-a').locator('.node-head').click({ modifiers: ['Control'] });
        await page.locator('[data-id="prompt-c"] .node-head').click();
        assert.deepEqual(await selection(), ['prompt-c'], '普通非图片节点仍应能够单击选中');
        assert.deepEqual(errors, []);
        console.log(JSON.stringify({ passed: true, imageClick: true, headerClick: true, promptEditing: true,
            toolbarAction: true, multiSelect: true, clickJitter: true, drag: true, otherNode: true }));
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exit(1); });
