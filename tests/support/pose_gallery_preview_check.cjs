// 简约固定结果区、SVG生命周期与顶层全屏交互；只读取本机fixture，无付费生成。
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..'),base='http://127.0.0.1:3000';
const web=process.argv[2]?path.resolve(process.argv[2]):path.join(root,'static');
const out=path.resolve(process.argv[3]||'本地资料/产出/验证输出/角色合成工作台-20261102/compact-preview-source');
(async()=>{
    fs.mkdirSync(out,{recursive:true});
    const browser=await chromium.launch({headless:true}),context=await browser.newContext({viewport:{width:1540,height:1020},serviceWorkers:'block'});
    const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
    const catalog=JSON.parse(fs.readFileSync(path.join(web,'assets/pose-gallery/library/data/portrait-zh.json'),'utf8'));
    const history=catalog.slice(0,9).map((x,i)=>({id:i?'history-'+i:'preview-task-0',url:'/static/assets/pose-gallery/library/'+x.原图,model:'测试模型',provider:'测试平台'}));
    const seeded={recipe:{portrait:{id:'reference',url:history[0].url,name:'人物'},costume:null,pose:null,extraImages:[]},uploads:[],style:'none',provider:'',model:'',ratio:'3:4',resolution:'1k',instruction:'',task:{id:'preview-task',status:'running',started:Date.now()-65000},history,result:history[0]};
    let status='queued',polls=0;
    await context.addInitScript(data=>localStorage.setItem('shiyin-role-studio-v1:preview-account',JSON.stringify(data)),seeded);
    await context.route('**/static/**',route=>{
        const file=path.resolve(web,decodeURIComponent(new URL(route.request().url()).pathname).slice('/static/'.length));
        return file.startsWith(web+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile()?route.fulfill({path:file}):route.fulfill({status:404});
    });
    await context.route('**/api/**',route=>{
        const p=new URL(route.request().url()).pathname;
        if(route.request().method()==='POST')throw new Error('本验证不得提交生成或修改数据');
        const json=data=>route.fulfill({json:data});
        if(p==='/api/account/me')return json({account:{id:'preview-account'}});
        if(p==='/api/runtime/providers')return json({providers:[{id:'fixture',name:'测试平台',image_models:['test-image'],image_generation_ready:true}]});
        if(p.startsWith('/api/online-image-tasks/')){polls++;return json({id:'preview-task',status,result:{images:[history[0].url],provider_name:'测试平台',model:'测试模型'}});}
        return json({});
    });
    try{
        await page.goto(base+'/static/asset-manager.html');await page.locator('#assetTabRoleStudio').click();
        await page.waitForSelector('.pg-generation-overlay svg');
        await page.waitForFunction(()=>document.querySelector('.generation-wait')?.dataset.generationPhase==='queued');
        assert.equal(await page.locator('.pg-output-panel').getAttribute('data-task-status'),'queued');
        assert.equal(await page.locator('.generation-wait').getAttribute('data-generation-phase'),'queued');
        status='running';await page.waitForFunction(()=>document.querySelector('.generation-wait')?.dataset.generationPhase==='running');
        await page.locator('.pg-generation-overlay svg').evaluate(el=>el.dataset.stable='yes');
        const before=polls;await page.waitForFunction(()=>document.querySelector('[data-pg-elapsed]')?.textContent!=='00:00');
        await page.locator('.pg-result').focus();await page.keyboard.press('Enter');await page.locator('.pg-viewer[open]').waitFor();
        await page.waitForTimeout(2800);
        assert.equal(await page.locator('.pg-viewer[open]').count(),1);await page.keyboard.press('Escape');await page.locator('.pg-viewer').waitFor({state:'detached'});
        assert(polls>before);assert.equal(await page.locator('.pg-generation-overlay svg').getAttribute('data-stable'),'yes');
        assert(await page.locator('.generation-wait').evaluate(el=>el.getAnimations({subtree:true}).some(a=>a.playState==='running')));
        await page.screenshot({path:path.join(out,'generating-svg.png')});
        status='succeeded';await page.waitForFunction(()=>document.querySelector('.pg-output-panel')?.dataset.taskStatus==='succeeded'&&!document.querySelector('.pg-generation-overlay'));
        assert.equal(await page.locator('.pg-message').count(),0);
        const text=await page.locator('.pg-output-panel').textContent();assert(!/任务：|状态：|succeeded|已自动保存/.test(text));
        const layouts=[];
        for(const [width,height] of [[1540,1020],[1366,768],[1024,768],[900,600]]){
            await page.setViewportSize({width,height});
            const geometry=await page.locator('.pg-output-panel').evaluate(el=>{const b=el.getBoundingClientRect(),body=el.querySelector('.pg-output-body'),image=el.querySelector('.pg-result-stage');return {top:b.top,bottom:b.bottom,height:b.height,viewport:innerHeight,scroll:body.scrollHeight-body.clientHeight,previewHeight:image.clientHeight,overflow:document.documentElement.scrollWidth-innerWidth};});
            assert(geometry.bottom<=height+1,JSON.stringify({width,height,...geometry}));assert(geometry.previewHeight>100,JSON.stringify(geometry));assert(geometry.scroll<=1,JSON.stringify(geometry));assert(geometry.overflow<=1,JSON.stringify(geometry));layouts.push({width,height,...geometry});
            const beforeRect=await page.locator('.pg-output-panel').boundingBox();
            await page.locator('.pg-panel:not(.pg-output-panel) .pg-scroll').nth(1).evaluate(el=>el.scrollTop=el.scrollHeight);
            const afterRect=await page.locator('.pg-output-panel').boundingBox();assert.equal(afterRect.y,beforeRect.y);assert.equal(afterRect.height,beforeRect.height);
        }
        assert.equal(await page.locator('.pg-history button').count(),4);await page.locator('[data-pg=history-next]').click();assert.equal(await page.locator('.pg-history button').count(),4);
        await page.locator('[data-pg=history-next]').click();assert.equal(await page.locator('.pg-history button').count(),1);
        await page.locator('[data-pg=history-next]').click();assert.equal(await page.locator('.pg-history button').count(),4);
        await page.setViewportSize({width:1440,height:900});
        await page.evaluate(()=>document.documentElement.classList.add('theme-dark','studio-theme-dark'));
        await page.screenshot({path:path.join(out,'compact-result-dark.png')});
        await page.locator('.pg-result').click();
        const viewer=page.locator('.pg-viewer[open]');await viewer.waitFor();
        await page.waitForFunction(()=>document.querySelector('.pg-viewer img')?.naturalWidth>0);
        await viewer.evaluate(async el=>Promise.all(el.getAnimations().map(a=>a.finished.catch(()=>{}))));
        let rect=await viewer.boundingBox();assert.equal(rect.width,1440);assert.equal(rect.height,900);
        await page.keyboard.press('ArrowLeft');assert.equal(await viewer.getAttribute('data-index'),'8');
        await page.keyboard.press('ArrowRight');assert.equal(await viewer.getAttribute('data-index'),'0');
        const stage=viewer.locator('.pg-viewer-stage'),box=await stage.boundingBox();
        await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.wheel(0,-160);
        for(let i=0;i<4;i++)await viewer.locator('[data-viewer-action=in]').click();
        assert(Number(await viewer.getAttribute('data-zoom'))>2);
        await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width/2+120,box.y+box.height/2+80,{steps:5});await page.mouse.up();
        assert(Number(await viewer.getAttribute('data-pan-x'))>0);assert(Number(await viewer.getAttribute('data-pan-y'))>0);
        assert((await viewer.locator('.pg-viewer-transform').evaluate(el=>getComputedStyle(el).transitionTimingFunction)).includes('cubic-bezier'));
        await page.screenshot({path:path.join(out,'fullscreen-zoom-pan.png')});
        await page.keyboard.press('ArrowRight');assert.equal(await viewer.getAttribute('data-index'),'1');assert.equal(await viewer.getAttribute('data-zoom'),'1');assert.equal(await viewer.getAttribute('data-pan-x'),'0');
        await viewer.locator('[data-viewer-action=in]').click();await viewer.locator('[data-viewer-action=reset]').click();assert.equal(await viewer.getAttribute('data-zoom'),'1');
        await page.keyboard.press('Escape');await viewer.waitFor({state:'detached'});
        await page.locator('.pg-result').focus();await page.keyboard.press('Enter');await viewer.waitFor();assert.equal(await viewer.getAttribute('data-index'),'1');await page.keyboard.press('Escape');await viewer.waitFor({state:'detached'});
        // 减少动态效果偏好下无强制动画，退出即时完成。
        await page.emulateMedia({reducedMotion:'reduce'});await page.locator('.pg-result').click();await viewer.waitFor();
        assert.equal(await viewer.locator('.pg-viewer-transform').evaluate(el=>getComputedStyle(el).transitionDuration),'0s');await page.keyboard.press('Escape');await viewer.waitFor({state:'detached'});
        await page.emulateMedia({reducedMotion:'no-preference'});
        await page.setViewportSize({width:390,height:844});
        await page.locator('#poseGalleryRoot').evaluate(el=>el.scrollTop=400);
        const mobileRect=await page.locator('.pg-output-panel').boundingBox();assert(mobileRect.y>=0&&mobileRect.y+mobileRect.height<=844);
        assert(await page.locator('.pg-output-body').evaluate(el=>el.scrollHeight<=el.clientHeight+1));
        await page.screenshot({path:path.join(out,'compact-mobile-fixed.png')});
        await page.setViewportSize({width:1440,height:900});
        // 外层工作台iframe未设置allowfullscreen时，仍覆盖整个主窗口。
        await context.route('**/preview-shell',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><html><head><title>测试壳</title></head><body style="margin:0;background:#222"><iframe id="testFrame" src="/static/asset-manager.html" style="position:absolute;left:80px;top:60px;width:80vw;height:75vh"></iframe></body></html>'}));
        await page.goto(base+'/preview-shell');const frame=page.frameLocator('#testFrame');await frame.locator('#assetTabRoleStudio').click();
        await frame.locator('.pg-generation-overlay').waitFor({state:'detached'});await frame.locator('.pg-result').click();await viewer.waitFor();
        await viewer.evaluate(async el=>Promise.all(el.getAnimations().map(a=>a.finished.catch(()=>{}))));
        assert.equal(await frame.locator('.pg-viewer').count(),0);rect=await viewer.boundingBox();assert.equal(rect.width,1440);assert.equal(rect.height,900);
        await page.keyboard.press('ArrowRight');assert.equal(await viewer.getAttribute('data-index'),'1');
        await page.screenshot({path:path.join(out,'fullscreen-parent-window.png')});await page.keyboard.press('Escape');await viewer.waitFor({state:'detached'});
        assert.deepEqual(errors,[]);
        const checks=['全能模式蒙层与计时','排队/生成SVG','轮询保留动画节点','完成状态无任务文本','4种桌面视口固定结果区','配方滚动不影响结果区','历史分页无纵向滚动','全屏覆盖视口','滚轮及按钮缩放','鼠标拖动平移','方向键循环与切图重置','Esc退出与Enter打开','贝塞尔过渡','减少动画偏好','iframe顶层全屏'];
        fs.writeFileSync(path.join(out,'report.json'),JSON.stringify({passed:true,checks,layouts,pageErrors:errors,paidRequests:0},null,2));
        console.log('PASS: '+checks.length+' 项结果区与全屏交互检查，付费生成0次');
    }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
