const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

(async () => {
    const browser = await chromium.launch({headless:true, channel:'chrome'});
    try {
        const page = await browser.newPage({viewport:{width:1500,height:900}});
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        let records = ['try_on','pose_transfer'].flatMap(operation => [
            {id:`${operation}-bad`,operation,status:'failed'},
            {id:`${operation}-running`,operation,status:'running'},
            {id:`${operation}-good`,operation,status:'succeeded',result:{images:Array.from({length:16},(_,i) => `/assets/${operation}-${i}.png`)}},
        ]);
        await page.route('http://candidates.test/**', async route => {
            const url = new URL(route.request().url());
            if(url.pathname.endsWith('/cleanup-abnormal')) {
                const operation = url.searchParams.get('operation');
                const ids = route.request().postDataJSON().ids;
                assert.ok(ids.every(id => id.startsWith(operation)));
                const removed_ids = [`${operation}-bad`];
                records = records.filter(task => !removed_ids.includes(task.id));
                return route.fulfill({json:{removed_ids,tasks:records.filter(task => task.operation === operation),cleaned_count:1}});
            }
            const remove = url.pathname.match(/\/tasks\/(.+)\/outputs\/(\d+)$/);
            if(remove) {
                assert.equal(route.request().method(),'DELETE');
                const task = records.find(task => task.id === remove[1]);
                task.result.images.splice(Number(remove[2]),1);
                return route.fulfill({json:{task_id:task.id,task,deleted:false}});
            }
            if(url.pathname === '/api/ecommerce/tasks') return route.fulfill({json:{tasks:records}});
            if(url.pathname === '/api/ecommerce/tasks/status') return route.fulfill({json:{tasks:records.filter(task => task.status === 'running'),missing:[]}});
            if(url.pathname.startsWith('/api/')) return route.fulfill({json:{}});
            if(url.pathname.startsWith('/assets/')) return route.fulfill({path:'static/images/logo.png'});
            const file = path.join(process.cwd(),decodeURIComponent(url.pathname.slice(1)));
            if(url.pathname.startsWith('/static/') && fs.existsSync(file)) return route.fulfill({path:file});
            return route.fulfill({status:404});
        });
        await page.goto('http://candidates.test/static/ecommerce.html');
        await page.waitForFunction(() => window.EcommerceStudio?.state.tasks.length === 6);
        for(const operation of ['try_on','pose_transfer']) {
            await page.locator(`[data-operation="${operation}"]`).click();
            await page.evaluate(operation => {
                const studio = window.EcommerceStudio;
                studio.renderTaskResult(studio.state.tasksById.get(`${operation}-good`));
            },operation);
            for(const width of [1500,1000,646]) {
                await page.setViewportSize({width,height:900});
                const list = page.locator('#candidateList');
                await list.evaluate(el => {el.scrollLeft = 0;});
                await list.hover();
                await page.mouse.wheel(0,280);
                await page.waitForFunction(() => document.querySelector('#candidateList').scrollLeft > 0);
                const geometry = await page.evaluate(() => {
                    const list = document.querySelector('#candidateList').getBoundingClientRect();
                    const button = document.querySelector('#clearAbnormalCandidates').getBoundingClientRect();
                    const frame = document.querySelector('#candidateList').closest('.ec-result-panel').getBoundingClientRect();
                    return {listRight:list.right,buttonLeft:button.left,buttonRight:button.right,frameRight:frame.right};
                });
                assert.ok(geometry.listRight <= geometry.buttonLeft + 1,JSON.stringify(geometry));
                assert.ok(geometry.buttonRight <= geometry.frameRight,JSON.stringify(geometry));
            }
            await page.setViewportSize({width:1500,height:900});
            await page.locator('#candidateList').evaluate(el => {el.scrollLeft = 0;});
            const before = await page.locator('.ec-candidate img').count();
            await page.locator(`[data-remove-output="${operation}-good"]`).first().click();
            await page.waitForFunction(count => document.querySelectorAll('.ec-candidate img').length === count - 1,before);
            await page.locator('#clearAbnormalCandidates').click();
            await page.waitForFunction(id => !window.EcommerceStudio.state.tasksById.has(id),`${operation}-bad`);
            assert.equal(await page.locator(`[data-task-candidate="${operation}-running"]`).count(),1);
            fs.mkdirSync('.codex-tmp',{recursive:true});
            await page.screenshot({path:`.codex-tmp/candidate-controls-${operation}.png`});
        }
        await page.reload();
        await page.waitForFunction(() => window.EcommerceStudio?.state.tasks.length === 4);
        for(const operation of ['try_on','pose_transfer']) {
            assert.equal(await page.evaluate(op => window.EcommerceStudio.state.tasksById.get(`${op}-good`).result.images.length,operation),15);
        }
        assert.deepEqual(errors,[]);
        console.log('PASS: both modes, wheel and footer at 3 widths, per-image removal, cleanup isolation, active task protection and reload');
    } finally { await browser.close(); }
})().catch(error => {console.error(error);process.exitCode=1;});
