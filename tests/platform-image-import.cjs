// 使用隔离的 server 模式实例。首次运行时通过 PLATFORM_TEST_SETUP_TOKEN 提供该实例的安装令牌。
const assert = require('node:assert/strict');
const {chromium} = require('playwright');

const base = process.env.PLATFORM_IMAGE_IMPORT_TEST_URL || 'http://127.0.0.1:3381';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAYCAIAAAB8wupbAAAAKklEQVR4nGP8z0AaYCJRPcOoBmIAE1GqkMCoBmIAE1GqkMCoBmIA7UMJAAWMAS9rQ65sAAAAAElFTkSuQmCC', 'base64');
const origin = {Origin: new URL(base).origin};
const browserAccount = {account: 'PlatformImportUser', password: 'isolated-import-user'};
const adminAccount = {account: 'PlatformImportAdmin', password: 'isolated-import-admin'};

async function session(request, credentials, token) {
    const register = await request.post(base + '/api/account/register', {
        headers:origin, data:{...credentials, ...(token ? {setup_token:token} : {})},
    });
    if (register.status() !== 201) {
        const login = await request.post(base + '/api/account/login', {headers:origin, data:credentials});
        assert.equal(login.status(), 200, await login.text());
    }
}

(async () => {
    const browser = await chromium.launch({channel:'chrome'});
    try {
        const options = {serviceWorkers:'block', viewport:{width:1440,height:900}};
        const admin = await browser.newContext(options);
        await session(admin.request, adminAccount, process.env.PLATFORM_TEST_SETUP_TOKEN);
        const catalog = await admin.request.get(base + '/api/asset-library');
        const category = (await catalog.json()).library.libraries[0].categories[0];
        const uploaded = await admin.request.post(base + '/api/admin/platform/assets/upload', {
            headers:origin,
            multipart:{category_id:category.id, files:{name:'import-regression.png', mimeType:'image/png', buffer:png}},
        });
        assert.equal(uploaded.status(), 201, await uploaded.text());
        const [asset] = (await uploaded.json()).items;
        await admin.close();

        const context = await browser.newContext(options);
        await session(context.request, browserAccount);
        const page = await context.newPage();
        page.setDefaultTimeout(15000);
        const originalRequests = [];
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.route('**/platform-media/**', route => {
            if (new URL(route.request().url()).searchParams.has('w')) return route.continue();
            originalRequests.push(route.request().url());
            return route.abort();
        });

        await page.goto(base);
        const workbench = page.frameLocator('#frame-ecommerce');
        const slot = workbench.locator('.ec-upload-slot[data-role]:visible').first();
        await slot.waitFor();
        const role = await slot.getAttribute('data-role');
        const frame = page.frames().find(frame => frame.url().includes('/static/ecommerce.html'));
        await frame.evaluate(role => EcommerceStudio.openAssetPicker(role), role);
        const item = workbench.locator('#assetGrid button').filter({hasText:asset.name}).first();
        await item.locator('img').evaluate(img => img.decode());
        await item.click();
        await frame.waitForFunction(([role, url]) => EcommerceStudio.state.inputs[role]?.url === url, [role,asset.url]);
        assert.equal(await slot.locator('img').getAttribute('src'), asset.thumbnail_url);
        const dimensions = await frame.evaluate(role => {
            const input = EcommerceStudio.state.inputs[role];
            return [input.original_width, input.original_height];
        }, role);
        assert.deepEqual(dimensions, [16, 24]);

        let releaseSlowUpload;
        const slowUpload = new Promise(resolve => { releaseSlowUpload = resolve; });
        const uploadRoute = async route => {
            if (route.request().postDataBuffer()?.includes('slow.png')) await slowUpload;
            await route.continue();
        };
        await page.route('**/api/ai/upload', uploadRoute);
        const roles = await workbench.locator('.ec-upload-slot[data-role]:visible').evaluateAll(
            slots => [...new Set(slots.map(slot => slot.dataset.role))].slice(0,2),
        );
        assert.equal(roles.length, 2, '默认工作区需要两个素材槽');
        const upload = frame.evaluate(([roles, bytes]) => {
            const files = ['fast.png','slow.png'].map(name => new File([new Uint8Array(bytes)], name, {type:'image/png'}));
            return EcommerceStudio.uploadInputPairs(roles.map((role, index) => ({role,file:files[index]})));
        }, [roles,[...png]]);
        try {
            await frame.waitForFunction(([fast, slow]) => {
                const inputs = EcommerceStudio.state.inputs;
                return inputs[fast]?.url?.startsWith('/assets/input/') && inputs[slow]?.preview_url?.startsWith('blob:');
            }, roles, {timeout:10000});
        } finally {
            releaseSlowUpload();
            await upload;
            await page.unroute('**/api/ai/upload', uploadRoute);
        }
        assert.equal(await frame.evaluate(role => EcommerceStudio.state.inputs[role].name, roles[1]), 'slow.png');

        let releaseThumbnail;
        const thumbnailGate = new Promise(resolve => { releaseThumbnail = resolve; });
        const knownThumbnails = await frame.evaluate(() => Object.values(EcommerceStudio.state.inputs)
            .map(input => input.preview_url).filter(Boolean));
        const thumbnailRoute = async route => {
            const url = new URL(route.request().url());
            if (!knownThumbnails.includes(url.pathname + url.search)) await thumbnailGate;
            await route.continue();
        };
        await page.route('**/api/media-preview?**', thumbnailRoute);
        try {
            await slot.hover();
            const replacement = page.waitForEvent('filechooser');
            await slot.locator('[data-action=upload]').first().click();
            await (await replacement).setFiles({name:'replacement.png', mimeType:'image/png', buffer:png});
            await frame.waitForFunction(role => {
                const {inputs, uploadsInFlight} = EcommerceStudio.state;
                return uploadsInFlight === 0 && inputs[role]?.name === 'replacement.png' && inputs[role].url.startsWith('/assets/input/');
            }, role, {timeout:2000});
            await slot.locator('img[src^="blob:"]').waitFor();
            const snapshot = await frame.evaluate(() => EcommerceStudio.state.settingsSerialized);
            assert.ok(snapshot.includes('replacement.png'));
            assert.ok(!snapshot.includes('blob:'));
        } finally {
            releaseThumbnail();
        }
        await slot.locator('img[src^="/api/media-preview"]').waitFor();
        await page.unroute('**/api/media-preview?**', thumbnailRoute);

        await workbench.locator('[data-operation=batch_outfit]').click();
        await workbench.locator('#addBatchOutfit').click();
        await workbench.locator('#batchOutfitStyleName').fill('本地导入回归');
        await workbench.locator('#batchOutfitStyleName').press('Enter');
        const batchTarget = workbench.locator('[data-batch-upload=target_image]').first();
        let rejectBatchThumbnail;
        const batchThumbnailGate = new Promise(resolve => { rejectBatchThumbnail = resolve; });
        const batchThumbnailRoute = async route => {
            await batchThumbnailGate;
            await route.fulfill({status:503, json:{detail:'模拟缩略图不可用'}});
        };
        await page.route('**/api/media-preview?**', batchThumbnailRoute);
        try {
            const batchChooser = page.waitForEvent('filechooser');
            await batchTarget.click();
            await (await batchChooser).setFiles({name:'batch.png', mimeType:'image/png', buffer:png});
            await frame.waitForFunction(() => {
                const group = EcommerceBatchOutfit.snapshot().groups[0];
                return group?.status === 'draft' && group.inputs.target_image?.[0]?.url?.startsWith('/assets/input/');
            }, null, {timeout:2000});
            await batchTarget.locator('img[src^="blob:"]').waitFor();
            const failedThumbnail = page.waitForResponse(response => response.url().includes('/api/media-preview?') && response.status() === 503);
            rejectBatchThumbnail();
            await failedThumbnail;
        } finally {
            rejectBatchThumbnail();
        }
        await page.unroute('**/api/media-preview?**', batchThumbnailRoute);
        await batchTarget.locator('img[src^="blob:"]').waitFor();

        await workbench.locator('[data-operation=creative_design]').press('Enter');
        await frame.waitForFunction(() => window.EcommerceCreative?.state.loaded);
        let releaseCreativeUpload;
        const creativeUpload = new Promise(resolve => { releaseCreativeUpload = resolve; });
        const creativeRoute = async route => {
            await creativeUpload;
            await route.continue();
        };
        await page.route('**/api/ai/upload', creativeRoute);
        const product = workbench.locator('[data-dock-preset=product]');
        const choose = page.waitForEvent('filechooser');
        await product.locator('[data-cd-action=dock-upload]').click();
        try {
            await (await choose).setFiles({name:'creative.png', mimeType:'image/png', buffer:png});
            await product.locator('img[src^="blob:"]').waitFor();
            assert.deepEqual(await frame.evaluate(() => EcommerceCreative.state.project.materials), []);
        } finally {
            releaseCreativeUpload();
        }
        await product.locator('img[src^="/api/media-preview"]').waitFor();
        assert.match(await product.locator('[data-cd-preview]').getAttribute('data-cd-preview'), /^\/assets\/input\//);
        await page.unroute('**/api/ai/upload', creativeRoute);

        const response = await context.request.post(base + '/api/canvases', {
            headers:origin, data:{title:'平台素材导入回归',kind:'classic'},
        });
        assert.ok(response.ok(), await response.text());
        const {canvas} = await response.json();
        await page.goto(base + '/static/canvas.html?id=' + canvas.id);
        await page.waitForFunction(() => typeof createImageCardFromUrl === 'function' && eval('canvas?.id') && !canvasEntryPreparing);
        await page.evaluate(asset => {
            nodes.push({id:'platform-ecommerce-node',type:'ecom-product',x:40,y:40});
            render();
            const transfer = new DataTransfer();
            transfer.setData('application/x-canvas-asset', JSON.stringify(asset));
            const board = document.getElementById('board');
            const rect = board.getBoundingClientRect();
            board.dispatchEvent(new DragEvent('drop', {
                bubbles:true, cancelable:true, dataTransfer:transfer,
                clientX:rect.left + rect.width/2, clientY:rect.top + rect.height/2,
            }));
            document.querySelector('[data-id="platform-ecommerce-node"] .ecom-node-panel').dispatchEvent(
                new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}),
            );
        }, asset);
        const preview = page.locator('.node.image-node .image-preview-wrap img');
        await page.waitForFunction(() => document.querySelector('.node.image-node .image-preview-wrap img')?.naturalWidth > 0);
        assert.equal(await preview.getAttribute('src'), asset.thumbnail_url);
        assert.equal(await preview.getAttribute('data-original-src'), asset.url);
        assert.ok(await page.evaluate(url => serializableCanvasNodes().some(node => node.url === url), asset.url));
        const ecommercePreview = page.locator('[data-id="platform-ecommerce-node"] .ecom-node-thumb img');
        await ecommercePreview.evaluate(img => { img.loading = 'eager'; });
        await page.waitForFunction(() => document.querySelector('[data-id="platform-ecommerce-node"] .ecom-node-thumb img')?.naturalWidth > 0);
        assert.equal(await ecommercePreview.getAttribute('src'), asset.thumbnail_url);
        assert.ok(await page.evaluate(url => serializableCanvasNodes().some(node => node.ecomItems?.[0]?.url === url), asset.url));
        assert.deepEqual(originalRequests, [], '素材槽和画布缩略图不得请求公共原图');

        await page.goto(base + '/static/atlas/index.html');
        await page.locator('#designTabs .design-tab-add').waitFor();
        let releaseAtlas;
        let receivedAtlas = 0;
        const atlasGate = new Promise(resolve => { releaseAtlas = resolve; });
        const atlasRoute = async route => {
            if (route.request().method() === 'POST') {
                receivedAtlas++;
                if (receivedAtlas > 1) await atlasGate;
            }
            await route.continue();
        };
        await page.route('**/api/atlas/documents', atlasRoute);
        try {
            const atlasChooser = page.waitForEvent('filechooser');
            await page.locator('#designTabs .design-tab-add').click();
            await (await atlasChooser).setFiles(['first.png','second.png'].map(name => ({
                name, mimeType:'image/png', buffer:png,
            })));
            await page.waitForFunction(() => {
                const img = document.querySelector('#artboard > img');
                return img?.naturalWidth === 16 && !document.querySelector('.design-import-preview');
            });
            assert.equal(await page.locator('#designTabs [role="tab"]').count(), 1);
            assert.equal(await page.locator('#templateInput').isDisabled(), true, '后一张尚未保存');
        } finally {
            releaseAtlas();
        }
        await page.waitForFunction(() => !document.getElementById('templateInput').disabled);
        assert.equal(await page.locator('#designTabs [role="tab"]').count(), 2);
        await page.unroute('**/api/atlas/documents', atlasRoute);
        const committedOriginal = await page.locator('#artboard > img').getAttribute('src');

        let rejectAtlas;
        const failedAtlas = new Promise(resolve => { rejectAtlas = resolve; });
        await page.route('**/api/atlas/documents', async route => {
            await failedAtlas;
            await route.fulfill({status:400,json:{detail:'模拟导入失败'}});
        });
        try {
            const atlasChooser = page.waitForEvent('filechooser');
            await page.locator('#designTabs .design-tab-add').click();
            await (await atlasChooser).setFiles({name:'failed.png',mimeType:'image/png',buffer:png});
            await page.waitForFunction(() => document.querySelector('.design-import-preview img')?.naturalWidth === 16);
        } finally {
            rejectAtlas();
        }
        await page.waitForFunction(() => !document.getElementById('templateInput').disabled);
        assert.equal(await page.locator('.design-import-preview').count(), 0);
        assert.equal(await page.locator('#artboard > img').getAttribute('src'), committedOriginal);
        assert.equal(await page.locator('#designTabs [role="tab"]').count(), 2);
        assert.deepEqual(errors, []);
        console.log('平台图片导入通过：缩略图复用、原图引用保存、批量逐张完成、设计图失败回退');
    } finally {
        await browser.close();
    }
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
