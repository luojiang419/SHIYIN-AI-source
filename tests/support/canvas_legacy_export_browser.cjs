// 用指定旧开发版的原样后端与界面导入新版导出的 ZIP。
const assert = require('node:assert/strict');
const {spawn, execFileSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const root = path.resolve(__dirname, '../..');
const oldRoot = process.env.CANVAS_LEGACY_SOURCE;
assert.ok(oldRoot, '需要设置 CANVAS_LEGACY_SOURCE 为 2026.08.28（20261019-1642）源码目录');
const python = process.env.PYTHON || 'python';
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-legacy-export-'));
const oldCopy = path.join(work, 'legacy');
const port = Number(process.env.CANVAS_TEST_PORT || 13152);
const base = `http://127.0.0.1:${port}`;
const legacy = `http://127.0.0.1:${port + 1}`;
const servers = [];

function start(command, args, cwd, env = {}){
    const process = spawn(command, args, {cwd, env, windowsHide:true, stdio:['ignore','pipe','pipe']});
    const server = {process, output:''};
    servers.push(server);
    process.stdout.on('data', data => server.output += data);
    process.stderr.on('data', data => server.output += data);
    process.on('error', error => server.output += error.message);
    return server;
}

async function ready(server, url){
    for(let n = 0; n < 120 && server.process.exitCode === null; n++){
        try {
            if((await fetch(url)).ok) return;
        } catch {}
        await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw new Error(`服务未就绪 ${url}\n${server.output}`);
}

async function ok(response){
    assert.ok(response.ok(), `${response.status()} ${await response.text()}`);
    return response.json();
}

(async () => {
    fs.mkdirSync(oldCopy);
    for(const name of ['static', 'main.py', 'endpoint_lock.py', 'VERSION']){
        fs.cpSync(path.join(oldRoot, name), path.join(oldCopy, name), {recursive:true});
    }
    assert.equal(fs.readFileSync(path.join(oldCopy, 'VERSION'), 'utf8').trim(), '2026.08.28');
    const oldPython = path.join(oldRoot, 'python', 'python.exe');
    const runtimeEnv = {...process.env, PYTHONUTF8:'1', CANVAS_DWPOSE_AUTO_DOWNLOAD:'0', CANVAS_DEPTH_AUTO_DOWNLOAD:'0'};
    const oldServer = start(oldPython, ['-c',
        'import sys; sys.path.insert(0, "."); import main, uvicorn; uvicorn.run(main.app, host="127.0.0.1", port=int(sys.argv[1]))',
        String(port + 1)], oldCopy, runtimeEnv);
    const installed = process.env.CANVAS_TEST_BACKEND;
    const newServer = start(installed || python, installed
        ? ['--app-root', process.env.CANVAS_TEST_APP_ROOT, '--host', '127.0.0.1', '--port', String(port)]
        : ['-m', 'uvicorn', 'main:app', '--host', '127.0.0.1', '--port', String(port)],
    root, {...runtimeEnv, CANVAS_DATA_DIR:path.join(work, 'data'), CANVAS_PORT:String(port)});
    let browser;
    try {
        await Promise.all([ready(newServer, `${base}/api/health`), ready(oldServer, `${legacy}/api/canvases`)]);
        browser = await chromium.launch({headless:true, channel:'chrome'});
        const page = await browser.newPage({viewport:{width:1440, height:960}, acceptDownloads:true});
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const registration = await page.request.post(`${base}/api/account/register`, {data:{account:'旧版测试管理员', password:'旧版测试密码123'}});
        assert.equal(registration.status(), 201, await registration.text());
        const fixtureScript = [
            'from PIL import Image',
            'import sys, wave',
            'from pathlib import Path',
            'root = Path(sys.argv[1])',
            'Image.new("RGB", (36, 24), "orange").save(root / "source.png")',
            'Image.new("RGB", (48, 32), "purple").save(root / "result.png")',
            'with wave.open(str(root / "sound.wav"), "wb") as track:',
            '    track.setparams((1, 2, 8000, 0, "NONE", "not compressed"))',
            '    track.writeframes(bytes(1600))',
            '(root / "notes.txt").write_text("Legacy package test", encoding="utf-8")'
        ].join('\n');
        execFileSync(python, ['-c', fixtureScript, work]);
        execFileSync(process.env.FFMPEG || 'ffmpeg', ['-v','error','-f','lavfi','-i',
            'color=c=orange:s=64x48:r=5:d=1','-pix_fmt','yuv420p','-movflags','+faststart',path.join(work, 'clip.mp4')]);
        const fixtures = {};
        for(const [name, mimeType] of [['source.png', 'image/png'], ['result.png', 'image/png'],
            ['sound.wav', 'audio/wav'], ['notes.txt', 'text/plain'], ['clip.mp4', 'video/mp4']]){
            const buffer = fs.readFileSync(path.join(work, name));
            const uploaded = await ok(await page.request.post(`${base}/api/ai/upload`, {
                multipart:{files:{name, mimeType, buffer}}
            }));
            fixtures[name] = {url:uploaded.files[0].url, buffer};
        }
        const image = fixtures['source.png'].url;
        const result = fixtures['result.png'].url;
        const sound = fixtures['sound.wav'].url;
        const notes = fixtures['notes.txt'].url;
        const video = fixtures['clip.mp4'].url;
        const canvas = (await ok(await page.request.post(`${base}/api/canvases`, {data:{title:'旧版兼容验证'}}))).canvas;
        const nodes = [
            {id:'image', type:'image', x:0, y:300, url:image, mediaKind:'image'},
            {id:'prompt', type:'prompt', x:0, y:0, text:'保留这条原始提示词'},
            {id:'group', type:'group', x:-20, y:260, w:320, h:300, items:['image', 'new-text']},
            {id:'gen', type:'generator', x:400, y:0, prompt:'保留模型节点设置'},
            {id:'out', type:'output', x:800, y:0, images:[{url:image, kind:'image'}]},
            {id:'modern', type:'film-storyboard', x:600, y:600, frames:[{imageUrl:`${base}${result}`, audioUrl:sound, sourceUrl:image, documentUrl:notes, videoUrl:video}]},
            {id:'new-text', type:'text', x:500, y:700, text:'新版节点正文'}
        ];
        const connections = [
            {id:'prompt-gen', from:'prompt', to:'gen'}, {id:'group-gen', from:'group', to:'gen'},
            {id:'gen-out', from:'gen', to:'out'}, {id:'modern-out', from:'modern', to:'out'}
        ];
        await ok(await page.request.put(`${base}/api/canvases/${canvas.id}`, {data:{title:canvas.title, nodes, connections}}));
        await page.goto(`${base}/static/canvas-list.html`);
        const menu = page.locator(`[data-canvas-id="${canvas.id}"] .ws-card-menu`);
        let downloadCount = 0;
        async function download(action){
            await menu.click();
            const pending = page.waitForEvent('download');
            await page.locator(`[data-act="${action}"]`).click();
            const downloaded = await pending;
            const file = path.join(work, `${++downloadCount}-${downloaded.suggestedFilename()}`);
            await downloaded.saveAs(file);
            await page.locator('.ws-package-progress-close').click();
            return file;
        }
        function archiveJson(file, entry){
            return JSON.parse(execFileSync(python, ['-c',
                'import sys, zipfile; sys.stdout.buffer.write(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]))',
                file, entry], {encoding:'utf8'}));
        }
        const progress = page.locator('.ws-package-progress-backdrop');
        for(const [action, pattern, escape] of [
            ['export-legacy', url => url.pathname === '/api/canvas-workflows/export', false],
            ['export-assets', '**/export-package?**', true]
        ]){
            let releaseRoute;
            const held = new Promise(resolve => releaseRoute = resolve);
            await page.route(pattern, async route => {
                await held;
                await route.abort().catch(() => {});
            });
            await menu.click();
            const started = page.waitForRequest(url => url.url().includes(action === 'export-legacy'
                ? '/api/canvas-workflows/export' : '/export-package?'));
            await page.locator(`[data-act="${action}"]`).click();
            const request = await started;
            const failed = page.waitForEvent('requestfailed', candidate => candidate === request);
            const cancel = progress.getByRole('button', {name:/取消导出|Cancel export/});
            await cancel.waitFor();
            if(escape) await page.keyboard.press('Escape');
            else await cancel.click();
            await progress.waitFor({state:'detached'});
            await failed;
            releaseRoute();
            await page.unroute(pattern);
        }

        // 打包完成后等待用户激活过期，再验证独立的保存按钮可以打开选择器。
        await page.evaluate(() => {
            window.__TAURI__ = {core:{invoke:async (command, args) => {
                if(command === 'reveal_canvas_export') window.testRevealedPackage = args.path;
            }}};
            window.__SHIYIN_REVEAL_CANVAS_EXPORT__ = true;
            window.testSavedPackage = null;
            window.__SHIYIN_NATIVE_DOWNLOAD_RESULT__ = true;
            window.showDirectoryPicker = () => { throw new Error('工程包不应调用网页目录选择'); };
            window.captureNativeSave = async event => {
                const link = event.target.closest('a[download]');
                if(!link?.dataset.quickSaveBypass) return;
                event.preventDefault();
                if(!navigator.userActivation.isActive) throw new Error('原生保存需要新的点击');
                const response = await fetch(link.href);
                window.testSavedPackage = {name:link.download, bytes:await (await response.blob()).slice(0, 2).text()};
                window.postMessage({type:'desktop.download.finished', url:link.href, success:true, path:'/fixture/另存的新文件名.zip'}, location.origin);
            };
            document.addEventListener('click', window.captureNativeSave);
        });
        await menu.click();
        await page.locator('[data-act="export-legacy"]').click();
        await progress.locator('.ws-package-progress-save').waitFor();
        await new Promise(resolve => setTimeout(resolve, 5500));
        const cdp = await page.context().newCDPSession(page);
        const activation = await cdp.send('Runtime.evaluate', {expression:'navigator.userActivation.isActive', returnByValue:true});
        assert.equal(activation.result.value, false);
        await cdp.detach();
        await progress.locator('.ws-package-progress-save').click();
        await page.locator('.ws-package-progress-backdrop[data-state="success"]').waitFor();
        await progress.getByRole('button', {name:'打开导出路径', exact:true}).click();
        assert.equal(await page.evaluate(() => window.testRevealedPackage), '/fixture/另存的新文件名.zip');
        assert.deepEqual(await progress.locator('.ws-package-progress-actions button:visible').allTextContents(), ['打开导出路径','关闭']);
        const manuallySaved = await page.evaluate(() => {
            delete window.__TAURI__;
            document.removeEventListener('click', window.captureNativeSave);
            delete window.showDirectoryPicker;
            delete window.__SHIYIN_NATIVE_DOWNLOAD_RESULT__;
            delete window.__SHIYIN_REVEAL_CANVAS_EXPORT__;
            return window.testSavedPackage;
        });
        assert.equal(manuallySaved.bytes, 'PK');
        assert.match(manuallySaved.name, /\.zip$/);
        await progress.locator('.ws-package-progress-close').click();

        const archive = await download('export-legacy');
        const workflow = archiveJson(archive, 'workflow.json');
        assert.equal(workflow.format, 'infinite-canvas-workflow');
        assert.deepEqual(workflow.nodes.map(node => node.type), ['image','prompt','group','generator','output','output']);
        assert.deepEqual(workflow.nodes.find(node => node.type === 'group').items, ['image']);
        assert.deepEqual(workflow.connections.slice(0, 3), connections.slice(0, 3));
        assert.deepEqual(workflow.connections.slice(3).map(({from,to}) => [from,to]), [['image','gen']]);
        assert.equal(workflow.resources.length, 5);
        const standard = await download('export-assets');
        assert.equal(archiveJson(standard, 'canvas.json').nodes.length, nodes.length);
        const nativeOnly = nodes.filter(node => ['image', 'prompt', 'generator', 'output'].includes(node.type));
        const nativeLinks = [{id:'native', from:'image', to:'gen'}];
        await ok(await page.request.put(`${base}/api/canvases/${canvas.id}`, {
            data:{title:'通用节点验证', nodes:nativeOnly, connections:nativeLinks}
        }));
        const native = archiveJson(await download('export-legacy'), 'workflow.json');
        assert.deepEqual(native.nodes, nativeOnly);
        assert.deepEqual(native.connections, nativeLinks);
        await ok(await page.request.put(`${base}/api/canvases/${canvas.id}`, {
            data:{title:'仅资源验证', nodes:nodes.slice(5), connections:[]}
        }));
        const resourcesOnly = archiveJson(await download('export-legacy'), 'workflow.json');
        assert.deepEqual(resourcesOnly.nodes.map(node => node.type), ['output']);
        assert.equal(resourcesOnly.resources.length, 5);

        const target = (await ok(await page.request.post(`${legacy}/api/canvases`, {data:{title:'旧版接收画布'}}))).canvas;
        await page.goto(`${legacy}/static/canvas.html?id=${target.id}`);
        await page.locator('#workflowTransferToggle').click();
        const save = page.waitForResponse(response => response.url() === `${legacy}/api/canvases/${target.id}`
            && response.request().method() === 'PUT');
        await page.locator('#workflowImportInput').setInputFiles(archive);
        const loaded = (await ok(await save)).canvas;
        assert.equal(loaded.nodes.length, 6);
        assert.equal(loaded.connections.length, 4);
        assert.equal(loaded.nodes.find(node => node.type === 'prompt').text, '保留这条原始提示词');
        assert.equal(loaded.nodes.find(node => node.type === 'generator').prompt, '保留模型节点设置');
        const importedImage = loaded.nodes.find(node => node.type === 'image');
        const importedGenerator = loaded.nodes.find(node => node.type === 'generator');
        assert.ok(loaded.connections.some(link => link.from === importedImage.id && link.to === importedGenerator.id));
        assert.ok(importedGenerator.inputs.includes(importedImage.id));
        const importedImages = loaded.nodes.find(node => node.type === 'output' && node.images.length === 4).images;
        assert.deepEqual(importedImages.map(item => item.kind), ['image','audio','file','video']);
        const importedUrls = [loaded.nodes.find(node => node.type === 'image').url, ...importedImages.map(item => item.url)];
        for(const [index, fixture] of Object.values(fixtures).entries()){
            const url = importedUrls[index];
            assert.match(url, /^\/assets\/input\/workflow_import_/);
            const media = await page.request.get(`${legacy}${url}`);
            assert.ok(media.ok());
            assert.deepEqual(await media.body(), fixture.buffer);
        }
        await page.reload();
        await page.locator('.output-audio-wrap').waitFor();
        await page.locator('.output-file-wrap').waitFor();
        await page.locator('.output-video-badge').waitFor();
        // 新版输出同时存有媒体列表和带 platformOwnerId 的展示卡片。
        const pictureNodes = [
            {id:'owner', type:'output', x:100, y:100, w:556, h:322,
                images:[{url:image, kind:'image'}, {url:result, kind:'image'}], items:['owned-redundant','owned-input'],
                platformMedia:[{id:'owned-redundant',url:image},{id:'owned-input',url:result}]},
            {id:'owned-redundant', type:'image', platformOwnerId:'owner', url:image, x:124, y:158, w:240, h:240},
            {id:'owned-input', type:'image', platformOwnerId:'owner', url:result, x:392, y:158, w:240, h:240},
            {id:'same-file-independent', type:'image', url:image, x:12, y:480, w:240, h:240},
            {id:'downstream', type:'generator', x:750, y:100, w:440},
        ];
        await ok(await page.request.put(`${base}/api/canvases/${canvas.id}`, {data:{title:'输出节点去重验证',
            nodes:pictureNodes, connections:[{id:'exact-asset', from:'owned-input', to:'downstream'}]}}));
        await page.goto(`${base}/static/canvas-list.html`);
        const outputArchive = await download('export-legacy');
        const outputWorkflow = archiveJson(outputArchive, 'workflow.json');
        assert.deepEqual(outputWorkflow.nodes.map(n => n.id), ['owner','owned-input','same-file-independent','downstream']);
        const output = outputWorkflow.nodes[0];
        assert.deepEqual(output.images.map(item => item.url), [image,result]);
        assert.deepEqual(output.items, []);
        assert.deepEqual(output.platformMedia, []);
        assert.equal(outputWorkflow.nodes[1].platformOwnerId, undefined);
        assert.ok(outputWorkflow.nodes[1].x > output.x + output.w);
        assert.deepEqual(outputWorkflow.connections.map(({from,to}) => [from,to]), [['owned-input','downstream']]);
        const oldOutputTarget = (await ok(await page.request.post(`${legacy}/api/canvases`, {data:{title:'旧版输出验证'}}))).canvas;
        await page.goto(`${legacy}/static/canvas.html?id=${oldOutputTarget.id}`);
        await page.locator('#workflowTransferToggle').click();
        const outputSave = page.waitForResponse(response => response.url() === `${legacy}/api/canvases/${oldOutputTarget.id}`
            && response.request().method() === 'PUT');
        await page.locator('#workflowImportInput').setInputFiles(outputArchive);
        const outputResult = (await ok(await outputSave)).canvas;
        const oldOutput = outputResult.nodes.find(n => n.type === 'output');
        const oldImages = outputResult.nodes.filter(n => n.type === 'image');
        assert.equal(oldOutput.images.length, 2);
        assert.equal(oldImages.length, 2);
        assert.ok(oldImages.every(n => n.x >= oldOutput.x + oldOutput.w || n.y >= oldOutput.y + oldOutput.h));
        assert.equal(outputResult.connections.length, 1);
        assert.equal(await page.locator('.node.image-node').count(), 2);
        assert.deepEqual(errors, []);
        process.stdout.write(JSON.stringify({work, archive, nodes:loaded.nodes.length,
            connections:loaded.connections.length, resources:workflow.resources.length,
            groupItemsAfterImport:loaded.nodes.find(node => node.type === 'group').items.length}) + '\n');
    } finally {
        await browser?.close();
        for(const {process} of servers) process.kill();
    }
})().catch(error => { console.error(error); process.exitCode = 1; });
