// 共享视频的被动浏览不能请求原视频（IDM 等插件会接管这类请求）。
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = process.env.SHIYIN_VIDEO_SOURCE_ROOT || path.resolve(__dirname, '../..');
const canvas = fs.readFileSync(path.join(root, 'static/js/canvas.js'), 'utf8');
const sharing = fs.readFileSync(path.join(root, 'static/js/canvas-list-sharing.js'), 'utf8');
function extract(source, name, indent='') {
    const start = [...source.matchAll(new RegExp(`^${indent}(?:async )?function ${name}\\(`, 'gm'))].at(-1)?.index;
    assert.ok(start !== undefined, name);
    const firstLine=source.slice(start, source.indexOf('\n', start)).trim();
    if(firstLine.endsWith('}')) return firstLine;
    const end = source.indexOf(`\n${indent}}`, start);
    return source.slice(start, end + indent.length + 2).trim();
}
function runtime(overrides={}) {
    const location = {origin:'http://fixture.test', href:'http://fixture.test/static/canvas.html'};
    const context = vm.createContext({URL, encodeURIComponent, AbortSignal, setTimeout, clearTimeout,
        location, window:{location}, canvasMediaCacheRevision:()=>'', langIsEn:()=>false,
        escapeAttr:value=>String(value).replaceAll('&','&amp;').replaceAll('"','&quot;'), ...overrides});
    for(const name of ['canvasOriginalMediaUrl', 'canvasFileNameFromUrl', 'canvasProxiedMediaUrl',
        'canvasDisplayMediaUrl', 'canvasMediaPreviewUrl', 'canvasEagerMediaAttrs',
        'canvasVideoPreviewHtml', 'canvasVideoFallbackHtml', 'canvasVideoPlayerHtml',
        'replaceCanvasVideoPreviewWithFallback', 'canvasActivateVideoPreview', 'bindCanvasPreviewImageFallbacks',
        'probeVideoReferenceDuration']) vm.runInContext(extract(canvas, name), context);
    return context;
}

test('共享和拉取后 MP4/MOV 均使用图片封面地址', () => {
    const ctx=runtime();
    for(const url of ['/shared-media/abc.mp4', '/assets/input/shared/a53179803f_ai_ref.mp4',
        '/assets/input/shared/clip.mov', 'https://cdn.example/clip.mp4']) {
        const preview=ctx.canvasMediaPreviewUrl(url);
        assert.equal(new URL(preview, ctx.location.origin).pathname, '/api/media-preview', url);
        assert.equal(new URL(preview, ctx.location.origin).searchParams.get('url'), url);
        assert.ok(ctx.canvasVideoPreviewHtml(url).startsWith('<img '));
    }
});

test('共享卡片和资源列表不创建预加载视频元素', () => {
    const ctx=vm.createContext({enc:encodeURIComponent, esc:String});
    vm.runInContext(extract(sharing, 'isVideo', '    '), ctx);
    vm.runInContext(extract(sharing, 'mediaThumb', '    '), ctx);
    for(const ext of ['mp4','mov']) {
        const html=ctx.mediaThumb('/shared-media/clip.'+ext);
        assert.ok(html.startsWith('<img '));
        assert.ok(html.includes('/api/media-preview?'));
        assert.ok(html.includes('wsh-play'));
        assert.ok(!html.includes('<video'));
    }
});

test('封面失败使用静态占位，本地时长探测失败不创建隐藏播放器', async () => {
    let probes=0;
    const ctx=runtime({fetch:async()=>{probes++;return {ok:false};},
        document:{createElement(){throw new Error('不能在后台创建原视频播放器');}}});
    const html=ctx.canvasVideoFallbackHtml('/assets/input/shared/clip.mov');
    assert.ok(html.startsWith('<img src="data:image/svg+xml,'));
    assert.ok(html.includes('data-preview-kind="video"'));
    assert.ok(html.includes('data-original-src="/assets/input/shared/clip.mov"'));
    for(const url of ['/assets/input/shared/clip.mov','/output/clip.mp4'])
        assert.equal(await ctx.probeVideoReferenceDuration(url),0);
    assert.equal(probes,2);
    const success=runtime({fetch:async()=>({ok:true,json:async()=>({duration:8.5})})});
    assert.equal(await success.probeVideoReferenceDuration('/assets/input/shared/clip.mp4'),8.5);
});

test('浏览器封面失败与重绘不读取原视频，点击播放和下载仍有效', async () => {
    const {chromium}=require('playwright');
    const browser=await chromium.launch({headless:true});
    try {
        const page=await browser.newPage({serviceWorkers:'block'});
        const mediaRequests=[];
        page.on('request', request=>{
            const url=new URL(request.url());
            if(/\.(mp4|mov)$/.test(url.pathname)) mediaRequests.push(url.pathname);
        });
        await page.route('http://fixture.test/**', async route=>{
            const url=new URL(route.request().url());
            if(url.pathname==='/') return route.fulfill({contentType:'text/html',body:'<main id="nodes"></main><button id="play">播放</button><button id="download">下载</button>'});
            if(url.pathname==='/api/media-preview') return route.fulfill({status:415,body:'preview unavailable'});
            if(url.pathname==='/api/download-output') return route.fulfill({headers:{'content-disposition':'attachment; filename="clip.mov"'},body:'download'});
            return route.fulfill({status:404,body:''});
        });
        await page.goto('http://fixture.test/');
        const functions=['canvasOriginalMediaUrl','canvasFileNameFromUrl','canvasProxiedMediaUrl','canvasDisplayMediaUrl',
            'canvasMediaPreviewUrl','canvasEagerMediaAttrs','canvasVideoPreviewHtml','canvasVideoFallbackHtml',
            'canvasVideoPlayerHtml','replaceCanvasVideoPreviewWithFallback','canvasActivateVideoPreview','bindCanvasPreviewImageFallbacks','downloadUrl'];
        await page.addScriptTag({content:`
            const escapeAttr=value=>String(value).replaceAll('&','&amp;').replaceAll('"','&quot;');
            const langIsEn=()=>false, canvasMediaCacheRevision=()=>'', canvasVideoPlaybackReady=()=>true;
            const classicPreviewNodeForImage=()=>null, syncClassicMediaNodeOrientation=()=>{};
            const canvasResourceFileName=()=> 'clip.mov';
            const nodesEl=document.getElementById('nodes');
            ${functions.map(name=>extract(canvas,name)).join('\n')}
            function draw(){
                nodesEl.innerHTML=['/assets/input/shared/clip.mp4','/assets/input/shared/clip.mov','/shared-media/clip.mp4']
                    .map(url=>canvasVideoPreviewHtml(url)).join('');
                bindCanvasPreviewImageFallbacks(nodesEl);
            }
            document.getElementById('play').onclick=()=>canvasActivateVideoPreview(nodesEl);
            document.getElementById('download').onclick=()=>downloadUrl('/assets/input/shared/clip.mov','clip.mov');
            draw();
        `});
        for(let i=0;i<3;i++) {
            await page.waitForFunction(()=>document.querySelectorAll('#nodes img[src^="data:image/svg+xml,"]').length===3);
            assert.deepEqual(mediaRequests,[], '封面失败不能回退到原视频请求');
            if(i<2) await page.evaluate(()=>draw());
        }
        const playing=page.waitForRequest(request=>request.url().endsWith('/assets/input/shared/clip.mp4'));
        await page.click('#play');
        await page.waitForFunction(()=>document.querySelector('#nodes video')?.getAttribute('src')==='/assets/input/shared/clip.mp4');
        await assert.doesNotReject(()=>playing,
            '点击播放后允许加载原视频');
        assert.ok(mediaRequests.includes('/assets/input/shared/clip.mp4'));
        const downloading=page.waitForEvent('download');
        await page.click('#download');
        assert.equal((await downloading).suggestedFilename(),'clip.mov');
        await page.close();
    } finally {await browser.close();}
});
