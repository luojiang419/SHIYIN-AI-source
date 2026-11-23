// 正式页面浏览器回归；接口与图片使用隔离响应，不读写真实用户数据。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const webRoot = path.resolve(process.env.ECOMMERCE_TEST_WEB_ROOT || 'static');

(async () => {
    const browser = await chromium.launch({headless:true, channel:'chrome'});
    try {
        const page = await browser.newPage({viewport:{width:1440,height:980}});
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        let releaseUpload;
        await page.route('http://clear-inputs.test/**', async route => {
            const url = new URL(route.request().url());
            if(url.pathname === '/api/account/me') return route.fulfill({json:{account:{id:'clear-inputs-test'}}});
            if(url.pathname === '/api/ai/upload') {
                await new Promise(resolve => {releaseUpload = resolve;});
                return route.fulfill({json:{files:[{url:'/assets/upload.png',name:'upload.png'}]}});
            }
            if(url.pathname === '/api/ecommerce/capabilities') return route.fulfill({json:{models:[{provider_id:'keep-provider',model:'keep-model',max_reference_images:20}],providers:[{id:'keep-provider',name:'测试平台'}],reference_slot_types:[]}});
            if(url.pathname === '/api/ecommerce/tasks') return route.fulfill({json:{tasks:[]}});
            if(url.pathname.startsWith('/api/')) return route.fulfill({json:{}});
            if(url.pathname.startsWith('/assets/')) return route.fulfill({path:path.join(webRoot,'images/logo.png')});
            if(url.pathname.startsWith('/static/')) {
                const file = path.join(webRoot, decodeURIComponent(url.pathname.slice('/static/'.length)));
                if(fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({path:file});
            }
            return route.fulfill({status:404});
        });
        await page.goto('http://clear-inputs.test/static/ecommerce.html');
        await page.waitForFunction(() => window.EcommerceStudio && !EcommerceStudio.state.initializing && EcommerceStudio.state.capabilities);
        await page.evaluate(() => {
            const api = EcommerceStudio, state = api.state;
            const image = {url:'/assets/reference.png',name:'参考.png',width:100,height:100,kind:'image'};
            for(const operation of ['universal','try_on','pose_transfer']) {
                state.workspaces[operation].inputs = operation === 'universal'
                    ? {ref_fixture:{...image,role:'subject',reference_type:'subject',reference_id:'ref_fixture',instruction:'单图说明'}}
                    : {source:{...image,role:'source',instruction:'单图说明'},background:{...image,role:'background'}};
                Object.assign(state.options[operation], {instruction:operation+' 提示词',instruction_mentions:[{id:'fixture',url:image.url}],studio_reference:'studio_gray'});
            }
            state.options.pose_transfer.calibration = {regions:[{id:'region-one'}]};
            state.workspaces.pose_transfer.poseDepth = {status:'ready',url:'/assets/depth.png'};
            state.inputs = state.workspaces.universal.inputs;
            state.currentTask = {id:'keep-output',status:'succeeded',operation:'universal',result:{images:['/assets/result.png']}};
            state.providerId = 'keep-provider';state.model = 'keep-model';state.resolution = '4k';
            api.renderTaskResult(state.currentTask);
            api.renderInputs();api.renderOperationControls();api.persistSettings();
        });
        const visibleButton = () => page.locator('.ec-clear-inputs:not([data-batch-clear-inputs]):visible');
        const settings = () => page.evaluate(() => JSON.parse(localStorage.getItem('studio_ecommerce_settings_v2')));
        const checkButton = async selector => {
            assert.equal(await visibleButton().count(),1);
            assert.equal(await page.locator(selector).textContent(),'清空输入');
            const geometry = await page.locator(selector).evaluate(button => {
                const r = button.getBoundingClientRect(), head = button.parentElement.getBoundingClientRect();
                return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,headLeft:head.left,headRight:head.right,headTop:head.top,headBottom:head.bottom,width:innerWidth};
            });
            assert.ok(geometry.left >= geometry.headLeft && geometry.right <= geometry.headRight + 1,JSON.stringify(geometry));
            assert.ok(geometry.top >= geometry.headTop && geometry.bottom <= geometry.headBottom + 1,JSON.stringify(geometry));
            assert.ok(geometry.left >= 0 && geometry.right <= geometry.width,JSON.stringify(geometry));
        };
        await checkButton('.ec-model-clear-inputs');
        const modelPanelExpanded = await page.locator('#modelPanelToggle').getAttribute('aria-expanded');
        await page.locator('.ec-model-clear-inputs').click();
        let saved = await settings();
        assert.ok(Object.values(saved.workspaces.universal.inputs).every(image => !image.url && !image.instruction));
        assert.equal(saved.options.universal.instruction,'');assert.deepEqual(saved.options.universal.instruction_mentions,[]);
        assert.equal(saved.options.universal.studio_reference,'');
        assert.equal(saved.options.pose_transfer.instruction,'pose_transfer 提示词');
        assert.equal(saved.workspaces.pose_transfer.inputs.source.url,'/assets/reference.png');
        assert.equal(saved.provider_id,'keep-provider');assert.equal(saved.model,'keep-model');assert.equal(saved.resolution,'4k');
        assert.equal(saved.workspaces.universal.current_task_id,'keep-output');
        assert.equal(await page.locator('#modelPanelToggle').getAttribute('aria-expanded'),modelPanelExpanded);
        assert.equal(await page.locator('#operationControls .pre-editor').textContent(),'');
        await page.locator('#operationControls .pre-editor').focus();await page.keyboard.press('Control+z');
        assert.equal(await page.locator('#operationControls .pre-editor').textContent(),'');

        // 正在上传时清空，迟到的响应不能重新填入图片。
        await page.evaluate(() => {window.pendingInputUpload = EcommerceStudio.uploadInput(new File(['fixture'],'pending.png',{type:'image/png'}),'ref_fixture');});
        await page.waitForFunction(() => EcommerceStudio.state.uploadsInFlight > 0);
        await page.locator('.ec-model-clear-inputs').click();
        while(!releaseUpload) await new Promise(resolve => setTimeout(resolve,10));
        releaseUpload();
        await page.evaluate(() => window.pendingInputUpload);
        assert.ok(await page.evaluate(() => Object.values(EcommerceStudio.state.inputs).every(image => !image.url && !image.preview_url)));

        await page.locator('[data-operation="pose_transfer"]').click();
        await checkButton('#inputModule [data-clear-inputs]');
        await page.locator('#inputModule [data-clear-inputs]').click();
        saved = await settings();
        assert.deepEqual(saved.workspaces.pose_transfer.inputs,{});
        assert.equal(saved.workspaces.pose_transfer.pose_depth,null);
        assert.equal(saved.options.pose_transfer.instruction,'');assert.deepEqual(saved.options.pose_transfer.instruction_mentions,[]);
        assert.equal(saved.options.pose_transfer.calibration,undefined);
        assert.ok(saved.workspaces.try_on.inputs.source.url);
        await page.evaluate(() => StudioPageState.flushAll());
        await page.reload();
        await page.waitForFunction(() => window.EcommerceStudio && !EcommerceStudio.state.initializing);
        assert.equal(await page.evaluate(() => EcommerceStudio.state.operation),'pose_transfer');
        assert.deepEqual(await page.evaluate(() => EcommerceStudio.state.inputs),{});
        assert.equal(await page.locator('#operationControls .pre-editor').textContent(),'');

        await page.locator('[data-operation="batch_outfit"]').click();
        await page.evaluate(() => {
            EcommerceBatchOutfit.hydrate({groups:['one','two'].map(id => ({id,style_name:'款号 '+id,instruction:'换款提示词',instruction_mentions:[{id:'ref'}],status:'succeeded',inputs:{scene:{url:'/assets/scene.png'},target_image:[{url:'/assets/garment.png'}]},fabric_details:{'/assets/garment.png':{url:'/assets/fabric.png'}},control_map:{url:'/assets/depth.png'},works:[{url:'/assets/work.png',name:'已有作品'}]})),selected_group_id:'two'});
        });
        await checkButton('#clearBatchOutfitInputs');
        const otherGroupBefore = (await page.evaluate(() => EcommerceBatchOutfit.snapshot())).groups[1];
        await page.evaluate(() => {window.otherGroupEditor=document.querySelector('[data-batch-group="two"] .pre-editor');});
        await page.locator('[data-batch-clear-inputs="one"]').click();
        const singleCleared = await page.evaluate(() => EcommerceBatchOutfit.snapshot());
        assert.deepEqual(singleCleared.groups[0].inputs,{});assert.equal(singleCleared.groups[0].instruction,'');
        assert.deepEqual(singleCleared.groups[0].instruction_mentions,[]);assert.deepEqual(singleCleared.groups[0].fabric_details,{});
        assert.equal(singleCleared.groups[0].control_map,null);assert.equal(singleCleared.groups[0].works[0].url,'/assets/work.png');
        assert.deepEqual(singleCleared.groups[1],otherGroupBefore);assert.equal(singleCleared.selected_group_id,'two');
        assert.equal(await page.locator('[data-batch-group="one"] .pre-editor').textContent(),'');
        assert.equal(await page.evaluate(() => window.otherGroupEditor===document.querySelector('[data-batch-group="two"] .pre-editor')),true);
        await page.locator('[data-batch-group="one"] .pre-editor').focus();await page.keyboard.press('Control+z');
        assert.equal(await page.locator('[data-batch-group="one"] .pre-editor').textContent(),'');
        await page.evaluate(() => StudioPageState.flushAll());
        await page.reload();
        await page.waitForFunction(() => window.EcommerceStudio && !EcommerceStudio.state.initializing && window.EcommerceBatchOutfit);
        const singleRestored = await page.evaluate(() => EcommerceBatchOutfit.snapshot());
        assert.deepEqual(singleRestored.groups[0].inputs,{});assert.equal(singleRestored.groups[0].instruction,'');
        assert.deepEqual(singleRestored.groups[1],otherGroupBefore);
        await page.locator('[data-batch-group="two"] header strong').click();
        await page.locator('#clearBatchOutfitInputs').click();
        let batch = await page.evaluate(() => EcommerceBatchOutfit.snapshot());
        assert.ok((await page.locator('#batchOutfitGroups .pre-editor').allTextContents()).every(value => value === ''));
        await page.locator('#batchOutfitGroups .pre-editor').first().focus();await page.keyboard.press('Control+z');
        assert.equal(await page.locator('#batchOutfitGroups .pre-editor').first().textContent(),'');
        assert.equal(batch.groups.length,2);assert.equal(batch.selected_group_id,'two');
        for(const group of batch.groups) {
            assert.deepEqual(group.inputs,{});assert.deepEqual(group.fabric_details,{});
            assert.equal(group.instruction,'');assert.deepEqual(group.instruction_mentions,[]);assert.equal(group.control_map,null);
            assert.equal(group.works[0].url,'/assets/work.png');
        }
        await page.evaluate(() => StudioPageState.flushAll());
        await page.reload();
        await page.waitForFunction(() => window.EcommerceStudio && !EcommerceStudio.state.initializing && window.EcommerceBatchOutfit);
        batch = await page.evaluate(() => EcommerceBatchOutfit.snapshot());
        assert.equal(batch.groups.length,2);assert.deepEqual(batch.groups[0].inputs,{});assert.equal(batch.groups[1].instruction,'');
        await page.evaluate(() => {const value=EcommerceBatchOutfit.snapshot();value.groups[0].status='uploading';value.groups[0].instruction='保留处理中输入';EcommerceBatchOutfit.hydrate(value);});
        assert.equal(await page.locator('#clearBatchOutfitInputs').isDisabled(),true);
        assert.equal(await page.locator('[data-batch-clear-inputs="one"]').isDisabled(),true);
        assert.equal(await page.locator('[data-batch-clear-inputs="two"]').isEnabled(),true);
        await page.evaluate(() => EcommerceBatchOutfit.clearInputs());
        assert.equal((await page.evaluate(() => EcommerceBatchOutfit.snapshot())).groups[0].instruction,'保留处理中输入');
        await page.evaluate(() => EcommerceBatchOutfit.clearGroupInputs('one'));
        assert.equal((await page.evaluate(() => EcommerceBatchOutfit.snapshot())).groups[0].instruction,'保留处理中输入');
        await page.locator('[data-batch-clear-inputs="two"]').click();
        assert.equal((await page.evaluate(() => EcommerceBatchOutfit.snapshot())).groups[0].instruction,'保留处理中输入');
        await page.evaluate(() => {const value=EcommerceBatchOutfit.snapshot();value.groups[0].status='succeeded';EcommerceBatchOutfit.hydrate(value);});

        for(const operation of ['universal','batch_outfit','pose_transfer']) {
            await page.locator(`[data-operation="${operation}"]`).click();
            for(const viewport of [{width:1440,height:980},{width:800,height:760},{width:390,height:844}]) {
                await page.setViewportSize(viewport);
                const selector = operation === 'batch_outfit' ? '#clearBatchOutfitInputs' : operation === 'pose_transfer' ? '#inputModule [data-clear-inputs]' : '.ec-model-clear-inputs';
                await page.locator(selector).scrollIntoViewIfNeeded();
                await checkButton(selector);
                if(operation === 'batch_outfit') {
                    for(const button of await page.locator('[data-batch-clear-inputs]').all()) {
                        const geometry = await button.evaluate(clear => {
                            const group = clear.closest('header').getBoundingClientRect(), box = clear.getBoundingClientRect(), run = clear.nextElementSibling.getBoundingClientRect();
                            return {left:box.left,right:box.right,top:box.top,bottom:box.bottom,groupLeft:group.left,groupRight:group.right,groupTop:group.top,groupBottom:group.bottom,runLeft:run.left};
                        });
                        assert.ok(geometry.left>=geometry.groupLeft && geometry.right<=geometry.runLeft && geometry.right<=geometry.groupRight,JSON.stringify(geometry));
                        assert.ok(geometry.top>=geometry.groupTop && geometry.bottom<=geometry.groupBottom,JSON.stringify(geometry));
                    }
                }
            }
            await page.setViewportSize({width:1440,height:980});
            await page.evaluate(() => document.documentElement.classList.add('studio-theme-dark'));
            fs.mkdirSync('.codex-tmp',{recursive:true});
            await page.screenshot({path:`.codex-tmp/ecommerce-clear-inputs-${operation}.png`});
        }
        saved = await settings();assert.ok(saved.workspaces.try_on.inputs.source.url);assert.equal(saved.options.try_on.instruction,'try_on 提示词');
        assert.deepEqual(errors,[]);
        console.log('PASS: 页面/单款清空、其他款与编辑器隔离、提示词与引用清理、上传竞态、刷新恢复、作品保留、按款忙碌保护、9 种模式/视口布局；页面脚本错误 0。');
    } finally {await browser.close();}
})().catch(error => {console.error(error);process.exitCode=1;});
