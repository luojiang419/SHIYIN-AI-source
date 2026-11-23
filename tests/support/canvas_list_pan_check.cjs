// 外层工程总览手势回归：真实鼠标事件，静态页面与 API 全部使用本地隔离 fixture。
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const webRoot = process.env.CANVAS_LIST_WEB_ROOT || path.join(root, 'static');

(async () => {
    const browser = await chromium.launch({channel:'msedge', headless:true});
    try {
        const page = await browser.newPage({viewport:{width:1440,height:960}});
        const output = path.join(root,'.codex-tmp/canvas-list-pan');
        fs.mkdirSync(output,{recursive:true});
        await page.addInitScript(() => localStorage.setItem('studio_theme','dark'));
        const errors = [], writes = [], deletes = [];
        const fixture = {id:'pan-fixture',title:'手势验证工程',project:'default',node_count:4,board_x:0,board_y:0};
        const records = [fixture];
        const trash = [];
        let failSecondDelete = true;
        page.on('pageerror', e => errors.push(e.message));
        await page.route('http://canvas-list.test/**', async route => {
            const pathname = new URL(route.request().url()).pathname;
            if(pathname === '/api/account/me') return route.fulfill({json:{account:{id:'board-test'}}});
            if(pathname === '/api/projects') return route.fulfill({json:{projects:[{id:'default',name:'默认项目'},{id:'other',name:'其他项目'}]}});
            if(pathname === '/api/canvases') return route.fulfill({json:{canvases:records}});
            if(pathname === '/api/canvases/trash') return route.fulfill({json:{canvases:trash}});
            if(pathname.endsWith('/meta')) {
                const id = pathname.split('/')[3];
                const patch = route.request().postDataJSON();
                writes.push({id, ...patch});
                const record = records.find(canvas => canvas.id === id);
                Object.assign(record, patch);
                return route.fulfill({json:{canvas:record}});
            }
            if(route.request().method() === 'DELETE') {
                const id = pathname.split('/')[3];
                if(id === 'second' && failSecondDelete){
                    failSecondDelete = false;
                    return route.fulfill({status:503,json:{detail:'fixture failure'}});
                }
                deletes.push(id);
                const [record] = records.splice(records.findIndex(canvas => canvas.id === id), 1);
                trash.push(record);
                return route.fulfill({json:{ok:true}});
            }
            if(pathname.endsWith('/restore')){
                const id = pathname.split('/')[3];
                const [record] = trash.splice(trash.findIndex(canvas => canvas.id === id), 1);
                records.push(record);
                return route.fulfill({json:{ok:true}});
            }
            if(pathname.startsWith('/api/')) return route.fulfill({json:{}});
            if(pathname === '/static/js/canvas-session-host.js') return route.fulfill({contentType:'text/javascript',body:
                'window.__opened=[];window.CanvasSessionHost={prewarm(){},open(url){window.__opened.push(url);return true;}};'});
            if(pathname === '/static/js/runtime-sync.js') return route.fulfill({contentType:'text/javascript',body:''});
            const file = path.resolve(webRoot, '.' + pathname.slice('/static'.length));
            if(!file.startsWith(webRoot + path.sep) || !fs.existsSync(file)) return route.fulfill({status:404,body:''});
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
        assert.match((await page.evaluate(()=>window.__opened))[0],/^\/static\/canvas\.html\?id=pan-fixture&project=default&/);
        await card.locator('.ws-card-menu').click();
        assert.equal(await page.locator('.ws-card-pop').count(),1);
        assert.equal(await page.evaluate(()=>window.__opened.length),1);

        const zoomBefore = await view();
        await page.mouse.move(blank.x,blank.y);
        await page.mouse.wheel(0,-100);
        await page.waitForFunction(scale=>viewport.scale>scale,zoomBefore.scale);
        await page.locator('#boardResetView').click();
        await page.keyboard.press('Escape');

        // 使用服务器记录验证刷新后的坐标，新增的旧版无坐标工程自动避开已摆放的卡片。
        const longTitle = '优云H3真实生成双主角广场参考与换装动作验证 20261118 Take01_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
        records.push(
            {id:'second',title:longTitle,project:'default',board_x:360,board_y:80},
            {id:'untouched',title:'不在选区',project:'default',board_x:850,board_y:380},
            {id:'legacy',title:'旧工程',project:'default',board_x:null,board_y:null},
            {id:'another',title:'另一项目',project:'other',board_x:100,board_y:200}
        );
        await page.locator('#boardRefresh').click();
        const second = page.locator('[data-canvas-id="second"]');
        await second.waitFor();
        await page.waitForFunction(() => !pendingMeta.size);
        const legacy = records.find(c => c.id === 'legacy');
        assert.ok(legacy.board_x >= 0 && legacy.board_y >= 0);
        const origin = await card.boundingBox();
        const end = await second.boundingBox();
        const viewportBeforeSelection = await view();
        const checkTitle = () => second.evaluate((el, expected) => {
            const title = el.querySelector('.ws-card-title');
            const range = document.createRange();
            range.selectNodeContents(title);
            const lines = [...range.getClientRects()];
            const titleBox = title.getBoundingClientRect();
            const metaTop = el.querySelector('.ws-card-meta').getBoundingClientRect().top;
            return title.textContent === expected && lines.length >= 3
                && lines.every(line => line.left >= titleBox.left-1 && line.right <= titleBox.right+1
                    && line.bottom <= titleBox.bottom+1 && line.bottom <= metaTop);
        },longTitle);
        assert.equal(await checkTitle(),true,'长名称的每一行都应完整放在信息栏上方');
        const selected = () => page.locator('.ws-card.selected').evaluateAll(els => els.map(el => el.dataset.canvasId).sort());
        const lowerBand = end.y + 150 * viewportBeforeSelection.scale + 2;
        assert.ok(lowerBand < end.y+end.height);
        await page.mouse.move(end.x-8,lowerBand);
        await page.mouse.down();
        await page.mouse.move(end.x+end.width/2,end.y+end.height-2,{steps:5});
        await page.mouse.up();
        assert.deepEqual(await selected(),['second'],'只框住加高部分时也应选中卡片');
        await page.mouse.move(origin.x-12,origin.y-12);
        await page.mouse.down();
        await page.mouse.move(end.x+end.width+12,Math.max(origin.y+origin.height,end.y+end.height)+10,{steps:8});
        assert.equal(await page.locator('#boardMarquee').isVisible(),true);
        await page.mouse.up();
        assert.deepEqual(await view(),viewportBeforeSelection);
        assert.deepEqual(await selected(),['pan-fixture','second']);
        const untouched = page.locator('[data-canvas-id="untouched"]');
        await untouched.click({modifiers:['Shift']});
        assert.deepEqual(await selected(),['pan-fixture','second','untouched']);
        await untouched.click({modifiers:['Shift']});
        assert.deepEqual(await selected(),['pan-fixture','second']);
        assert.equal(await page.evaluate(()=>window.__opened.length),1);

        const actions = action => page.locator(`[data-selection-action="${action}"]`);
        await actions('group').click();
        const group = page.locator('.ws-group-handle');
        await group.waitFor();
        const checkGroupContainsTitle = async () => {
            const frame = await group.locator('..').boundingBox();
            const tallCard = await second.boundingBox();
            assert.ok(frame.y + frame.height > tallCard.y + tallCard.height,'分组边框应包住加高的卡片');
        };
        await checkGroupContainsTitle();
        await actions('arrange').click();
        await page.waitForFunction(() => !pendingMeta.size);
        await page.mouse.move(blank.x,blank.y);
        await page.screenshot({path:path.join(output,'selection.png')});
        assert.equal(records.find(c => c.id === 'untouched').board_x,850);
        assert.equal(records.find(c => c.id === 'untouched').board_y,380);
        const cardPositions = () => records.slice(0,2).map(c => ({x:c.board_x,y:c.board_y}));
        const beforeGroupDrag = cardPositions();
        const groupPoint = await center(group);
        const scale = (await view()).scale;
        await page.mouse.move(groupPoint.x,groupPoint.y);
        await page.mouse.down();
        await page.mouse.move(groupPoint.x+48,groupPoint.y+32,{steps:4});
        await page.mouse.up();
        await page.waitForFunction(() => !pendingMeta.size);
        const afterGroupDrag = cardPositions();
        for(let i=0;i<2;i++){
            assert.ok(Math.abs(afterGroupDrag[i].x-beforeGroupDrag[i].x-48/scale)<=1);
            assert.ok(Math.abs(afterGroupDrag[i].y-beforeGroupDrag[i].y-32/scale)<=1);
        }
        assert.equal(await page.evaluate(()=>window.__opened.length),1);
        await page.reload();
        await group.waitFor();
        assert.deepEqual(await position(),afterGroupDrag[0]);
        await page.locator('.ws-project-row[data-project-id="other"]').click();
        assert.equal(await group.count(),0);
        assert.deepEqual(await selected(),[]);
        await page.locator('.ws-project-row[data-project-id="default"]').click();
        await group.click();
        assert.deepEqual(await selected(),['pan-fixture','second']);
        await actions('ungroup').click();
        assert.equal(await group.count(),0);
        await actions('group').click();
        await page.keyboard.press('Delete');
        const dialog = page.locator('#boardDeleteDialog');
        await dialog.waitFor();
        await dialog.locator('[value="cancel"]').click();
        assert.deepEqual(deletes,[]);
        await actions('delete').click();
        await dialog.locator('[value="delete"]').click();
        await card.waitFor({state:'detached'});
        assert.deepEqual(deletes,['pan-fixture']);
        assert.deepEqual(await selected(),['second']);
        await actions('delete').click();
        await dialog.locator('[value="delete"]').click();
        await second.waitFor({state:'detached'});
        assert.deepEqual(deletes.sort(),['pan-fixture','second']);
        assert.equal(await group.count(),0);
        assert.equal(await untouched.count(),1);
        await page.locator('#trashEntry').click();
        for(const id of ['pan-fixture','second']){
            await page.locator(`.ws-trash-card[data-canvas-id="${id}"] .restore`).click();
            await page.locator(`.ws-trash-card[data-canvas-id="${id}"]`).waitFor({state:'detached'});
        }
        await page.locator('#trashClose').click();
        await group.click();
        assert.deepEqual(await selected(),['pan-fixture','second']);
        await page.setViewportSize({width:390,height:844});
        await page.locator('#boardResetView').click();
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        assert.equal(await page.locator('#boardProjectName').isVisible(),true);
        assert.equal(await checkTitle(),true,'窄屏长名称也应完整显示');
        await checkGroupContainsTitle();
        await page.locator('#arrangeCanvasesBtn').click();
        await page.waitForFunction(() => !pendingMeta.size);
        assert.equal(await page.locator('#boardWorld .ws-card').evaluateAll(cards => {
            const boxes = cards.map(card => card.getBoundingClientRect());
            return boxes.every((a, i) => boxes.slice(i+1).every(b =>
                a.right <= b.left+1 || b.right <= a.left+1 || a.bottom <= b.top+1 || b.bottom <= a.top+1));
        }),true,'整理后长卡片与其他卡片不能重叠');
        await page.screenshot({path:path.join(output,'mobile.png')});
        assert.deepEqual(errors,[]);
        console.log('PASS: 平移缩放、单击进入、单卡和整组拖放、框选与 Shift 多选、选区整理、分组/解组与刷新、项目隔离、批量回收、窄屏布局');
    } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
