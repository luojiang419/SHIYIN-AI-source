const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

(async () => {
    const browser = await chromium.launch({headless:true,channel:'chrome'});
    try {
        const page = await browser.newPage({viewport:{width:1500,height:900}});
        const errors = [];
        page.on('pageerror',error => errors.push(error.message));
        await page.route('http://work-motion.test/**',async route => {
            const url = new URL(route.request().url());
            if(url.pathname === '/api/ecommerce/tasks') return route.fulfill({json:{tasks:[]}});
            if(url.pathname.startsWith('/api/')) return route.fulfill({json:{}});
            if(url.pathname.startsWith('/assets/')) return route.fulfill({path:'static/images/logo.png'});
            const file = path.join(process.cwd(),decodeURIComponent(url.pathname.slice(1)));
            if(url.pathname.startsWith('/static/') && fs.existsSync(file)) return route.fulfill({path:file});
            return route.fulfill({status:404});
        });
        await page.goto('http://work-motion.test/static/ecommerce.html');
        await page.waitForFunction(() => window.EcommerceStudio && !EcommerceStudio.state.initializing);
        const verify = async selector => {
            const data = await page.locator(selector).evaluate(node => {
                const animation = node.getAnimations().find(a => a.effect.getTiming().duration === 320);
                if(!animation) return null;
                animation.pause();
                animation.currentTime = 160;
                const middle = getComputedStyle(node).opacity;
                const timing = animation.effect.getTiming();
                animation.finish();
                return {middle:Number(middle),easing:timing.easing};
            });
            assert.ok(data,`missing preview animation: ${selector}`);
            assert.match(data.easing,/cubic-bezier/);
            assert.ok(data.middle > .35 && data.middle < 1,JSON.stringify(data));
        };
        for(const operation of ['universal','try_on','pose_transfer']) {
            await page.locator(`[data-operation="${operation}"]`).click();
            await page.evaluate(operation => EcommerceStudio.renderTaskResult({id:`${operation}-test`,operation,status:'succeeded',result:{images:['/assets/one.png','/assets/two.png','/assets/three.png']}}),operation);
            await page.locator('[data-candidate-index="1"]').click();
            const preview = operation === 'try_on' ? '.ec-tryon-final-art' : '#compareStage';
            await verify(preview);
            // 快速切换不排队，最终选择和完整显示不受动画影响。
            await page.evaluate(() => {
                for(const index of [0,2,1,2]) document.querySelector(`[data-candidate-index="${index}"]`).click();
            });
            assert.equal(await page.evaluate(() => EcommerceStudio.state.selectedOutput),2);
            assert.equal(await page.locator(preview).evaluate(node => node.getAnimations().length),1);
            await verify(preview);
            assert.equal(await page.locator('[data-candidate-index="2"]').getAttribute('class').then(value => value.includes('active')),true);
        }
        await page.locator('[data-operation="try_on"]').click();
        await page.evaluate(() => {
            EcommerceStudio.state.tryOnGuide.task = {id:'guide',status:'succeeded',result:{images:['/assets/guide.png']}};
            EcommerceStudio.state.tryOnGuide.view = 'tryon';
            EcommerceStudio.renderTaskResult(EcommerceStudio.state.currentTask);
        });
        await page.locator('[data-tryon-result-view="guide"]').click();
        await verify('.ec-tryon-guide-result');
        await page.locator('[data-tryon-result-view="tryon"]').click();
        await verify('.ec-tryon-final-art');

        await page.locator('[data-operation="batch_outfit"]').click();
        await page.evaluate(() => {
            const saved = EcommerceBatchOutfit.snapshot();
            saved.groups = [{id:'motion-group',style_name:'缓动验证',inputs:{},works:[]}];
            saved.groups[0].status = 'succeeded';
            saved.groups[0].works = [{url:'/assets/one.png',workId:'1'},{url:'/assets/two.png',workId:'2'}];
            saved.selected_group_id = saved.groups[0].id;
            EcommerceBatchOutfit.hydrate(saved);
        });
        await page.locator('[data-batch-work-index="1"]').click();
        await verify('[data-batch-work-stage]');
        await page.locator('[data-batch-work-preview]').click();
        await page.locator('[data-batch-preview-step="-1"]').click();
        await verify('#batchOutfitPreviewMedia');
        await page.evaluate(() => document.querySelector('#batchOutfitPreview').close());
        await page.emulateMedia({reducedMotion:'reduce'});
        await page.locator('[data-operation="pose_transfer"]').click();
        await page.locator('[data-candidate-index="0"]').click();
        assert.equal(await page.locator('#compareStage').evaluate(node => node.getAnimations().length),0);
        assert.equal(await page.evaluate(() => EcommerceStudio.state.selectedOutput),0);
        assert.deepEqual(errors,[]);
        console.log('PASS: all 4 tabs, guide/final, batch fullscreen, cubic-bezier intermediate states, rapid clicks and reduced motion');
    } finally { await browser.close(); }
})().catch(error => {console.error(error);process.exitCode=1;});
