// 使用隔离画布服务，验证底部菜单悬停稳定性及子菜单视口边界。
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const base = process.argv[2] || 'http://127.0.0.1:3035';

async function bounds(page) {
    return page.evaluate(() => {
        const menu = document.querySelector('#createMenu');
        return {
            main: menu.getBoundingClientRect().toJSON(),
            details: menu.querySelector('.cm-details').getBoundingClientRect().toJSON(),
            active: menu.querySelector('.cm-category.active')?.dataset.category,
            flipped: menu.classList.contains('cm-flip')
        };
    });
}

function insideViewport(rect, viewport, label) {
    assert.ok(rect.left >= 11 && rect.top >= 11, `${label}: 超出视口左侧或顶部`);
    assert.ok(rect.right <= viewport.width - 11 && rect.bottom <= viewport.height - 11,
        `${label}: 超出视口右侧或底部`);
}

(async () => {
    const browser = await chromium.launch({ headless: true });
    try {
        for (const viewport of [{ width: 1200, height: 720 }, { width: 960, height: 560 }]) {
            const page = await browser.newPage({ viewport });
            const errors = [];
            page.on('pageerror', error => errors.push(error.message));
            await page.goto(`${base}/static/canvas.html?id=purpose-menu-position-check`, { waitUntil: 'networkidle' });
            for (const edge of ['left', 'right']) {
                await page.mouse.move(2, 2);
                await page.evaluate(({ viewport, edge }) => openCreateMenu(
                    edge === 'left' ? 40 : viewport.width - 35, viewport.height - 25
                ), { viewport, edge });
                const initial = await bounds(page);
                assert.equal(initial.flipped, edge === 'right');
                const film = page.locator('#createMenu [data-category="film"]');
                const target = await film.boundingBox();
                // 靠近行顶部轻微移动，旧实现会因菜单移位而反复触发 film/output。
                for (let i = 0; i < 16; i++) {
                    await page.mouse.move(target.x + 75 + i % 2, target.y + 3);
                    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
                    const current = await bounds(page);
                    assert.equal(current.active, 'film', '鼠标仍在影视制作行时分类不应跳变');
                    assert.ok(Math.abs(current.main.top - initial.main.top) < 1, '子菜单高度不应移动主菜单');
                    assert.ok(Math.abs(current.main.left - initial.main.left) < 1, '主菜单横向位置应稳定');
                    insideViewport(current.main, viewport, '主菜单');
                    insideViewport(current.details, viewport, '影视子菜单');
                }
                for (const category of ['image', 'design', 'film', 'output']) {
                    await page.locator(`#createMenu [data-category="${category}"]`).hover();
                    const current = await bounds(page);
                    assert.equal(current.active, category);
                    assert.ok(Math.abs(current.main.top - initial.main.top) < 1, `${category}: 主菜单应保持原位`);
                    insideViewport(current.details, viewport, `${category} 子菜单`);
                }
                await film.focus();
                await page.keyboard.press('ArrowUp');
                assert.equal((await bounds(page)).active, 'design');
                await page.keyboard.press('ArrowDown');
                assert.equal((await bounds(page)).active, 'film');
                await page.keyboard.press('ArrowRight');
                assert.equal(await page.locator(':focus').getAttribute('data-menu-action'), 'workflow');
                await page.keyboard.press('Escape');
                assert.equal(await page.locator('#createMenu.open').count(), 0);
                console.log(JSON.stringify({ viewport, edge, hoverStable: true, bounds: true, keyboard: true }));
            }
            // 子菜单移动后仍能沿用原始节点创建事件。
            await page.evaluate(() => openCreateMenu(40, innerHeight - 25));
            await page.locator('#createMenu [data-category="film"]').hover();
            const before = await page.evaluate(() => nodes.filter(node => node.type === 'film-line-art').length);
            await page.locator('#createMenu .cm-details [data-menu-action="film-line-art"]').click();
            assert.equal(await page.evaluate(() => nodes.filter(node => node.type === 'film-line-art').length), before + 1);
            assert.equal(await page.locator('#createMenu.open').count(), 0);
            assert.deepEqual(errors, []);
            await page.close();
        }
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exit(1); });
