const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
(async()=>{
    const browser=await chromium.launch();
    try {
        const page=await browser.newPage();const counts={quick:0,preview:0};
        await page.route('http://settings.test/**',r=>{
            const path=new URL(r.request().url()).pathname;
            if(path.endsWith('/quick-save')){counts.quick++;return r.fulfill({json:{mode:'manual',directory:''}});}
            if(path.endsWith('/settings')){counts.preview++;return r.fulfill({json:{mode:'detailed',account_scope:'test'}});}
            return r.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'});
        });
        await page.goto('http://settings.test/');
        await page.evaluate(()=>{window.__TAURI__={core:{invoke:()=>{}}};});
        await page.addScriptTag({content:fs.readFileSync('static/js/quick-save.js','utf8')});
        await page.evaluate(async()=>{await Promise.all([ShiyinQuickSave.ready,ShiyinQuickSave.refresh(),ShiyinQuickSave.refresh()]);await ShiyinQuickSave.refresh();});
        assert.equal(counts.quick,1,'快捷保存并发与短时重复读取应合并');
        await page.addScriptTag({content:fs.readFileSync('static/js/fullscreen-preview.js','utf8')});
        await page.evaluate(async()=>{await Promise.all([CanvasFullscreenPreview.loadMode(),CanvasFullscreenPreview.loadMode()]);await CanvasFullscreenPreview.loadMode();});
        assert.equal(counts.preview,1,'全屏设置并发与短时重复读取应合并');
        await page.waitForTimeout(1600);
        await page.evaluate(async()=>{await ShiyinQuickSave.refresh();await CanvasFullscreenPreview.loadMode();});
        assert.deepEqual(counts,{quick:2,preview:2});
        console.log('PASS quick-save/fullscreen settings TTL and concurrency');
    } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
