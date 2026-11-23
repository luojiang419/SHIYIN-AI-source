// 外层工程总览手势回归：真实鼠标事件，静态页面与 API 全部使用本地隔离 fixture。
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');

(async () => {
    const browser = await chromium.launch({channel:'msedge', headless:true});
    try {
        const page = await browser.newPage({viewport:{width:1440,height:960}});
        await page.addInitScript(() => localStorage.setItem('studio_theme','dark'));
        const errors = [], writes = [];
        const fixture = {id:'pan-fixture',title:'手势验证工程',project:'default',node_count:4,board_x:0,board_y:0};
        page.on('pageerror', e => errors.push(e.message));
        await page.route('http://canvas-list.test/**', async route => {
            const pathname = new URL(route.request().url()).pathname;
            if(pathname === '/api/projects') return route.fulfill({json:{projects:[{id:'default',name:'默认项目'}]}});
            if(pathname === '/api/canvases') return route.fulfill({json:{canvases:[fixture]}});
            if(pathname.endsWith('/meta')) {
                writes.push(route.request().postDataJSON());
                return route.fulfill({json:{}});
            }
            if(pathname.startsWith('/api/')) return route.fulfill({json:{}});
            if(pathname === '/static/js/canvas-session-host.js') return route.fulfill({contentType:'text/javascript',body:
                'window.__opened=[];window.CanvasSessionHost={prewarm(){},open(url){window.__opened.push(url);return true;}};'});
            if(pathname === '/static/js/runtime-sync.js') return route.fulfill({contentType:'text/javascript',body:''});
            const file = path.resolve(root, '.' + pathname);
            if(!file.startsWith(root + path.sep) || !fs.existsSync(file)) return route.fulfill({status:404,body:''});
            const type = {'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.svg':'image/svg+xml'}[path.extname(file)] || 'application/octet-stream';
            return route.fulfill({contentType:type,body:fs.readFileSync(file)});
        });
        await page.goto('http://canvas-list.test/static/canvas-list.html');
        const card = page.locator('.ws-card[data-canvas-id="pan-fixture"]');
        await card.waitFor();
        await page.waitForFunction(() => window.canvasListEntryOverlay === null);
        const view = () => page.evaluate(() => ({...viewport}));
        const position = () => card.evaluate(el => ({x:parseFloat(el.style.left),y:parseFloat(el.style.top)}));
        const center = async locator => {
            const box = await locator.boundingBox();
            return {x:box.x+box.width/2,y:box.y+box.height/2};
        };
        const boardBox = await page.locator('#board').boundingBox();
        const blank = {x:boardBox.x+100,y:boardBox.y+100};
        const drag = async (start,button,ctrl=false) => {
            if(ctrl) await page.keyboard.down('Control');
            await page.mouse.move(start.x,start.y);
            await page.mouse.down({button});
            assert.equal(await page.locator('#board').evaluate(el=>el.classList.contains('panning')),true);
            await page.mouse.move(start.x+85,start.y+45,{steps:5});
            assert.equal(await card.evaluate(el=>getComputedStyle(el).cursor),'grabbing');
            await page.mouse.up({button});
            if(ctrl) await page.keyboard.up('Control');
            assert.equal(await page.locator('#board').evaluate(el=>el.classList.contains('panning')),false);
        };
        const checkPan = async (start,button,ctrl) => {
            const before = await view(), cardBefore = await position();
            await drag(start,button,ctrl);
            const after = await view();
            assert.equal(after.x-before.x,85);
            assert.equal(after.y-before.y,45);
            assert.equal(after.scale,before.scale);
            assert.deepEqual(await position(),cardBefore,'平移不能移动卡片坐标');
            assert.equal(writes.length,0,'平移不能保存卡片位置');
            assert.equal(await page.evaluate(()=>window.__opened.length),0,'平移不能打开工程');
        };
        await checkPan(blank,'middle',false);
        await checkPan(blank,'left',true);
        await checkPan(await center(card),'middle',false);
        await checkPan(await center(card),'left',true);
        await checkPan(blank,'left',false); // 兼容原有空白区域左键平移。

        // Ctrl 按下但没有移动，也不能打开工程；双击不能创建新画布。
        await card.click({modifiers:['Control']});
        await page.mouse.move(blank.x,blank.y);
        await page.keyboard.down('Control');
        await page.mouse.dblclick(blank.x,blank.y);
        await page.keyboard.up('Control');
        assert.equal(await page.locator('.ws-create-card').count(),0);
        assert.equal(await page.evaluate(()=>window.__opened.length),0);

        // 中键平移应忽略其他按键的松开，直到中键松开才结束。
        await page.mouse.move(blank.x,blank.y);
        await page.mouse.down({button:'middle'});
        await page.mouse.down({button:'right'});
        await page.mouse.up({button:'right'});
        assert.equal(await page.locator('#board').evaluate(el=>el.classList.contains('panning')),true);
        await page.mouse.up({button:'middle'});

        // 模拟窗口外松键后返回、窗口失焦和页面隐藏，视图必须停止跟随。
        for(const cancel of ['lost-button','blur','hidden']) {
            await page.mouse.move(blank.x,blank.y);
            await page.mouse.down({button:'middle'});
            await page.evaluate(kind => {
                if(kind==='lost-button') document.dispatchEvent(new MouseEvent('mousemove',{buttons:0,clientX:900,clientY:700}));
                if(kind==='blur') window.dispatchEvent(new Event('blur'));
                if(kind==='hidden') {
                    Object.defineProperty(document,'hidden',{configurable:true,value:true});
                    document.dispatchEvent(new Event('visibilitychange'));
                    delete document.hidden;
                }
            },cancel);
            const stopped = await view();
            await page.mouse.move(blank.x+20,blank.y+20);
            await page.mouse.up({button:'middle'});
            assert.deepEqual(await view(),stopped,cancel);
            assert.equal(await page.locator('#board').evaluate(el=>el.classList.contains('panning')),false);
        }

        // 普通左键依然能单独移动卡片、保存位置以及打开工程。
        const cardBefore = await position(), viewBefore = await view();
        const point = await center(card);
        await page.mouse.move(point.x,point.y);
        await page.mouse.down();
        await page.mouse.move(point.x+70,point.y+35,{steps:5});
        const metaSaved = page.waitForResponse(r=>r.url().endsWith('/meta'));
        await page.mouse.up();
        await page.waitForFunction(() => !document.querySelector('.ws-card.dragging'));
        assert.ok((await position()).x>cardBefore.x);
        assert.deepEqual(await view(),viewBefore);
        await metaSaved;
        assert.equal(writes.length,1);
        await card.click();
        assert.equal(await page.evaluate(()=>window.__opened.length),1);
        await card.locator('.ws-card-menu').click();
        assert.equal(await page.locator('.ws-card-pop').count(),1);
        assert.equal(await page.evaluate(()=>window.__opened.length),1);

        const zoomBefore = await view();
        await page.mouse.move(blank.x,blank.y);
        await page.mouse.wheel(0,-100);
        await page.waitForFunction(scale=>viewport.scale>scale,zoomBefore.scale);
        await page.locator('#boardResetView').click();
        fs.mkdirSync(path.join(root,'.codex-tmp/canvas-list-pan'),{recursive:true});
        await page.screenshot({path:path.join(root,'.codex-tmp/canvas-list-pan/desktop.png')});
        await page.setViewportSize({width:390,height:844});
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        await page.screenshot({path:path.join(root,'.codex-tmp/canvas-list-pan/mobile.png')});
        assert.deepEqual(errors,[]);
        console.log('PASS: 空白/卡片中键与 Ctrl+左键平移、误点击隔离、失焦/失键恢复、卡片拖动/打开/菜单、滚轮缩放、窄屏布局');
    } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
