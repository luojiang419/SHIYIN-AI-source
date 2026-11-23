/* 受控全屏浏览回归，不调用图片或助手接口。 */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');

(async()=>{
    const out=path.resolve('本地资料/测试记录/创意设计-20261031');fs.mkdirSync(out,{recursive:true});
    const base=process.env.CREATIVE_POLL_TEST_BASE_URL||'http://127.0.0.1:18766';
    const browser=await chromium.launch({channel:'chrome',headless:true});
    const context=await browser.newContext({viewport:{width:1500,height:960},acceptDownloads:true});
    const page=await context.newPage(),errors=[],favorites=[],generated=[],themeChecks=[];
    let mode='detailed',metadataWrites=0;
    const url='/assets/output/preview-shared.svg',other='/assets/output/preview-other.svg';
    const brief={name:'全屏测试',description:'不调用模型',mode:'fast',scope:'main',market:'美国',language:'English',category:'general',density:'medium',scene:'original',main:1,sub:6,aplus:0};
    const project={id:'creative_preview_fixture',revision:1,status:'completed',brief,materials:[],route:{provider_id:'fixture',model:'current-model',resolution:'2k',quality:'auto'},plan_source:'assistant',slots:[
        {id:'slot_1',title:'第一图',kind:'main',aspect_ratio:'1:1',prompt:'当前方案一',requirement:'',material_ids:[],status:'succeeded',versions:[{id:'v0',url:'/assets/output/preview-old.svg',task_id:'old-task',prompt:'历史提示词',created_at:1793400000},{id:'v1',url,task_id:'first-task',prompt:'保存提示词一',created_at:1793400001}]},
        {id:'slot_2',title:'第二图',kind:'sub',aspect_ratio:'1:1',prompt:'当前方案二',requirement:'',material_ids:[],status:'succeeded',versions:[{id:'v2',url,task_id:'second-task',prompt:'保存提示词二',created_at:1793400002}]},
        {id:'slot_3',title:'第三图',kind:'sub',aspect_ratio:'2:1',prompt:'当前方案三',requirement:'',material_ids:[],status:'succeeded',versions:[{id:'v3',url:other,task_id:'third-task',prompt:'保存提示词三',created_at:1793400003}]},
        {id:'slot_4',title:'未完成图',kind:'sub',aspect_ratio:'1:1',prompt:'待生成',material_ids:[],status:'failed',versions:[],error:'受控测试中的失败图位'}]};
    const caps={providers:[{id:'fixture',name:'测试平台'}],models:[{provider_id:'fixture',model:'current-model'}],routes:{standard:{provider_id:'fixture',model:'current-model'}},vision_analysis:{enabled:false}};
    page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(()=>{
        localStorage.setItem('studio_theme','dark');localStorage.setItem('studio_creative_v1:account:preview-test',JSON.stringify({id:'creative_preview_fixture',dirty:false}));
        Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>window.__previewCopied=text,write:async()=>{window.__previewImageCopied=true;}}});
    });
    await page.route('**/assets/output/preview-*.svg',route=>route.fulfill({contentType:'image/svg+xml',body:`<svg xmlns="http://www.w3.org/2000/svg" width="${route.request().url().includes('other')?640:320}" height="320"><rect width="100%" height="100%" fill="#c2a67f"/><circle cx="160" cy="160" r="80" fill="#69553a"/></svg>`}));
    await page.route('**/api/**',async route=>{
        const req=route.request(),pathname=new URL(req.url()).pathname;
        if(pathname==='/api/account/me')return route.fulfill({json:{account:{id:'preview-test',account_id:'preview-test',is_admin:true}}});
        if(pathname.endsWith('/capabilities'))return route.fulfill({json:caps});
        if(pathname==='/api/ecommerce/creative/projects/creative_preview_fixture')return route.fulfill({json:project});
        if(pathname==='/api/canvas-preview/settings'){
            if(req.method()==='PUT')mode=req.postDataJSON().mode;
            return route.fulfill({json:{mode,account_scope:'preview-test',prompt_records:true}});
        }
        if(pathname==='/api/canvas-preview/favorites'){
            if(req.method()==='POST'){const body=req.postDataJSON();favorites.push(body);return route.fulfill({json:{item:{...body,id:'favorite',favorite_key:body.source_key}}});}
            return route.fulfill({json:{items:[]}});
        }
        if(pathname==='/api/canvas-preview/metadata'){
            if(req.method()==='POST')metadataWrites++;
            return route.fulfill({json:{generation:null}});
        }
        if(pathname.startsWith('/api/ecommerce/tasks/')){
            const id=pathname.split('/').pop(),number=id==='second-task'?'二':id==='third-task'?'三':id==='old-task'?'历史':'一';
            if(id==='first-task')await new Promise(resolve=>setTimeout(resolve,100));
            return route.fulfill({json:{id,status:'succeeded',provider_id:'fixture',model:'model-'+id,inputs:[{url,role:'detail'}],generation_prompt:'实际提示词'+number,result:{model:'model-'+id,provider_id:'fixture',size:id==='third-task'?'640x320':'320x320',quality:'high',prompt_record_id:'record-'+id}}});
        }
        if(/\/creative\/.*\/generate$/.test(pathname)){generated.push(req.postDataJSON());return route.fulfill({status:409,json:{detail:'回归测试拦截重绘，未调用图片 API'}});}
        if(pathname==='/api/ecommerce/tasks')return route.fulfill({json:{tasks:[]}});
        if(pathname==='/api/preferences')return route.fulfill({json:{values:{}}});
        if(pathname==='/api/auth/status')return route.fulfill({json:{authenticated:true}});
        return route.fulfill({json:{}});
    });
    async function checkThemes(previewMode){
        for(const theme of ['dark','light','pure-white']){
            const result=await page.evaluate(theme=>{
                const classes=['studio-theme-dark','theme-dark','studio-theme-pure-white','theme-pure-white'];
                for(const node of [document.documentElement,document.body]){node.classList.remove(...classes);if(theme==='dark')node.classList.add('studio-theme-dark','theme-dark');if(theme==='pure-white')node.classList.add('studio-theme-pure-white','theme-pure-white');}
                document.documentElement.style.colorScheme=theme==='dark'?'dark':'light';
                const expected=value=>{const node=document.createElement('div');node.style.backgroundColor=value;document.body.appendChild(node);const color=getComputedStyle(node).backgroundColor;node.remove();return color;};
                const stage=getComputedStyle(document.querySelector('#outputPreview')).backgroundColor;
                const panel=getComputedStyle(document.querySelector('#outputPromptPanel')).backgroundColor;
                const legacy=document.createElement('div');legacy.className='shell';legacy.style.cssText='position:fixed;left:-10000px;top:0';
                legacy.innerHTML='<div class="canvas-preview-mark"></div><button class="secondary-btn"></button><div class="selection-hub"></div><div class="emoji-picker"></div><div class="llm-bubble assistant"></div><label class="ios-switch"><span class="ios-slider"></span></label>';
                document.body.appendChild(legacy);
                const surfaces=Array.from(legacy.querySelectorAll('.canvas-preview-mark,.secondary-btn,.selection-hub,.emoji-picker,.llm-bubble,.ios-slider')).map(node=>({name:node.className,color:getComputedStyle(node).backgroundColor}));legacy.remove();
                return {theme,stage,panel,expectedStage:expected('var(--ec-result-stage-bg)'),expectedPanel:expected('var(--ec-panel-raised)'),surfaces};
            },theme);
            assert.equal(result.stage,result.expectedStage,`${theme}/${previewMode} 图片背景必须使用当前主题`);
            if(previewMode==='detailed')assert.equal(result.panel,result.expectedPanel,`${theme} 详情背景必须使用当前主题`);
            for(const item of result.surfaces){
                const values=item.color.match(/[\d.]+/g)||[];const factor=item.color.startsWith('color(')?255:1;
                const [r,g,b]=values.map(Number).slice(0,3).map(value=>value*factor);
                assert.ok(!(b-r>=7&&b-g>=2),`${theme} 旧全局背景仍偏蓝：${item.name} ${item.color}`);
            }
            themeChecks.push({previewMode,...result});
            await page.screenshot({path:path.join(out,`creative-fullscreen-theme-${theme}-${previewMode}.png`)});
        }
        await page.evaluate(()=>{for(const node of [document.documentElement,document.body]){node.classList.remove('studio-theme-pure-white','theme-pure-white');node.classList.add('studio-theme-dark','theme-dark');}document.documentElement.style.colorScheme='dark';});
    }
    try{
        await page.goto(base+'/static/ecommerce.html');await page.locator('[data-operation=creative_design]').click();await page.waitForFunction(()=>window.EcommerceCreative?.state.loaded);
        await page.locator('[data-slot=slot_1] .cd-slot-image img').click();
        const viewer=page.locator('#outputLightbox');await viewer.waitFor({state:'visible'});
        await page.waitForFunction(()=>document.querySelector('#outputPromptText').textContent==='实际提示词一');
        assert.equal(await viewer.locator('#outputGroupNumber').textContent(),'1 / 3');
        assert.ok((await viewer.locator('#outputDetailParameters').textContent()).includes('model-first-task'));
        const stage=viewer.locator('#outputPreview'),image=viewer.locator('#outputLightboxImg');await image.evaluate(img=>img.decode());
        const box=await stage.boundingBox();await page.mouse.move(box.x+box.width*.4,box.y+box.height*.4);await page.mouse.wheel(0,-400);
        assert.notEqual(await viewer.locator('#creativePreviewZoom').textContent(),'100%');
        const before=await image.evaluate(img=>img.style.transform);
        await page.mouse.down();await page.mouse.move(box.x+box.width*.4+100,box.y+box.height*.4+50,{steps:5});await page.mouse.up();
        assert.notEqual(await image.evaluate(img=>img.style.transform),before);
        await viewer.locator('#creativePreviewFit').click();assert.equal(await viewer.locator('#creativePreviewZoom').textContent(),'100%');
        await page.keyboard.press('ArrowRight');await page.waitForFunction(()=>document.querySelector('#outputPromptText').textContent==='实际提示词二');
        assert.equal(await viewer.locator('#outputGroupNumber').textContent(),'2 / 3');assert.equal(await image.getAttribute('src'),url);
        assert.ok((await viewer.locator('#outputDetailParameters').textContent()).includes('model-second-task'));
        await viewer.locator('#outputCopyPromptBtn').click();assert.equal(await page.evaluate(()=>window.__previewCopied),'实际提示词二');
        await viewer.locator('#outputFavoriteBtn').click();await page.waitForFunction(()=>document.querySelector('#outputFavoriteBtn').getAttribute('aria-pressed')==='true');
        assert.equal(favorites.length,1);assert.ok(favorites[0].source_key.includes(':slot_2:'));assert.equal(favorites[0].generation.run.image_request.model,'model-second-task');
        assert.equal(favorites[0].generation.run.image_request.prompt,'实际提示词二');assert.equal(favorites[0].generation.run.image_request.reference_images.length,1);
        assert.equal(metadataWrites,0,'创意浏览不应以临时参数回写原图元信息');
        await checkThemes('detailed');
        await page.screenshot({path:path.join(out,'creative-fullscreen-detailed.png')});
        await page.keyboard.press('ArrowRight');await page.waitForFunction(()=>document.querySelector('#outputPromptText').textContent==='实际提示词三');
        assert.equal(await viewer.locator('#outputGroupNumber').textContent(),'3 / 3');
        await page.keyboard.press('ArrowRight');assert.equal(await viewer.locator('#outputGroupNumber').textContent(),'1 / 3');
        await page.keyboard.press('ArrowLeft');assert.equal(await viewer.locator('#outputGroupNumber').textContent(),'3 / 3');
        await page.keyboard.press('Escape');await viewer.waitFor({state:'hidden'});
        await page.locator('[data-slot=slot_1] [data-slot-version]').selectOption('0');await page.locator('[data-slot=slot_1] .cd-slot-image img').click();
        await page.waitForFunction(()=>document.querySelector('#outputPromptText').textContent==='实际提示词历史');assert.equal(await viewer.locator('#outputRerunBtn').isDisabled(),true);
        assert.ok((await viewer.locator('#outputDetailStatus').textContent()).includes('历史版本'));
        await viewer.locator('#outputFavoritesOpen').click();await page.keyboard.press('Escape');assert.equal(await viewer.isVisible(),true);
        await page.evaluate(()=>window.CanvasFullscreenPreview.saveMode('compact'));assert.equal(await viewer.getAttribute('data-preview-mode'),'compact');assert.equal(await viewer.locator('#outputPromptPanel').isVisible(),false);assert.equal(await viewer.locator('#outputCompactCopyPromptBtn').isVisible(),true);
        await checkThemes('compact');
        await page.screenshot({path:path.join(out,'creative-fullscreen-compact.png')});
        await page.evaluate(()=>window.CanvasFullscreenPreview.saveMode('detailed'));await page.setViewportSize({width:700,height:900});await page.screenshot({path:path.join(out,'creative-fullscreen-narrow.png')});
        assert.equal(await page.evaluate(()=>document.querySelector('#outputLightboxShell').getBoundingClientRect().right>innerWidth),false);
        await page.keyboard.press('Escape');await viewer.waitFor({state:'hidden'});await page.setViewportSize({width:1500,height:960});
        await page.locator('[data-slot=slot_2] .cd-slot-image img').click();await page.waitForFunction(()=>document.querySelector('#outputPromptText').textContent==='实际提示词二');await viewer.locator('#outputRerunBtn').click();
        await page.waitForFunction(()=>document.querySelector('#cdMessage').textContent.includes('回归测试拦截'));
        assert.equal(generated.length,1);assert.deepEqual(generated[0].slot_ids,['slot_2']);
        const creativeMetadataWrites=metadataWrites;
        const defaultBackfill=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/canvas-preview/metadata'&&response.request().method()==='POST');
        await page.evaluate(()=>window.CanvasFullscreenPreview.update({meta:{run:{prompt:'默认画布调用兼容性'}},prompt:'默认画布调用兼容性',url:'/assets/output/default.svg',sourceKey:'default-canvas-call',name:'默认调用',kind:'image',canRerun:false,downloadUrl:'/assets/output/default.svg'}));
        await defaultBackfill;assert.equal(metadataWrites,1,'未传只读标记的既有画布调用应继续执行原有元信息补写');
        assert.deepEqual(errors,[]);
        fs.writeFileSync(path.join(out,'fullscreen-ui-check.json'),JSON.stringify({status:'passed',zoom:true,pan:true,escape:true,cyclic_navigation:true,duplicate_url_metadata_isolated:true,historical_version:true,compact_and_detailed:true,favorite_metadata:true,rerun_targets_current_slot:true,creative_metadata_writes:creativeMetadataWrites,default_backfill_unchanged:true,theme_checks:themeChecks,page_errors:errors},null,2));
        console.log('creative fullscreen passed: zoom/pan/Esc/cyclic arrows, duplicate URL metadata, versions, favorites, modes, narrow layout and scoped rerun');
    }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
