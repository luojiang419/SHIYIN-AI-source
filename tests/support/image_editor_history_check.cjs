// 配合 canvas_startup_fixture.py --port 3063；仅操作隔离工程和内存图片。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

(async () => {
    const browser = await chromium.launch({headless:true,channel:'msedge'});
    try {
        const context = await browser.newContext({viewport:{width:1600,height:1000}});
        if(process.env.IMAGE_EDITOR_WEB_ROOT){
            const root = path.resolve(process.env.IMAGE_EDITOR_WEB_ROOT);
            await context.route('**/static/**',route => {
                const relative=decodeURIComponent(new URL(route.request().url()).pathname.slice('/static/'.length));
                const file=path.resolve(root,relative);
                return file.startsWith(root+path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()
                    ? route.fulfill({path:file}) : route.continue();
            });
        }
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror',error => errors.push(error.message));
        await page.goto('http://127.0.0.1:3063/static/canvas.html?id=image-edit-history');
        await page.waitForFunction(() => typeof openImageEditor === 'function' && nodes.some(n=>n.id==='image'));
        const image = await page.evaluate(() => {
            const canvas = document.createElement('canvas'); canvas.width=1300; canvas.height=726;
            const ctx=canvas.getContext('2d'); ctx.fillStyle='#bbddff'; ctx.fillRect(0,0,1300,726);
            ctx.fillStyle='#ff3344'; ctx.fillRect(0,0,30,30); ctx.fillStyle='#22aa44'; ctx.fillRect(1270,696,30,30);
            const url=canvas.toDataURL(); nodes.find(n=>n.id==='image').url=url; render(); return url;
        });
        const open = async mode => {
            await page.evaluate(mode=>openImageEditor('image',mode),mode);
            await page.waitForFunction(() => cropImage.dataset.editorLoadState==='ready' && imageEditMode!=='preview');
        };
        const rect = () => page.evaluate(() => {
            const {w,h}=cropBounds(); return [cropState.x/w,cropState.y/h,cropState.w/w,cropState.h/h,cropAspectPreset];
        });
        const close = () => page.evaluate(()=>closeImageEditor());
        const undo = page.locator('#imageEditUndoBtn'), redo = page.locator('#imageEditRedoBtn');
        await open('crop');
        assert.deepEqual(await rect(),[0,0,1,1,'free']);
        assert(await undo.isDisabled()); assert(await redo.isDisabled());
        // 拖角时连续移动只生成一个历史步骤；空点击不记录。
        const handle=await page.locator('[data-crop-handle="se"]').boundingBox();
        await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2);
        await page.mouse.down(); await page.mouse.move(handle.x-140,handle.y-85,{steps:8}); await page.mouse.up();
        const dragged=await rect(); assert(dragged[2]<1 && dragged[3]<1);
        assert.equal(await page.evaluate(()=>imageEditParameterHistory.crop.undo.length),1);
        await page.keyboard.press('Control+z'); assert.deepEqual(await rect(),[0,0,1,1,'free']);
        await page.keyboard.press('Control+y'); assert.deepEqual(await rect(),dragged);
        await undo.click(); await page.keyboard.press('Control+Shift+z'); assert.deepEqual(await rect(),dragged);
        await page.locator('[data-crop-ratio="1:1"]').click();
        assert.equal((await rect())[4],'1:1');
        await undo.click(); assert.deepEqual(await rect(),dragged);
        await redo.click(); assert.equal((await rect())[4],'1:1');
        await page.locator('.image-edit-actions button[onclick="resetCropBox()"]').click();
        assert.deepEqual(await rect(),[0,0,1,1,'free']);
        await undo.click(); assert.equal((await rect())[4],'1:1');
        await page.locator('[data-crop-ratio="4:3"]').click(); assert(await redo.isDisabled());
        const beforeZoom=await rect();
        const historyLength=await page.evaluate(()=>imageEditParameterHistory.crop.undo.length);
        await page.evaluate(()=>{imageEditZoom=1.5;applyImageEditZoom()});
        assert.equal(await page.evaluate(()=>imageEditParameterHistory.crop.undo.length),historyLength);
        await undo.click(); assert.equal((await rect())[4],'1:1');
        await redo.click();
        for(let i=0;i<4;i++) assert(Math.abs((await rect())[i]-beforeZoom[i])<1e-9);
        await page.locator('[data-image-edit-mode="outpaint"]').click();
        assert.deepEqual((await rect()).slice(0,4),[0,0,1,1]);
        await page.evaluate(()=>{cropState.w+=100;cropState.x+=50;renderCropBox()});
        assert(await undo.isEnabled()); await undo.click(); assert.deepEqual((await rect()).slice(0,4),[0,0,1,1]);
        await redo.click(); assert((await rect())[2]>1);
        await page.locator('[data-image-edit-mode="crop"]').click();
        for(let i=0;i<4;i++) assert(Math.abs((await rect())[i]-beforeZoom[i])<1e-9);
        // 缩放参数的独立历史及数值输入的原生快捷键保护。
        await page.locator('[data-image-edit-mode="resize"]').click();
        await page.evaluate(()=>setImageResizeScale(0.25)); await undo.click();
        assert.equal(await page.evaluate(()=>imageResizeScale),0.5);
        await redo.click(); assert.equal(await page.evaluate(()=>imageResizeScale),0.25);
        await page.locator('#imageResizeScaleInput').focus(); await page.keyboard.press('Control+z');
        assert.equal(await page.evaluate(()=>imageResizeScale),0.25);
        await page.locator('[data-image-edit-mode="grid"]').click();
        await page.waitForFunction(()=>!gridAutoDetecting);
        await page.evaluate(()=>applyGridPreset(2,3));
        await page.evaluate(()=>applyGridPreset(3,2)); await undo.click();
        assert.deepEqual(await page.evaluate(()=>[gridHorizontalLines.value,gridVerticalLines.value]),['1','2']);
        await redo.click(); assert.deepEqual(await page.evaluate(()=>[gridHorizontalLines.value,gridVerticalLines.value]),['2','1']);
        await page.evaluate(()=>{setGridCustomMode(true);addGridCustomLine('v',0.4)});
        await undo.click(); assert.equal(await page.evaluate(()=>gridCustomLines.length),0);
        await redo.click(); assert.equal(await page.evaluate(()=>gridCustomLines.length),1);
        // 实际绘制像素经按钮和快捷键撤销/恢复。
        await page.locator('[data-image-edit-mode="brush"]').click();
        const drawing=await page.locator('#editDrawCanvas').boundingBox();
        await page.mouse.move(drawing.x+60,drawing.y+60);await page.mouse.down();
        await page.mouse.move(drawing.x+110,drawing.y+90,{steps:5});await page.mouse.up();
        assert(await page.evaluate(()=>editCanvasHasPixels()));
        await page.keyboard.press('Control+z'); assert.equal(await page.evaluate(()=>editCanvasHasPixels()),false);
        await page.keyboard.press('Control+y'); assert(await page.evaluate(()=>editCanvasHasPixels()));
        await close(); await open('crop'); assert.deepEqual(await rect(),[0,0,1,1,'free']);
        assert(await undo.isDisabled());
        // 验证导出的真实像素尺寸与两角颜色，避免只验证 UI。
        let saved, savedPng;
        await page.route('**/api/ai/upload',async route=>{
            const blob=route.request().postDataBuffer();
            const start=blob.indexOf(Buffer.from([137,80,78,71,13,10,26,10])); assert(start>=0);
            saved={width:blob.readUInt32BE(start+16),height:blob.readUInt32BE(start+20)};
            savedPng=blob.subarray(start,blob.indexOf(Buffer.from('IEND'),start)+8).toString('base64');
            await route.fulfill({json:{files:[{url:image,name:'saved.png'}]}});
        });
        await page.locator('#imageEditApplyBtn').click(); await page.waitForFunction(()=>!imageEditModal.classList.contains('open'));
        assert.deepEqual(saved,{width:1300,height:726});
        const corners=await page.evaluate(async encoded=>{
            const bytes=Uint8Array.from(atob(encoded),ch=>ch.charCodeAt(0));
            const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
            const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
            const ctx=canvas.getContext('2d');ctx.drawImage(bitmap,0,0);
            return [Array.from(ctx.getImageData(0,0,1,1).data),Array.from(ctx.getImageData(1299,725,1,1).data)];
        },savedPng);
        assert.deepEqual(corners,[[255,51,68,255],[34,170,68,255]]);
        await open('crop');
        fs.mkdirSync('本地资料/测试记录/318-图片编辑',{recursive:true});
        await page.screenshot({path:'本地资料/测试记录/318-图片编辑/完整选区.png'});
        // 主壳取得焦点时仍操作图片历史，关闭后恢复父页面事件。
        const shell=await context.newPage();
        await shell.route('**/fixture-editor-shell',route=>route.fulfill({contentType:'text/html',body:'<body tabindex="0"><iframe id="editor" src="/static/canvas.html?id=history-parent" style="width:900px;height:700px"></iframe></body>'}));
        await shell.goto('http://127.0.0.1:3063/fixture-editor-shell');
        const frame=await (await shell.locator('#editor').elementHandle()).contentFrame();
        await frame.waitForFunction(()=>typeof openImageEditor==='function' && nodes.some(n=>n.id==='image'));
        await frame.evaluate(url=>{nodes.find(n=>n.id==='image').url=url;openImageEditor('image')},image);
        await frame.waitForFunction(()=>cropImage.dataset.editorLoadState==='ready' && imageEditMode==='crop');
        await frame.evaluate(()=>setCropAspectPreset('1:1'));
        await shell.evaluate(()=>{window.parentUndoEvents=0;window.addEventListener('keydown',()=>parentUndoEvents++);document.body.focus()});
        await shell.keyboard.press('Control+z');
        assert.equal(await frame.evaluate(()=>cropAspectPreset),'free');
        const parentBefore=await shell.evaluate(()=>parentUndoEvents);
        await frame.evaluate(()=>closeImageEditor());
        await shell.keyboard.press('Control+y');
        assert((await shell.evaluate(()=>parentUndoEvents))>parentBefore);
        assert.deepEqual(errors,[]);
        console.log('PASS: 完整初始选区、拖动单步历史、比例/重置、Ctrl+Z/Shift+Z/Y、历史分支、预览缩放、工具切换、缩放与宫格历史、绘制像素、输入保护、重开清空、1300×726完整导出');
    } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1});
