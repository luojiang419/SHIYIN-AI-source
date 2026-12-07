const assert = require('node:assert/strict');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

(async () => {
    const base = process.argv[2] || 'http://127.0.0.1:13221';
    const browser = await chromium.launch({headless:true, channel:'chrome'});
    try {
        const page = await browser.newPage({viewport:{width:1280,height:900}});
        page.setDefaultTimeout(8000);
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const url = '/fixture.png';
        const local = {id:'local', name:'风衣 本地', url:`${url}?local`, kind:'image'};
        await page.route('**/api/asset-library', route => route.fulfill({json:{library:{libraries:[
            {id:'wardrobe', name:'个人素材', categories:[{id:'coats',name:'外套',items:[
                {id:'coat',name:'深蓝 风衣 Alpha',url,kind:'image'},
                {id:'alias',name:'蓝色外套',url,kind:'image'}
            ]}]}
        ]}}}));
        await page.route('**/api/local-assets', route => route.fulfill({json:{items:[local],tree:{id:'__root__',children:[{id:'folder',name:'文件夹',items:[local]}]}}}));
        await page.route('**/api/shared/works?limit=200', route => route.fulfill({json:{items:[{id:'work',name:'风衣 作品',url:`${url}?work`,kind:'image'}]}}));
        await page.route('**/api/yizhi-library/sources', route => route.fulfill({json:{sources:[{id:'studio',name:'工作室'}]}}));
        await page.route('**/api/yizhi-library/catalog/studio', route => route.fulfill({json:{collections:[{
            id:'costume',name:'服装图库',categories:['外套'],items:[{id:'shared',name:'风衣 YIZHI',category:'外套',imageUrl:`${url}?shared`,thumbnailUrl:url}]
        }]}}));
        await page.goto(`${base}/static/canvas.html?id=asset-search-check`);
        await page.waitForFunction(() => typeof canvas !== 'undefined' && !!canvas && !!nodes.length, null, {timeout:15000}).catch(async error => {
            console.error(await page.locator('body').innerText().then(text => text.slice(0,500)),errors);
            throw error;
        });
        assert.equal(await page.evaluate(() => !!window.CanvasEngine?.active),true);

        const input = page.getByRole('searchbox',{name:'按名称搜索素材'});
        const popup = page.locator('.canvas-asset-search');
        const scrim = page.locator('.canvas-asset-search-scrim');
        const results = popup.locator('.canvas-asset-search-result');
        const x = 1100, y = 260;
        await page.waitForFunction(([x,y]) => document.elementFromPoint(x,y)?.closest('#board'),[x,y]);
        assert.equal(await page.evaluate(([x,y]) => {
            const target = document.elementFromPoint(x,y);
            return target.closest('.node,.link-hit,.link-delete')?.outerHTML.slice(0,160) || '';
        },[x,y]),'','test must double-click a blank point');
        await page.mouse.click(x,y);
        assert.equal(await input.count(),0,'single click must not open search');
        const point = await page.evaluate(([x,y]) => screenToWorld(x,y),[x,y]);
        await page.mouse.dblclick(x,y);
        await input.waitFor();
        assert.equal(await input.evaluate(element => element === document.activeElement),true);
        assert.match(await popup.evaluate(element => getComputedStyle(element).transitionTimingFunction),/cubic-bezier/);
        assert.equal(await popup.evaluate(element => element.offsetWidth),480);
        assert.equal(await input.evaluate(element => element.closest('label').offsetHeight),58);
        assert.equal(await popup.evaluate(element => getComputedStyle(element,'::before').animationName),'canvas-asset-search-glow');
        assert.match(await scrim.evaluate(element => getComputedStyle(element).backdropFilter),/blur\(7px\)/);
        await page.waitForFunction(() => getComputedStyle(document.querySelector('.canvas-asset-search-scrim')).opacity === '1');
        await input.fill('风衣');
        await page.waitForFunction(() => document.querySelectorAll('.canvas-asset-search-result').length === 4);
        const layout = () => popup.evaluate(element => {
            const field = element.querySelector('label').getBoundingClientRect();
            const buttons = element.querySelector('.canvas-asset-search-scopes').getBoundingClientRect();
            const results = element.querySelector('.canvas-asset-search-results').getBoundingClientRect();
            return {field:field.y,buttons:buttons.y,results:results.y};
        });
        const down = await layout();
        assert(down.field < down.buttons && down.buttons < down.results);
        const view = popup.getByRole('group',{name:'结果视图'});
        const grid = view.getByRole('button',{name:'缩略图'});
        const list = view.getByRole('button',{name:'列表'});
        assert.equal(await list.getAttribute('aria-pressed'),'true');
        const galleryBox = await popup.getByRole('button',{name:'图库',exact:true}).boundingBox();
        const viewBox = await view.boundingBox();
        assert(galleryBox.x + galleryBox.width < viewBox.x);
        await grid.click();
        assert.equal(await grid.getAttribute('aria-pressed'),'true');
        assert.equal(await popup.locator('.canvas-asset-search-results').evaluate(element => getComputedStyle(element).display),'grid');
        assert.equal(await input.inputValue(),'风衣');
        assert.equal(await results.count(),4);
        await list.click();
        assert.equal(await list.getAttribute('aria-pressed'),'true');
        assert.equal(await results.getByText('风衣 本地',{exact:true}).count(),1);
        await input.fill('蓝色外套');
        assert.equal(await results.count(),1,'a second name for the same URL remains searchable');
        await input.fill('风衣 alpha');
        assert.equal(await results.count(),1,'match name terms regardless of word order and letter case');
        await input.press('Enter');
        await input.waitFor({state:'hidden'});
        assert.deepEqual(await page.evaluate(() => {
            const node = nodes.find(item => item.name === '深蓝 风衣 Alpha');
            return {x:node.x,y:node.y};
        }),point);

        await page.mouse.dblclick(1258,644);
        await input.fill('风衣');
        await results.first().waitFor();
        const up = await layout();
        assert(up.results < up.buttons && up.buttons < up.field);
        await input.fill('没有结果的关键字');
        await popup.getByRole('status').getByText('没有匹配的素材').waitFor();
        assert.equal(await popup.evaluate(element => element.classList.contains('above')),true);
        const box = await popup.boundingBox();
        assert(box && box.x + box.width <= 1280 && box.y + box.height < 644);
        await input.press('Escape');
        await input.waitFor({state:'hidden'});
        await scrim.waitFor({state:'hidden'});
        await page.emulateMedia({reducedMotion:'reduce'});
        await page.mouse.dblclick(x+50,y-100);
        await input.waitFor();
        assert.equal(await popup.evaluate(element => getComputedStyle(element,'::before').animationName),'none');
        assert.equal(await scrim.evaluate((element,point) => document.elementFromPoint(...point) === element,[x+50,y-115]),true);
        await page.mouse.click(x+50,y-115);
        await input.waitFor({state:'hidden'});
        await scrim.waitFor({state:'hidden'});
        await page.evaluate(() => {
            connections.push({id:'search-check-link',from:'prompt',to:'generator'});
            markClassicConnectionStructureDirty();
            render();
        });
        await page.locator('.link-hit[data-connection-id="search-check-link"]').dispatchEvent('dblclick',{button:0,detail:2,bubbles:true});
        assert.equal(await page.evaluate(() => connections.some(link => link.id === 'search-check-link')),false);
        assert.equal(await input.count(),0,'double-clicking a link must only disconnect it');
        assert.deepEqual(errors,[]);
        console.log('canvas asset search and connection behavior passed');
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
