/* 验证八类预置、自动归类、重复分类保留及各尺寸完整可见，不调用模型。 */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');

(async()=>{
    const out=path.resolve('本地资料/测试记录/创意设计-20261031');
    const base=process.env.CREATIVE_POLL_TEST_BASE_URL||'http://127.0.0.1:18766';
    const categories=['product','feature','detail','dimensions','interaction','accessory','spec','style'];
    const labels=['产品主体','功能展示','材质细节','尺寸结构','互动场景','配件包装','参数说明','风格参考'];
    const picture=fs.readFileSync(path.join(out,'hammock-reference.png'));
    const browser=await chromium.launch({channel:'chrome',headless:true});
    const context=await browser.newContext({viewport:{width:1780,height:974}}),page=await context.newPage();
    const errors=[],sizes=[];let uploads=0;
    let project={id:'creative_preset_fixture',revision:1,status:'draft',brief:{name:'八类预置测试',description:'不调用模型',mode:'fast',scope:'main_premium',category:'general',main:1,sub:6,aplus:5},materials:[],route:{provider_id:'fixture',model:'fixture-image',resolution:'2k',quality:'auto'},slots:[],strategy:'',plan_source:''};
    const caps={providers:[{id:'fixture',name:'测试平台'}],models:[{provider_id:'fixture',model:'fixture-image'}],routes:{standard:{provider_id:'fixture',model:'fixture-image'}},vision_analysis:{enabled:false}};
    await page.addInitScript(()=>{localStorage.setItem('studio_theme','dark');localStorage.setItem('studio_creative_v1:account:preset-test',JSON.stringify({id:'creative_preset_fixture',dirty:false}));});
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/assets/input/preset-*',route=>route.fulfill({contentType:'image/png',body:picture}));
    await page.route('**/api/**',async route=>{
        const req=route.request(),pathname=new URL(req.url()).pathname;
        if(pathname==='/api/account/me')return route.fulfill({json:{account:{id:'preset-test',account_id:'preset-test',is_admin:true}}});
        if(pathname.endsWith('/capabilities'))return route.fulfill({json:caps});
        if(pathname==='/api/ecommerce/creative/projects/creative_preset_fixture'){
            if(req.method()==='PUT'){const body=req.postDataJSON();project={...project,brief:body.brief,materials:body.materials,route:body.route,revision:project.revision+1};}
            return route.fulfill({json:project});
        }
        if(pathname==='/api/ai/upload')return route.fulfill({json:{files:[{url:`/assets/input/preset-${++uploads}.png`,name:`preset-${uploads}.png`,kind:'image'}]}});
        if(pathname==='/api/ecommerce/tasks')return route.fulfill({json:{tasks:[]}});
        if(pathname==='/api/preferences')return route.fulfill({json:{values:{}}});
        if(pathname==='/api/auth/status')return route.fulfill({json:{authenticated:true}});
        if(pathname==='/api/canvas-preview/settings')return route.fulfill({json:{mode:'detailed'}});
        if(/\/(generate|plan)$/.test(pathname))throw new Error('预置槽位测试不得调用生成');
        return route.fulfill({json:{}});
    });
    async function checkSize(width,height,filled){
        await page.setViewportSize({width,height});await page.locator('#cdReferenceDock').scrollIntoViewIfNeeded();
        const geometry=await page.evaluate(()=>{
            const dock=document.querySelector('#cdReferenceDock'),grid=document.querySelector('#cdDockSlots'),panel=dock.getBoundingClientRect(),footer=document.querySelector('.cd-footer').getBoundingClientRect();
            return {count:grid.children.length,scrolls:grid.scrollWidth>grid.clientWidth+1,
                clipped:Array.from(grid.children).filter(node=>{const r=node.getBoundingClientRect();return r.left<panel.left-1||r.right>panel.right+1||r.top<0||r.bottom>Math.min(panel.bottom,footer.top,innerHeight)+1;}).map(node=>node.dataset.dockPreset),
                columns:getComputedStyle(grid).gridTemplateColumns.split(' ').length,pageOverflow:document.documentElement.scrollWidth>innerWidth};
        });
        assert.equal(geometry.count,8);assert.equal(geometry.scrolls,false,`${width} 不应横向滚动`);assert.deepEqual(geometry.clipped,[],`${width} 槽位需完整可见`);assert.equal(geometry.pageOverflow,false);
        assert.ok([4,8].includes(geometry.columns));sizes.push({width,height,filled,...geometry});
    }
    try{
        await page.goto(base+'/static/ecommerce.html');await page.locator('[data-operation=creative_design]').click();await page.waitForFunction(()=>window.EcommerceCreative?.state.loaded);
        const dock=page.locator('#cdReferenceDock');
        assert.deepEqual(await dock.locator('.cd-reference-type').allTextContents(),labels);
        for(const [width,height] of [[1780,974],[1500,960],[1280,800],[1024,768],[960,640],[740,900],[640,800]])await checkSize(width,height,false);
        await page.setViewportSize({width:1500,height:960});await dock.scrollIntoViewIfNeeded();
        for(const category of categories){
            const chooser=page.waitForEvent('filechooser');await dock.locator(`[data-dock-preset=${category}] [data-cd-action=dock-upload]`).click();await(await chooser).setFiles({name:`${category}.png`,mimeType:'image/png',buffer:picture});
            await page.waitForFunction(count=>window.EcommerceCreative.state.project.materials.length===count&&!window.EcommerceCreative.state.busy,categories.indexOf(category)+1);
        }
        assert.deepEqual(await page.evaluate(()=>window.EcommerceCreative.state.project.materials.map(item=>item.category)),categories);
        assert.equal(await dock.locator('[data-dock-id]').count(),8);
        for(const [width,height] of [[1780,974],[1500,960],[1280,800],[1024,768],[960,640],[740,900],[640,800]])await checkSize(width,height,true);
        await page.setViewportSize({width:1500,height:960});await dock.scrollIntoViewIfNeeded();
        const original=await page.evaluate(()=>window.EcommerceCreative.state.project.materials.find(item=>item.category==='product').id);
        await dock.locator('[data-dock-preset=product]').hover();const replacement=page.waitForEvent('filechooser');await dock.locator('[data-dock-preset=product] [data-cd-action=dock-replace]').click();await(await replacement).setFiles({name:'replacement.png',mimeType:'image/png',buffer:picture});
        await page.waitForFunction(()=>!window.EcommerceCreative.state.busy&&window.EcommerceCreative.state.project.materials[0].name==='preset-9.png');
        assert.equal(await page.evaluate(()=>window.EcommerceCreative.state.project.materials.length),8);assert.equal(await page.evaluate(()=>window.EcommerceCreative.state.project.materials[0].id),original);
        await dock.locator('[data-dock-preset=feature] [data-cd-action=remove-material]').click();await page.waitForFunction(()=>window.EcommerceCreative.state.project.materials.length===7&&!window.EcommerceCreative.state.busy);
        assert.equal(await dock.locator('[data-dock-preset=feature].cd-reference-add').count(),1);assert.equal(await dock.locator('[data-dock-preset]').count(),8);
        const duplicate=page.waitForEvent('filechooser');await dock.locator('.cd-section-title [data-cd-action=dock-upload]').click();await(await duplicate).setFiles({name:'duplicate.png',mimeType:'image/png',buffer:picture});await page.waitForFunction(()=>window.EcommerceCreative.state.project.materials.length===8&&!window.EcommerceCreative.state.busy);
        assert.equal(await dock.locator('[data-dock-material=product] option').count(),2);
        await dock.locator('[data-dock-material=product]').selectOption(original);assert.equal(await dock.locator('[data-dock-preset=product]').getAttribute('data-dock-id'),original);
        await checkSize(960,640,true);await page.setViewportSize({width:1500,height:960});
        await page.locator('#creativeDesignWorkspace [data-cd-action=save]').click();await page.waitForFunction(()=>!window.EcommerceCreative.state.dirty&&!window.EcommerceCreative.state.busy);
        await page.screenshot({path:path.join(out,'creative-reference-presets.png')});
        await page.reload();await page.waitForFunction(()=>window.EcommerceCreative?.state.loaded);assert.equal(await page.evaluate(()=>window.EcommerceCreative.state.project.materials.length),8);assert.equal(await dock.locator('[data-dock-material=product] option').count(),2);
        assert.deepEqual(errors,[]);fs.writeFileSync(path.join(out,'reference-presets-ui-check.json'),JSON.stringify({status:'passed',categories:labels,geometry:sizes,full_capacity_replacement:true,duplicate_category_preserved:true,page_errors:errors},null,2));
        console.log('reference presets passed: eight fixed categories, automatic upload roles, complete 8/4-column layouts, full-capacity replacement and duplicate-category preservation');
    }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
