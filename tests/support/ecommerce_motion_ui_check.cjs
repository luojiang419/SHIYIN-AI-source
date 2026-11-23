// 正式页面、隔离接口；验证动画中的中间状态和可打断行为，不访问用户数据或收费接口。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const root = path.resolve('static');
const out = path.resolve('.codex-tmp/ecommerce-motion');
fs.mkdirSync(out, {recursive:true});

(async () => {
    const browser = await chromium.launch({headless:true});
    try {
        const page = await browser.newPage({viewport:{width:1440,height:980}});
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.route('http://ec-motion.test/**', async route => {
            const url = new URL(route.request().url());
            if(url.pathname === '/api/account/me') return route.fulfill({json:{account:{id:'motion-test'}}});
            if(url.pathname === '/api/ecommerce/capabilities') return route.fulfill({json:{models:[],providers:[],reference_slot_types:[]}});
            if(url.pathname === '/api/ecommerce/tasks') return route.fulfill({json:{tasks:[]}});
            if(url.pathname.startsWith('/api/')) return route.fulfill({json:{}});
            if(url.pathname.startsWith('/static/')) {
                const file = path.join(root, decodeURIComponent(url.pathname.slice(8)));
                if(fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({path:file});
            }
            return route.fulfill({status:404});
        });
        await page.goto('http://ec-motion.test/static/ecommerce.html');
        await page.waitForFunction(() => window.EcommerceMotion && window.EcommerceStudio && !EcommerceStudio.state.initializing);
        const animationsFor = selector => page.locator(selector).evaluate(node => node.getAnimations().map(animation => ({
            easing:animation.effect.getTiming().easing,
            duration:animation.effect.getTiming().duration,
        })));
        for(const operation of ['try_on','pose_transfer','batch_outfit','universal']) {
            await page.locator(`[data-operation="${operation}"]`).click();
            assert.equal(await page.evaluate(() => EcommerceStudio.state.operation), operation);
            const target = operation === 'batch_outfit' ? '#batchOutfitControl' : '#inputSlots';
            assert((await animationsFor(target)).some(item => item.easing.includes('cubic-bezier')));
        }
        // 快速点击不得排队或把状态回退到旧标签。
        await page.evaluate(() => {
            for(const operation of ['pose_transfer','try_on','batch_outfit','universal']) document.querySelector(`[data-operation="${operation}"]`).click();
        });
        assert.equal(await page.evaluate(() => EcommerceStudio.state.operation), 'universal');
        await page.waitForTimeout(350);
        assert.equal((await animationsFor('#inputSlots')).length, 0);

        const panel = page.locator('#advancedSettings');
        await page.locator('#modelPanelToggle').click();
        const folding = await animationsFor('#advancedSettings');
        assert(folding.some(item => item.easing.includes('cubic-bezier')));
        await page.waitForTimeout(350);
        const expanded = await page.locator('#modelPanelToggle').getAttribute('aria-expanded');
        assert(['true','false'].includes(expanded));
        await page.locator('#modelPanelToggle').click();
        await page.waitForTimeout(350);
        assert.notEqual(await page.locator('#modelPanelToggle').getAttribute('aria-expanded'), expanded);
        assert((await panel.boundingBox()).height > 0);
        // 切换标签会结束旧折叠动画，不能把新模式限制在旧高度。
        await page.evaluate(() => {
            document.getElementById('modelPanelToggle').click();
            document.querySelector('[data-operation="pose_transfer"]').click();
        });
        assert.equal((await animationsFor('#advancedSettings')).length, 0);
        await page.locator('[data-operation="universal"]').click();

        // 原生弹窗，包括批量预览、摄影棚、素材、人工验收、原图预览和标定。
        for(const id of ['assetDialog','studioDialog','qualityDialog','batchOutfitDialog','batchOutfitPreview','referencePreview','poseCalibrationDialog']) {
            await page.evaluate(id => EcommerceMotion.openDialog(document.getElementById(id)), id);
            assert((await animationsFor(`#${id}`)).some(item => item.easing.includes('cubic-bezier')));
            await page.keyboard.press('Escape');
            await page.waitForFunction(id => !document.getElementById(id).open, id);
        }
        await page.evaluate(() => EcommerceMotion.openDialog(document.getElementById('assetDialog')));
        await page.locator('#assetDialog button[value="cancel"]').click();
        await page.waitForFunction(() => !document.getElementById('assetDialog').open);
        assert.equal(await page.locator('#assetDialog').evaluate(node => node.returnValue), 'cancel');
        await page.evaluate(() => {
            const dialog = document.getElementById('studioDialog');
            EcommerceMotion.openDialog(dialog);
            EcommerceMotion.closeDialog(dialog);
            setTimeout(() => EcommerceMotion.openDialog(dialog), 40);
        });
        await page.waitForTimeout(400);
        assert.equal(await page.locator('#studioDialog').evaluate(node => node.open), true);
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => !document.getElementById('studioDialog').open);

        // 通过业务入口添加款号，确认没有因关闭动画产生重复提交。
        await page.locator('[data-operation="batch_outfit"]').click();
        await page.locator('#addBatchOutfit').click();
        await page.locator('#batchOutfitStyleName').fill('动画测试款');
        await page.locator('#confirmBatchOutfit').click();
        await page.waitForFunction(() => !document.getElementById('batchOutfitDialog').open);
        assert.equal(await page.locator('[data-batch-group]').count(), 1);

        await page.locator('#historyToggle').click();
        await page.waitForTimeout(350);
        assert.equal(await page.locator('#taskDrawer').getAttribute('aria-hidden'), 'false');
        await page.evaluate(() => {
            const list = document.getElementById('taskList');
            list.innerHTML = '<div style="height:3000px">滚动验证</div>';
        });
        const drawer = page.locator('#taskDrawer');
        await drawer.hover({position:{x:100,y:200}});
        await page.mouse.wheel(0, 400);
        // wheel 返回时事件可能尚未绘制；在真实动画帧观察中间位置。
        const middle = await page.waitForFunction(() => {
            const top = document.getElementById('taskDrawer').scrollTop;
            return top > 0 && top < 400 ? top : false;
        }, null, {polling:'raf', timeout:3000}).then(value => value.jsonValue());
        assert(middle > 0 && middle < 400, `滚动应有中间帧，实际 ${middle}`);
        await page.waitForTimeout(380);
        assert(Math.abs(await drawer.evaluate(node => node.scrollTop) - 400) <= 2);
        await page.mouse.wheel(0, 500);
        await page.waitForTimeout(60);
        await page.mouse.down(); await page.mouse.up();
        const stopped = await drawer.evaluate(node => node.scrollTop);
        await page.waitForTimeout(360);
        assert(Math.abs(await drawer.evaluate(node => node.scrollTop) - stopped) <= 2);
        await page.locator('#closeHistory').click();
        await page.waitForFunction(() => document.getElementById('drawerBackdrop').classList.contains('hidden'));
        // 快速关闭/重新打开：旧退出不能隐藏新的遮罩。
        await page.evaluate(() => {
            document.getElementById('historyToggle').click();
            document.getElementById('closeHistory').click();
            document.getElementById('historyToggle').click();
        });
        await page.waitForTimeout(350);
        assert.equal(await page.locator('#drawerBackdrop').isVisible(), true);
        await page.locator('#closeHistory').click();
        await page.waitForTimeout(350);

        for(const theme of ['light','dark']) {
            await page.evaluate(theme => document.documentElement.classList.toggle('studio-theme-dark', theme === 'dark'), theme);
            await page.screenshot({path:path.join(out, `${theme}.png`)});
        }
        await page.setViewportSize({width:390,height:844});
        await page.locator('[data-operation="try_on"]').click();
        await page.waitForTimeout(350);
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.screenshot({path:path.join(out, 'mobile.png')});

        await page.emulateMedia({reducedMotion:'reduce'});
        await page.evaluate(() => EcommerceMotion.openDialog(document.getElementById('assetDialog')));
        assert(!(await animationsFor('#assetDialog')).some(item => item.duration > 1));
        await page.evaluate(() => EcommerceMotion.closeDialog(document.getElementById('assetDialog')));
        assert.equal(await page.locator('#assetDialog').evaluate(node => node.open), false);
        await page.evaluate(() => {
            const node = document.getElementById('taskDrawer');
            EcommerceMotion.scrollTo(node, {top:0});
        });
        assert.equal(await drawer.evaluate(node => node.scrollTop), 0);
        assert(await page.evaluate(() => {
            const input = document.getElementById('batchOutfitStyleName');
            const wheel = new WheelEvent('wheel', {bubbles:true,cancelable:true,deltaY:120});
            input.dispatchEvent(wheel);
            return !wheel.defaultPrevented;
        }));
        assert.deepEqual(errors, []);
        console.log('PASS: 四模式/快速标签切换、折叠、7类弹窗与Escape/表单/重开、添加款号、抽屉、滚动中间帧/打断、深浅主题/窄屏、减少动态效果；页面异常0。截图：'+out);
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
