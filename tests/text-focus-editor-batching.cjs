const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
(async()=>{
    const browser=await chromium.launch();
    try{
        const context=await browser.newContext();const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
        await page.setContent('<!doctype html><body></body>');
        await page.addStyleTag({content:fs.readFileSync('static/css/text-focus-editor.css','utf8')});
        await page.addScriptTag({content:fs.readFileSync('static/js/text-focus-editor.js','utf8')});
        const cdp=await context.newCDPSession(page);await cdp.send('Performance.enable');
        const layouts=async()=>((await cdp.send('Performance.getMetrics')).metrics.find(m=>m.name==='LayoutCount').value);
        await page.waitForTimeout(100);const before=await layouts();
        await page.evaluate(()=>{
            const root=document.createElement('section');const fragment=document.createDocumentFragment();
            for(let i=0;i<200;i++){const el=document.createElement('textarea');el.id='area'+i;el.rows=i%2?6:3;el.style.cssText='font-size:14px;line-height:20px;padding:5px;min-height:102px';el.value='内容 '+i;fragment.append(el);}
            root.append(fragment);document.body.append(root);
        });await page.waitForTimeout(400);
        assert.deepEqual(errors,[]);
        const count=await layouts()-before;
        assert.ok(count<=8,`批量固定200个编辑框产生${count}次Layout`);
        assert.deepEqual(await page.evaluate(()=>[0,1].map(i=>document.getElementById('area'+i).style.getPropertyValue('--studio-editor-height'))),['102px','132px']);
        await page.evaluate(()=>StudioTextEditor.open(document.getElementById('area0')));
        await page.waitForSelector('.studio-text-focus textarea');
        await page.locator('.studio-text-focus textarea').fill('修改后内容');
        assert.equal(await page.locator('#area0').inputValue(),'修改后内容');
        await page.evaluate(()=>StudioTextEditor.close());
        await page.evaluate(()=>document.querySelectorAll('textarea').forEach(el=>el.remove()));await page.waitForTimeout(300);
        await page.evaluate(()=>{const original=requestAnimationFrame;window.__idleLayouts=0;window.__restoreRaf=()=>{window.requestAnimationFrame=original;};window.requestAnimationFrame=callback=>{if(callback.name==='layout')__idleLayouts++;return original(callback);};});
        await page.waitForTimeout(350);const idleLayouts=await page.evaluate(()=>{__restoreRaf();return __idleLayouts;});
        assert.equal(idleLayouts,0,'没有可见编辑框时仍持续请求布局帧');
        console.log(JSON.stringify({ok:true,layouts:count,dimensions:['102px','132px'],idleLayouts}));
    }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
