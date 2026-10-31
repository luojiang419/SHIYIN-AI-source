// 正式静态资源 + 隔离接口；检查新工作台的模式、空间关系和响应式可达性。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const output = path.resolve('.codex-tmp/ecommerce-redesign');
fs.mkdirSync(output,{recursive:true});
const modes = ['universal','batch_outfit','try_on','pose_transfer','creative_design'];
const caps = {providers:[],models:[],reference_slot_types:[],routes:{}};

(async()=>{
    const browser = await chromium.launch({headless:true});
    const errors = [];
    const failures = [];
    try {
        const page = await browser.newPage({viewport:{width:1440,height:960}});
        page.on('pageerror',e=>errors.push(e.message));
        await page.route('http://ec-studio.test/**',route=>{
            const pathname = new URL(route.request().url()).pathname;
            if(pathname === '/api/account/me') return route.fulfill({json:{account:{id:'studio-test',account:'StudioTest'}}});
            if(pathname.endsWith('/capabilities')) return route.fulfill({json:caps});
            if(pathname === '/api/ecommerce/tasks') return route.fulfill({json:{tasks:[]}});
            if(pathname.startsWith('/api/')) return route.fulfill({json:{}});
            const file = path.resolve('static',pathname.replace(/^\/static\//,''));
            if(file.startsWith(path.resolve('static')+path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({path:file});
            return route.fulfill({status:404});
        });
        await page.goto('http://ec-studio.test/static/ecommerce.html');
        await page.waitForFunction(()=>window.EcommerceStudio && !EcommerceStudio.state.initializing);
        await page.waitForTimeout(800);
        for(const viewport of [{width:1440,height:960},{width:1280,height:720},{width:1000,height:700},{width:860,height:900},{width:390,height:844}]) {
            await page.setViewportSize(viewport);
            for(const mode of modes) {
                await page.locator(`[data-operation="${mode}"]`).click();
                await page.waitForTimeout(400);
                const geometry = await page.evaluate(()=>{
                    const box=selector=>document.querySelector(selector)?.getBoundingClientRect().toJSON();
                    return {overflow:document.documentElement.scrollWidth>innerWidth+1,
                        sidebar:box('.ec-studio-sidebar'),head:box('.ec-studio-topbar'),workspace:box('.ec-workspace'),
                        dock:box('#universalDock'),generate:box('#generateButton'),history:box('#historyToggle'),
                        brand:box('.ec-studio-brand'),control:box('#controlPanel'),
                        active:document.querySelector('[data-operation].active').dataset.operation,
                        title:document.querySelector('#studioModeTitle').textContent,
                        scrollHeight:document.documentElement.scrollHeight};
                });
                const prefix=`${viewport.width}x${viewport.height} ${mode}`;
                const check=(condition,message)=>{if(!condition)failures.push(`${prefix}: ${message}`);};
                check(!geometry.overflow,'页面横向溢出');
                check(geometry.active===mode,'模式状态不一致');
                check(geometry.title.length>0,'模式标题为空');
                if(viewport.width>860) {
                    check(geometry.sidebar.right<=geometry.head.left,'侧栏与标题重叠');
                    check(geometry.history.top>=geometry.brand.bottom,'历史入口与品牌重叠');
                    if(mode==='universal') {
                        check(geometry.dock.top>=geometry.control.bottom-1,'素材坞覆盖工作区');
                        check(geometry.dock.left>=geometry.sidebar.right,'素材坞覆盖导航');
                        check(geometry.dock.bottom<=viewport.height,'素材坞越出窗口');
                        check(geometry.generate.top>=geometry.dock.top && geometry.generate.bottom<=geometry.dock.bottom,'生成按钮越出素材坞');
                    }
                } else {
                    check(geometry.head.top>=geometry.sidebar.bottom,'窄屏标题与导航重叠');
                    if(mode==='universal') {
                        await page.locator('#generateButton').scrollIntoViewIfNeeded();
                        check(await page.locator('#generateButton').isVisible(),'窄屏生成按钮不可达');
                    }
                }
                if(viewport.width===1440 || viewport.width===390) await page.screenshot({path:path.join(output,`${mode}-${viewport.width}.png`),fullPage:viewport.width===390});
            }
        }
        await page.setViewportSize({width:390,height:844});
        await page.locator('[data-operation="universal"]').click();
        await page.evaluate(()=>{const error=document.getElementById('formError');error.textContent='验证错误提示不会遮挡素材与按钮';error.classList.remove('hidden');});
        await page.locator('#formError').scrollIntoViewIfNeeded();
        assert.equal(await page.locator('#formError').isVisible(),true);
        const errorFits=await page.evaluate(()=>{const a=document.getElementById('formError').getBoundingClientRect(),b=document.getElementById('universalDock').getBoundingClientRect();return a.top>=b.top&&a.bottom<=b.bottom;});
        assert(errorFits,'手机错误提示应完整容纳于素材坞');
        await page.evaluate(()=>document.getElementById('formError').classList.add('hidden'));
        await page.setViewportSize({width:1440,height:960});
        for(const theme of ['dark','pure-white','light']) {
            await page.evaluate(theme=>{
                document.documentElement.classList.toggle('studio-theme-dark',theme==='dark');
                document.documentElement.classList.toggle('studio-theme-pure-white',theme==='pure-white');
                document.documentElement.classList.toggle('theme-pure-white',theme==='pure-white');
            },theme);
            await page.locator('[data-operation="universal"]').click();
            await page.waitForTimeout(450);
            const material=await page.locator('.ec-studio-topbar').evaluate(node=>({filter:getComputedStyle(node).backdropFilter,shadow:getComputedStyle(node).boxShadow}));
            assert(material.filter.includes('blur') && material.shadow!=='none');
            await page.screenshot({path:path.join(output,`${theme}.png`)});
        }
        await page.locator('#historyToggle').click();
        await page.waitForTimeout(350);
        assert.equal(await page.locator('#taskDrawer').getAttribute('aria-hidden'),'false');
        await page.locator('#closeHistory').click();
        await page.waitForTimeout(350);
        await page.emulateMedia({reducedMotion:'reduce'});
        await page.locator('[data-operation="pose_transfer"]').click();
        await page.waitForTimeout(80);
        assert.equal(await page.evaluate(()=>document.getAnimations().filter(a=>a.playState==='running').length),0);
        assert.deepEqual(errors,[],'页面异常');
        fs.writeFileSync(path.join(output,'report.json'),JSON.stringify({failures,errors,viewports:5,modes:5,themes:3},null,2));
        assert.deepEqual(failures,[],'空间关系回归');
        console.log('PASS: 25 组模式/视口、三主题、历史入口、减少动态效果；页面异常 0。');
    } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
