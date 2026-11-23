const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

(async () => {
    const browser = await chromium.launch({headless:true, channel:'chrome'});
    try {
        const page = await browser.newPage({viewport:{width:1690,height:964}});
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const image = '/assets/output/good.png';
        let records = Array.from({length:12}, (_,index) => ({id:`good-${index}`, operation:'universal', status:'succeeded', created_at:100-index, result:{images:[image]}}));
        records.unshift({id:'failed',operation:'universal',status:'failed',created_at:101}, {id:'gone',operation:'universal',status:'succeeded',created_at:102,result:{images:['/assets/output/gone.png']}}, {id:'running',operation:'universal',status:'running',created_at:103});
        let cleanupCalls = 0;
        let failCleanup = false;
        await page.route('http://cleanup.test/**', async route => {
            const url = new URL(route.request().url());
            if(url.pathname === '/api/ecommerce/tasks/cleanup-abnormal') {
                cleanupCalls++;
                if(cleanupCalls <= 2) assert.ok(route.request().postDataJSON().ids.includes('failed'));
                if(failCleanup) return route.fulfill({status:500,json:{detail:'清理服务暂不可用'}});
                await new Promise(resolve => setTimeout(resolve,150));
                records = records.filter(task => !['failed','gone'].includes(task.id));
                return route.fulfill({json:{removed_ids:cleanupCalls === 2 ? ['failed','gone'] : [],tasks:records,cleaned_count:cleanupCalls === 2 ? 2 : 0}});
            }
            if(url.pathname === '/api/ecommerce/capabilities') return route.fulfill({json:{models:[],providers:[],reference_slot_types:[]}});
            if(url.pathname === '/api/ecommerce/tasks') return route.fulfill({json:{tasks:records}});
            if(url.pathname === '/api/ecommerce/tasks/status') return route.fulfill({json:{tasks:[{id:'running',status:'running'}],missing:[]}});
            if(url.pathname.startsWith('/api/ecommerce/tasks/')) return route.fulfill({json:records.find(task => task.id === url.pathname.split('/').pop()) || {}});
            if(url.pathname.startsWith('/api/')) return route.fulfill({json:{}});
            if(url.pathname.startsWith('/assets/')) return url.pathname.includes('gone') ? route.fulfill({status:404}) : route.fulfill({path:'static/images/logo.png'});
            if(url.pathname.startsWith('/static/')) {
                const file = path.join(process.cwd(), decodeURIComponent(url.pathname.slice(1)));
                if(fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({path:file});
            }
            return route.fulfill({status:404});
        });
        await page.goto('http://cleanup.test/static/ecommerce.html');
        await page.waitForFunction(() => window.EcommerceStudio?.state.tasks.length === 15);
        await page.evaluate(() => {
            const studio = window.EcommerceStudio;
            studio.renderTaskResult(studio.state.tasksById.get('failed'));
        });
        const button = page.locator('#clearAbnormalCandidates');
        assert.equal(await button.textContent(), '清理异常');
        assert.ok(await page.locator('script[src*="/js/i18n.js"]').getAttribute('src').then(src => src.includes('cleanup-abnormal.2')));
        for(const viewport of [{width:1690,height:964},{width:1000,height:700},{width:646,height:715}]) {
            await page.setViewportSize(viewport);
            const geometry = await page.evaluate(() => {
                const rect = selector => {const r=document.querySelector(selector).getBoundingClientRect();return {top:r.top,bottom:r.bottom,left:r.left,right:r.right};};
                const list = document.querySelector('#candidateList');
                list.scrollTop = list.scrollHeight;
                return {button:rect('#clearAbnormalCandidates'), list:rect('#candidateList'), frame:rect('.ec-result-frame'), scrollable:list.scrollHeight>list.clientHeight};
            });
            assert.ok(geometry.scrollable, JSON.stringify({viewport,geometry}));
            assert.ok(geometry.list.bottom <= geometry.button.top + 1);
            assert.ok(geometry.button.bottom <= geometry.frame.bottom);
            assert.ok(geometry.button.right <= geometry.frame.right);
        }
        // 请求失败保留原有记录，并恢复按钮。
        failCleanup = true;
        await button.click();
        await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('清理服务暂不可用'));
        assert.equal(await page.locator('[data-task-candidate="failed"]').count(),1);
        assert.equal(await button.isEnabled(),true);
        failCleanup = false;
        await button.click();
        assert.equal(await button.isDisabled(),true);
        // 清理等待期间的普通交互不能丢弃服务端已经完成的删除结果。
        await page.evaluate(() => document.dispatchEvent(new Event('input', {bubbles:true})));
        await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('已清理 2'));
        assert.equal(cleanupCalls,2);
        assert.equal(await button.textContent(), '清理异常');
        assert.equal(await page.locator('[data-task-candidate="failed"], [data-task-candidate="gone"]').count(),0);
        assert.equal(await page.locator('[data-task-candidate="running"]').count(),1);
        assert.equal(await page.locator('[data-task-candidate^="good-"]').count(),12);
        assert.ok((await page.locator('#afterImage').getAttribute('src')).includes('good.png'));
        await page.setViewportSize({width:1690,height:964});
        await page.evaluate(() => document.documentElement.classList.add('studio-theme-dark'));
        fs.mkdirSync('.codex-tmp', {recursive:true});
        await page.screenshot({path:'.codex-tmp/ecommerce-cleanup-abnormal.png'});
        await page.reload();
        await page.waitForFunction(() => window.EcommerceStudio?.state.tasks.length === 13);
        assert.equal(await page.locator('[data-task-candidate="failed"], [data-task-candidate="gone"]').count(),0);
        await page.locator('[data-operation="pose_transfer"]').click();
        assert.equal(await button.isVisible(),false);
        await page.route('http://cleanup.test/static/js/i18n/ecommerce.js*', async route => {
            const old = fs.readFileSync('static/js/i18n/ecommerce.js','utf8').split('\n').filter(line => !/"ecommerce\.(clearAbnormal|clearingAbnormal|abnormalCleared|noAbnormalCandidates)"/.test(line)).join('\n');
            return route.fulfill({contentType:'application/javascript',body:old});
        });
        await page.reload();
        await page.waitForFunction(() => document.querySelector('#clearAbnormalCandidates')?.textContent === '清理异常');
        await page.evaluate(() => window.EcommerceStudio.renderTaskResult(window.EcommerceStudio.state.tasksById.get('good-0')));
        await button.click();
        await page.waitForFunction(() => document.querySelector('#toast').textContent === '没有需要清理的异常缩略图');
        assert.equal(await button.isEnabled(),true);
        assert.equal(await button.textContent(),'清理异常');
        assert.deepEqual(errors,[]);
        console.log('cleanup abnormal UI: fixed footer at 3 viewports, failure recovery, pending state, retained outputs, fallback, reload and mode isolation passed');
    } finally { await browser.close(); }
})().catch(error => {console.error(error);process.exitCode=1;});
