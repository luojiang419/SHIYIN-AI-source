// 启动隔离数据的正式 main.py 后运行；仅目录选择和桌面宿主消息使用边界替身。
// 配置 GET/PUT、账号会话、存储汇总、组件能力及前端资源均走真实服务。
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {chromium} = require('playwright');
const base = process.env.SETTINGS_TEST_BASE || 'http://127.0.0.1:8938';
const output = path.resolve('.codex-tmp/settings-navigation');

(async () => {
    const browser = await chromium.launch({headless:true});
    try {
        const context = await browser.newContext({viewport:{width:1180,height:1050},reducedMotion:'reduce'});
        // 仅允许在显式启动的测试地址中运行，首次账号应为隔离实例管理员。
        const setup = await context.request.get(base + '/api/account/setup');
        assert.ok(setup.ok());
        const credentials = {account:'SettingsLayoutTest',password:'Settings-test-only-248'};
        let login = await context.request.post(base + '/api/account/register',{data:credentials});
        if(login.status() === 409) login = await context.request.post(base + '/api/account/login',{data:credentials});
        assert.ok(login.ok(),await login.text());
        assert.equal((await login.json()).account.is_admin,true,'测试服务必须使用独立数据目录');
        const request = context.request;
        const runtime = await request.get(base + '/api/runtime/info');
        assert.ok(runtime.ok());
        assert.equal(path.resolve((await runtime.json()).paths.data_root),path.resolve(process.env.SETTINGS_TEST_DATA_DIR || '.codex-tmp/settings-navigation-data'),'禁止在真实数据目录运行此测试');
        const config = async () => {
            const response = await request.get(base + '/api/app-settings');
            assert.ok(response.ok()); return response.json();
        };
        const selectedDir = path.join(output,'selected-downloads');
        await fs.mkdir(output,{recursive:true});
        await context.route('**/api/app-settings/select-quick-save-directory',route => route.fulfill({json:{selected:true,path:selectedDir}}));
        await context.route('**/api/app-settings/select-generated-output-directory',route => route.fulfill({json:{selected:true,path:path.join(output,'generated')}}));
        await context.route(base + '/settings-test-shell',route => route.fulfill({contentType:'text/html',body:`<!doctype html><html><body style="margin:0"><iframe id="settings" src="/static/app-settings.html" style="width:100%;height:1050px;border:0"></iframe><script>
            window.desktopSettings={updatePolicy:'automatic',networkMode:'automaticProxy',manualProxyUrl:'http://127.0.0.1:7890',lanUpdateEnabled:true,lanUpdateUrl:'http://192.168.0.24:3011'};
            window.updateChecks=0;
            addEventListener('message',event=>{
                if(event.origin!==location.origin)return;
                const data=event.data||{};
                if(!['desktop-update-settings:get','desktop-update-settings:save','desktop-update:check'].includes(data.type))return;
                if(data.type==='desktop-update-settings:save')window.desktopSettings={...data.settings};
                if(data.type==='desktop-update:check')window.updateChecks++;
                event.source.postMessage({type:'desktop-update-settings:response',requestId:data.requestId,settings:window.desktopSettings},location.origin);
            });
        </script></body></html>`}));
        const page = await context.newPage(),errors = [];
        page.on('pageerror',error => errors.push(error.message));
        await page.goto(base + '/settings-test-shell');
        const frame = page.frameLocator('#settings');
        const nav = async name => frame.locator(`[data-settings-category="${name}"]`).click();
        const search = async text => frame.locator('#settingsSearch').fill(text);
        const ready = async () => {
            await frame.locator('#imagePromptOptimization').waitFor({state:'attached'});
            await page.waitForFunction(() => !document.querySelector('#settings').contentDocument.getElementById('imagePromptOptimization').disabled);
        };
        await ready();
        assert.equal(await frame.locator('body').evaluate(() => {
            const ids = [...document.querySelectorAll('[id]')].map(element => element.id);
            return ids.length === new Set(ids).size;
        }),true,'设置控件不得复制或产生重复 ID');
        const visibleCards = frame.locator('.app-settings-card:not([hidden])');
        assert.equal(await frame.locator('.app-settings-card').count(),12);
        assert.equal(await visibleCards.count(),4);
        assert.deepEqual(await visibleCards.evaluateAll(cards => cards.map(card => card.getAttribute('aria-labelledby'))),['closeBehaviorTitle','quickSaveTitle','imagePromptOptimizationTitle','arrangeSpacingTitle']);
        await nav('general');
        await frame.locator('input[name="closeBehavior"][value="minimize_to_tray"]').check();
        await assertEventually(async () => (await config()).close_behavior === 'minimize_to_tray');
        await nav('canvas');
        const enabled = !(await frame.locator('#imagePromptOptimization').isChecked());
        await frame.locator('#imagePromptOptimization').setChecked(enabled);
        await assertEventually(async () => (await config()).image_node_prompt_optimization === enabled);
        await frame.locator('#arrangeSpacing').fill('120');
        await frame.locator('#arrangeSpacing').dispatchEvent('change');
        await assertEventually(async () => (await config()).canvas_arrange_spacing === 120);
        assert.equal(await frame.locator('#arrangeSpacingValue').innerText(),'120 px');
        await frame.locator('#groupArrangeSpacing').fill('42');
        await frame.locator('#groupArrangeSpacing').dispatchEvent('change');
        await assertEventually(async () => (await config()).canvas_group_arrange_spacing === 42);
        await nav('save');
        // 目录控件只在静默模式显示；先选模式再选择目录。
        if((await config()).quick_save_mode !== 'silent') await frame.locator('#quickSaveOptions label').filter({hasText:'静默保存'}).click();
        if(!await frame.locator('#quickSaveDirectoryControl').isVisible()) await frame.locator('#quickSaveOptions label').filter({hasText:'静默保存'}).click();
        await frame.locator('#chooseQuickSaveDirectory').click();
        await assertEventually(async () => (await config()).quick_save_dir === selectedDir);
        await frame.locator('#chooseGeneratedOutput').click();
        await assertEventually(async () => (await config()).generated_output_dir === path.join(output,'generated'));
        await nav('models');
        assert.equal(await frame.locator('#topazDetails').getAttribute('open'),'');
        assert.equal(await frame.locator('#topazInstallDir').isVisible(),true);
        assert.equal(await frame.locator('#checkTopazInstall').isVisible(),true);
        await frame.locator('#depthMapMode').selectOption('professional');
        await assertEventually(async () => (await config()).depth_map_mode === 'professional');
        await frame.locator('#depthModelPreference').selectOption('lite');
        await assertEventually(async () => (await config()).depth_model_preference === 'lite');
        await search('保'); await search('保存');
        assert.ok(await frame.locator('mark[data-settings-match]').count());
        assert.ok(await frame.locator('section[aria-labelledby="generatedOutputTitle"]').isVisible());
        await search('Ctrl+Z');
        assert.equal(await frame.locator('[data-shortcut-record]').count(),2);
        await search('重构视界');
        assert.equal(await frame.locator('[data-shortcut-record]').count(),5);
        await frame.locator('[data-shortcut-record="atlas.manualSelect"]').click();
        await page.keyboard.press('Alt+1');
        await assertEventually(async () => (await config()).shortcut_bindings['atlas.manualSelect'] === 'Alt+1');
        await nav('keys');
        await frame.locator('#shortcutSearch').pressSequentially('Ctrl+Z');
        assert.equal(await frame.locator('[data-shortcut-record]').count(),2);
        await frame.locator('#shortcutCategory').selectOption('画布操作');
        assert.equal(await frame.locator('[data-shortcut-record]').count(),1);
        await frame.locator('#shortcutSearch').fill('手动框选');
        await frame.getByRole('button',{name:'搜索全部功能',exact:true}).click();
        assert.equal(await frame.locator('[data-shortcut-record]').count(),1);
        await frame.locator('#clearShortcutSearch').click();
        await frame.locator('#shortcutSearch').fill('重构视界');
        await frame.locator('[data-shortcut-record="atlas.toggleMask"]').click();
        await page.keyboard.press('Alt+1');
        assert.ok((await frame.locator('#shortcutConflict').innerText()).includes('冲突'));
        await page.keyboard.press('Escape');
        assert.equal(await frame.locator('.app-settings-shortcut-binding.recording').count(),0);
        await frame.locator('#clearShortcutSearch').click();
        assert.equal(await frame.locator('[data-shortcut-record]').count(),8);
        await frame.locator('#shortcutNextPage').click();
        assert.ok((await frame.locator('#shortcutPageSummary').innerText()).startsWith('9–16'));
        await frame.locator('#shortcutSearch').fill('重构视界');
        assert.equal(await frame.locator('#shortcutPagination').isVisible(),false);
        await nav('updates');
        const check = frame.locator('.app-settings-view-heading #checkDesktopUpdate');
        assert.equal(await check.count(),1); assert.equal(await check.isVisible(),true);
        assert.equal(await frame.locator('#updateManualProxy').isVisible(),false);
        await frame.locator('#updateNetworkMode').selectOption('manualProxy');
        assert.equal(await frame.locator('#updateManualProxy').isVisible(),true);
        await check.click();
        await assertEventually(async () => await page.evaluate(() => window.updateChecks) === 1);
        await frame.locator('#updateLanEnabled').uncheck();
        assert.equal(await frame.locator('#updateLanUrl').isVisible(),false);
        await search('局域网更新地址');
        assert.equal(await frame.locator('#updateLanUrl').isVisible(),true);
        assert.equal(await frame.locator('#updateLanEnabled').isChecked(),false);
        await search('<不存在的设置>');
        assert.equal(await frame.locator('#settingsEmpty').isVisible(),true);
        await frame.locator('#resetSettingsSearch').click();
        await nav('storage');
        await frame.locator('#refreshStorageSummary').click();
        await assertEventually(async () => (await frame.locator('#storageMediaTotal').innerText()) !== '--');
        // 会话恢复必须保留当前分类和局部搜索，真实配置刷新后仍一致。
        await nav('keys'); await frame.locator('#shortcutSearch').fill('重构视界');
        await page.waitForTimeout(500);
        await page.locator('#settings').evaluate(iframe => iframe.contentWindow.location.reload());
        await ready();
        await frame.locator('[data-settings-category="keys"][aria-current="page"]').waitFor();
        assert.equal(await frame.locator('#shortcutSearch').inputValue(),'重构视界');
        assert.equal((await config()).depth_model_preference,'lite');
        for(const theme of ['light','dark','pure-white']){
            await page.evaluate(theme => { localStorage.setItem('studio_theme',theme); },theme);
            await page.locator('#settings').evaluate(iframe => iframe.contentWindow.location.reload());await ready();
            for(const width of [1280,1024,736,390,320]){
                await page.setViewportSize({width,height:1100});
                for(const category of ['common','models','updates','keys']){
                    await nav(category);
                    assert.equal(await frame.locator('html').evaluate(el => el.scrollWidth <= innerWidth + 1),true,`${theme} ${width} ${category}`);
                }
            }
            await page.setViewportSize({width:1180,height:1050});await nav('models');
            await page.locator('#settings').evaluate(iframe => { iframe.style.height = iframe.contentDocument.documentElement.scrollHeight + 'px'; });
            await frame.locator('.app-settings-page').screenshot({path:path.join(output,`${theme}-models.png`)});
        }
        await nav('common');await frame.locator('.app-settings-page').screenshot({path:path.join(output,'common.png')});
        await nav('updates');await frame.locator('.app-settings-page').screenshot({path:path.join(output,'updates.png')});
        assert.deepEqual(errors,[]);
        await fs.writeFile(path.join(output,'result.json'),JSON.stringify({passed:true,realBackend:true,desktopBridge:'test boundary',directoryPicker:'test boundary',pageErrors:errors,themes:3,widths:5,categories:4},null,2));
        console.log('PASS: real backend persistence, search, shortcuts, restore, desktop bridge; 60 theme/width/category layouts; page errors=0');
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });

async function assertEventually(check){
    for(let attempt=0;attempt<50;attempt++){
        if(await check()) return;
        await new Promise(resolve => setTimeout(resolve,100));
    }
    assert.fail('condition did not become true');
}
