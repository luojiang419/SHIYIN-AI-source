// 正式页面，隔离API响应；覆盖旧状态恢复、历史加载、切换与实际提交快照。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

(async () => {
    const browser = await chromium.launch({headless:true, channel:'chrome'});
    const submitted = [], errors = [];
    const refs = [{url:'/assets/model.png',role:'subject',reference_type:'subject',reference_id:'ref_subject'},
        {url:'/assets/product.png',role:'upper_garment',reference_type:'upper_garment',reference_id:'ref_product'}];
    const contaminated = {generation_style:'standard_product',prompt_policy:'lookbook',lookbook_mode:'story-campaign',
        lookbook_plan:'3x3 old story',lookbook_shot_cards:[{old:true}],search_context:'old',instruction:''};
    const historical = {id:'old-lookbook',operation:'universal',status:'succeeded',inputs:refs,options:contaminated,
        provider_id:'test',model:'test-image',parameters:{count:1,resolution:'2k',quality:'high',aspect_ratio:'2:3'},result:{images:['/assets/result.png']}};
    const clean = options => {
        assert.ok(['standard_product','lookbook'].includes(options.generation_style));
        assert.equal(options.prompt_policy,undefined);
        assert.ok(!Object.keys(options).some(k=>k.startsWith('lookbook_')));
        assert.equal(options.search_context,undefined);
    };
    try {
        const page = await browser.newPage({viewport:{width:1440,height:980}});
        page.on('pageerror',e=>errors.push(e.message));
        await page.route('http://mode-isolation.test/**', async route => {
            const url = new URL(route.request().url());
            if(url.pathname === '/api/account/me') return route.fulfill({json:{account:{id:'isolation'}}});
            if(url.pathname === '/api/ecommerce/capabilities') return route.fulfill({json:{models:[{provider_id:'test',model:'test-image',max_reference_images:20}],providers:[{id:'test',name:'test'}],vision_analysis:{enabled:true},reference_slot_types:[]}});
            if(url.pathname === '/api/ecommerce/analyze') return route.fulfill({json:{status:'not_required'}});
            if(url.pathname === '/api/ecommerce/tasks' && route.request().method() === 'POST') {
                const payload = route.request().postDataJSON();submitted.push(payload);
                return route.fulfill({json:{...historical,...payload,id:`new-${submitted.length}`,status:'succeeded'}});
            }
            if(url.pathname === '/api/ecommerce/tasks') return route.fulfill({json:{tasks:[]}});
            if(url.pathname.startsWith('/api/ecommerce/tasks/')) return route.fulfill({json:historical});
            if(url.pathname.startsWith('/api/')) return route.fulfill({json:{}});
            if(url.pathname.startsWith('/assets/')) return route.fulfill({path:path.resolve('static/images/logo.png')});
            if(url.pathname.startsWith('/static/')) {
                const file = path.resolve('static',decodeURIComponent(url.pathname.slice(8)));
                if(fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({path:file});
            }
            return route.fulfill({status:404});
        });
        await page.goto('http://mode-isolation.test/static/ecommerce.html');
        const ready = () => page.waitForFunction(()=>window.EcommerceStudio && !EcommerceStudio.state.initializing && EcommerceStudio.state.capabilities);
        await ready();
        // 模拟升级前已持久化的污染状态；刷新后必须自动迁移。
        await page.evaluate(({refs,contaminated})=>{
            const api=EcommerceStudio,s=api.state;
            s.operation='universal';s.options.universal=contaminated;
            s.inputs=Object.fromEntries(refs.map((r,i)=>[r.reference_id,{...r,order:i}]));
            s.providerId='test';s.model='test-image';s.count=1;s.resolution='2k';
            api.persistSettings();
        },{refs,contaminated});
        await page.reload();await ready();
        clean(await page.evaluate(()=>EcommerceStudio.state.options.universal));
        await page.evaluate(()=>EcommerceStudio.loadTask('old-lookbook'));
        clean(await page.evaluate(()=>EcommerceStudio.state.options.universal));
        // 20次选择，交替污染旧参数，确保实际网络提交始终使用当前风格。
        for(let i=0;i<20;i++) {
            const style=i%2 ? 'standard_product':'lookbook';
            await page.evaluate(contaminated=>Object.assign(EcommerceStudio.state.options.universal,contaminated),contaminated);
            await page.locator('[data-open-generation-style]').click();
            await page.locator(`[data-generation-style="${style}"]`).click();
            await page.locator('.ec-generation-style-dialog').waitFor({state:'detached'});
            await page.evaluate(()=>EcommerceStudio.createTask());
            assert.equal(submitted.length,i+1,await page.locator('#formError').textContent().catch(()=>''));
            clean(submitted[i].options);assert.equal(submitted[i].options.generation_style,style);
            if(i%5===4) {await page.reload();await ready();clean(await page.evaluate(()=>EcommerceStudio.ecommerceTaskPayload().options));}
        }
        // 开始分析后切换风格，已提交任务必须使用点击时的快照。
        let releaseAnalysis, enteredAnalysis;
        const entered=new Promise(resolve=>enteredAnalysis=resolve);
        await page.route('**/api/ecommerce/analyze', async route=>{
            enteredAnalysis();await new Promise(resolve=>releaseAnalysis=resolve);
            return route.fulfill({json:{status:'not_required'}});
        });
        await page.evaluate(()=>{EcommerceStudio.state.options.universal.generation_style='standard_product';window.pendingGeneration=EcommerceStudio.createTask();});
        await entered;
        await page.evaluate(()=>EcommerceStudio.state.options.universal.generation_style='lookbook');
        releaseAnalysis();await page.evaluate(()=>window.pendingGeneration);
        assert.equal(submitted.at(-1).options.generation_style,'standard_product');
        assert.deepEqual(errors,[]);
        fs.mkdirSync('输出/全能模式链路隔离-20261021',{recursive:true});
        await page.screenshot({path:'输出/全能模式链路隔离-20261021/ui.png'});
        const report={status:'passed',submissions:submitted.length,checks:['污染设置刷新迁移','历史任务恢复','20次风格切换并网络提交','4次刷新','分析期间风格变化保持提交快照'],errors};
        fs.writeFileSync('输出/全能模式链路隔离-20261021/ui-verification.json',JSON.stringify(report,null,2));
        console.log(JSON.stringify(report));
    } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
