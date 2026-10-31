// 使用重构前的正式页面对照尺寸：材质更新不能改变电商原布局。
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');
const output=path.resolve('.codex-tmp/ecommerce-material');
fs.mkdirSync(output,{recursive:true});
const baseline=execFileSync('git',['show','de3cc2c6:static/ecommerce.html'],{encoding:'utf8'});
const modes=['universal','batch_outfit','try_on','pose_transfer','creative_design'];
const selectors=['#ecommercePage','.ec-topbar','#operationTabs','#operationTabs button','#historyToggle','#ecommerceWorkspace','#controlPanel','.ec-result-panel','#advancedSettings','#operationControls','#modelPanelBody','#inputSlots','#inputSlots > *','#generateActions','#generateButton','#universalDock','#universalDockInputs','#universalDockActions','.ec-tryon-stepbar','.ec-tryon-stage','.cd-layout','.cd-brief','.cd-main','.cd-workspace-toolbar','#cdReferenceDock'];
(async()=>{
    const browser=await chromium.launch({headless:true});
    const errors=[];const differences=[];
    try{
        const pages=[];
        for(const original of [true,false]){
            const context=await browser.newContext({viewport:{width:1440,height:960},reducedMotion:'reduce'});
            const page=await context.newPage();
            page.on('pageerror',e=>errors.push(e.message));
            await page.route('http://ec-material.test/**',route=>{
                const pathname=new URL(route.request().url()).pathname;
                if(original&&pathname==='/static/ecommerce.html')return route.fulfill({contentType:'text/html',body:baseline});
                if(pathname==='/api/account/me')return route.fulfill({json:{account:{id:'material-test'}}});
                if(pathname.endsWith('/capabilities'))return route.fulfill({json:{providers:[],models:[],reference_slot_types:[],routes:{}}});
                if(pathname==='/api/ecommerce/tasks')return route.fulfill({json:{tasks:[]}});
                if(pathname.startsWith('/api/'))return route.fulfill({json:{}});
                const file=path.resolve('static',pathname.replace(/^\/static\//,''));
                if(file.startsWith(path.resolve('static')+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile())return route.fulfill({path:file});
                return route.fulfill({status:404});
            });
            await page.goto('http://ec-material.test/static/ecommerce.html');
            await page.waitForFunction(()=>window.EcommerceStudio&&!EcommerceStudio.state.initializing);
            pages.push(page);
        }
        const measure=page=>page.evaluate(selectors=>Object.fromEntries(selectors.map(selector=>[selector,[...document.querySelectorAll(selector)].filter(n=>n.getClientRects().length).map(n=>{
            const r=n.getBoundingClientRect(),s=getComputedStyle(n);
            return {x:r.x,y:r.y,width:r.width,height:r.height,position:s.position,display:s.display,columns:s.gridTemplateColumns,rows:s.gridTemplateRows,overflowX:s.overflowX,overflowY:s.overflowY};
        })])),selectors);
        for(const viewport of [{width:1440,height:960},{width:1280,height:720},{width:1000,height:700},{width:860,height:900},{width:390,height:844}]){
            for(const page of pages)await page.setViewportSize(viewport);
            for(const mode of modes){
                for(const page of pages){
                    await page.locator(`[data-operation="${mode}"]`).click();
                    if(mode==='creative_design')await page.waitForFunction(()=>window.EcommerceCreative.state.loaded);
                    await page.evaluate(()=>document.activeElement?.blur());
                    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
                }
                const [before,after]=await Promise.all(pages.map(measure));
                for(const selector of selectors){
                    if(before[selector].length!==after[selector].length){differences.push({viewport,mode,selector,reason:'visible element count'});continue;}
                    before[selector].forEach((rect,i)=>{for(const [key,value]of Object.entries(rect)){
                        const actual=after[selector][i][key];
                        if(typeof value==='number'?Math.abs(value-actual)>.75:value!==actual)differences.push({viewport,mode,selector,index:i,key,before:value,after:actual});
                    }});
                }
                assert.equal(await pages[1].locator('.ec-studio-sidebar,.ec-studio-topbar').count(),0);
                if(viewport.width===1440||viewport.width===390)await pages[1].screenshot({path:path.join(output,`${mode}-${viewport.width}.png`),fullPage:viewport.width===390});
                if(viewport.width===1440&&mode==='universal')await pages[0].screenshot({path:path.join(output,'original-layout.png')});
            }
        }
        const page=pages[1];await page.setViewportSize({width:1440,height:960});
        await page.locator('[data-operation="universal"]').click();
        for(const theme of ['dark','pure-white','light']){
            await page.evaluate(theme=>{
                document.documentElement.classList.toggle('studio-theme-dark',theme==='dark');
                document.documentElement.classList.toggle('studio-theme-pure-white',theme==='pure-white');
                document.documentElement.classList.toggle('theme-pure-white',theme==='pure-white');
            },theme);
            await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
            await page.waitForTimeout(50);
            const material=await page.locator('.ec-result-panel').evaluate(n=>({filter:getComputedStyle(n).backdropFilter,shadow:getComputedStyle(n).boxShadow}));
            assert(material.filter.includes('blur')&&material.shadow!=='none');
            await page.screenshot({path:path.join(output,`${theme}.png`)});
        }
        await page.emulateMedia({reducedMotion:'no-preference'});
        await page.locator('[data-operation="creative_design"]').click();
        await page.locator('[data-cd-action="history"]').click();
        const creativeCurve=await page.locator('.cd-dialog[open]').evaluate(n=>getComputedStyle(n).animationTimingFunction);
        assert.equal(creativeCurve,'cubic-bezier(0.22, 1, 0.36, 1)');
        await page.keyboard.press('Escape');
        await page.locator('.cd-dialog').waitFor({state:'detached'});
        await page.locator('[data-operation="pose_transfer"]').click();
        const curves=await page.locator('#inputSlots').evaluate(n=>n.getAnimations().map(a=>a.effect.getTiming().easing));
        assert(curves.some(s=>s==='cubic-bezier(0.22, 1, 0.36, 1)'));
        await page.emulateMedia({reducedMotion:'reduce'});
        await page.waitForFunction(()=>document.getAnimations().every(a=>a.playState!=='running'));
        assert.equal(await page.evaluate(()=>document.getAnimations().filter(a=>a.playState==='running').length),0);
        fs.writeFileSync(path.join(output,'report.json'),JSON.stringify({baseline:'de3cc2c6',comparisons:25,differences,errors,themes:3},null,2));
        assert.deepEqual(errors,[]);
        assert.deepEqual(differences,[],'原版与新版布局必须一致');
        console.log('PASS: 25 组原版/新版布局尺寸与位置对照一致；三主题玻璃材质、贝塞尔曲线、减少动态效果；页面异常 0。');
    }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
