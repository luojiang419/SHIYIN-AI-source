/* 受控轮询场景：不调用模型，验证节点、图片请求与交互状态在刷新时稳定。 */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');

(async()=>{
    const output=path.resolve(process.env.CREATIVE_TEST_OUTPUT||'本地资料/测试记录/创意设计-20261031');
    const base=process.env.CREATIVE_POLL_TEST_BASE_URL||'http://127.0.0.1:18766';
    fs.mkdirSync(output,{recursive:true});
    const browser=await chromium.launch({channel:'chrome',headless:true});
    const context=await browser.newContext({viewport:{width:1780,height:974}});
    const page=await context.newPage(),errors=[],imageRequests=[];
    let reads=0,completedSecond=false;
    const caps={providers:[{id:'fixture',name:'受控测试平台'}],models:[{provider_id:'fixture',model:'fixture-image'}],routes:{standard:{provider_id:'fixture',model:'fixture-image'}},vision_analysis:{enabled:false}};
    const version=(id,url)=>({id,url,created_at:1793400000});
    const project={id:'creative_poll_fixture',revision:1,status:'running',brief:{name:'轮询稳定性测试',description:'不调用图片接口',mode:'fast',scope:'main_premium',market:'美国',language:'English',category:'general',density:'medium',scene:'original',ethnicity:'跟随目标市场',main:1,sub:6,aplus:5},materials:[],route:{provider_id:'fixture',model:'fixture-image',resolution:'2k',quality:'auto'},plan_source:'assistant',strategy:'测试生成期间的结果卡片稳定性',slots:Array.from({length:12},(_,i)=>({id:`slot_${i+1}`,title:`测试图位 ${i+1}`,kind:i<7?'sub':'aplus',aspect_ratio:'1:1',prompt:'保留已生成结果，等待其他图位完成。',requirement:'',material_ids:[],status:i===0?'succeeded':i===1?'running':'queued',error:'',versions:i===0?[version('old','/__fixture/old.svg'),version('latest','/__fixture/latest.svg')]:[]}))};
    page.on('pageerror',error=>errors.push(error.message));
    await page.addInitScript(()=>{
        localStorage.setItem('studio_theme','dark');
        localStorage.setItem('studio_creative_v1:account:poll-test',JSON.stringify({id:'creative_poll_fixture',dirty:false}));
    });
    await page.route('**/__fixture/**',async route=>{
        imageRequests.push(new URL(route.request().url()).pathname);
        await route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><rect width="320" height="320" fill="#c3ad87"/><circle cx="160" cy="160" r="90" fill="#78684e"/></svg>'});
    });
    await page.route('**/api/**',async route=>{
        const request=route.request(),url=new URL(request.url());
        if(url.pathname==='/api/account/me')return route.fulfill({json:{account:{id:'poll-test',account_id:'poll-test',is_admin:true}}});
        if(url.pathname.endsWith('/capabilities'))return route.fulfill({json:caps});
        if(url.pathname==='/api/ecommerce/creative/projects/creative_poll_fixture'){
            const data=JSON.parse(JSON.stringify(project));data.revision=++reads;
            if(completedSecond){data.slots[1].status='succeeded';data.slots[1].versions=[version('second','/__fixture/second.svg')];}
            return route.fulfill({json:data});
        }
        if(url.pathname==='/api/ecommerce/tasks')return route.fulfill({json:{tasks:[]}});
        if(url.pathname==='/api/preferences')return route.fulfill({json:{values:{}}});
        if(url.pathname==='/api/auth/status')return route.fulfill({json:{authenticated:true}});
        if(/\/creative\/.*\/(generate|plan)$/.test(url.pathname))throw new Error('稳定性回归不得提交生成或构思');
        return route.fulfill({json:{}});
    });
    try{
        await page.goto(base+'/static/ecommerce.html');
        await page.locator('[data-operation=creative_design]').click();
        await page.waitForFunction(()=>window.EcommerceCreative?.state.loaded);
        const toolbar=await page.locator('.cd-workspace-toolbar').evaluate(node=>{
            const buttons=Array.from(node.querySelectorAll('button')).filter(button=>!button.hidden);
            return {count:buttons.length,rows:new Set(buttons.map(button=>Math.round(button.getBoundingClientRect().top))).size,height:node.getBoundingClientRect().height};
        });
        assert.equal(toolbar.count,11);assert.equal(toolbar.rows,1);assert.ok(toolbar.height<=44);
        await page.locator('#cdStrategyBox').click();
        assert.ok((await page.locator('dialog.cd-dialog[open]').textContent()).includes('测试生成期间的结果卡片稳定性'));
        await page.keyboard.press('Escape');
        const first=page.locator('[data-slot=slot_1]');
        await first.locator('[data-slot-version]').selectOption('0');
        await first.locator('img').evaluate(img=>img.decode());
        await first.locator('details').evaluate(node=>node.open=true);
        await first.locator('[data-slot-version]').focus();
        await page.evaluate(()=>{
            const card=document.querySelector('[data-slot=slot_1]');
            window.__stableCreative={card,img:card.querySelector('img'),select:card.querySelector('[data-slot-version]'),second:document.querySelector('[data-slot=slot_2]'),stage:document.querySelector('[data-slot=slot_2] .cd-slot-image'),removedCards:0,removedImages:0};
            document.querySelector('#cdDesignPane').scrollTop=140;
            window.__stableCreative.scrollTop=document.querySelector('#cdDesignPane').scrollTop;
            window.__stableCreative.observer=new MutationObserver(records=>{
                for(const record of records)for(const node of record.removedNodes){
                    if(node.nodeType!==Node.ELEMENT_NODE)continue;
                    if(node.matches('.cd-slot'))window.__stableCreative.removedCards++;
                    if(node.matches('img'))window.__stableCreative.removedImages++;
                    window.__stableCreative.removedImages+=node.querySelectorAll('img').length;
                }
            });
            window.__stableCreative.observer.observe(document.querySelector('#cdSlots'),{childList:true,subtree:true});
        });
        const initialReads=reads,initialImages=imageRequests.length;
        await page.waitForFunction(before=>window.EcommerceCreative.state.project.revision>=before+3,initialReads,{timeout:12000});
        const stable=await page.evaluate(()=>{
            const s=window.__stableCreative;
            return {card:s.card===document.querySelector('[data-slot=slot_1]'),image:s.img===document.querySelector('[data-slot=slot_1] img'),select:s.select===document.querySelector('[data-slot=slot_1] [data-slot-version]'),focus:document.activeElement===s.select,version:s.select.value,details:s.card.querySelector('details').open,scroll:document.querySelector('#cdDesignPane').scrollTop===s.scrollTop,removedCards:s.removedCards,removedImages:s.removedImages,animation:getComputedStyle(s.card).animationName};
        });
        assert.deepEqual(stable,{card:true,image:true,select:true,focus:true,version:'0',details:true,scroll:true,removedCards:0,removedImages:0,animation:'none'});
        assert.equal(imageRequests.length,initialImages,'无变化轮询不应再次加载图片');
        completedSecond=true;
        await page.waitForFunction(()=>document.querySelector('[data-slot=slot_2] img'));
        await page.locator('[data-slot=slot_2] img').evaluate(img=>img.decode());
        const changed=await page.evaluate(()=>{
            const s=window.__stableCreative;
            return {first:s.card===document.querySelector('[data-slot=slot_1]'),firstImage:s.img===document.querySelector('[data-slot=slot_1] img'),second:s.second===document.querySelector('[data-slot=slot_2]'),stage:s.stage===document.querySelector('[data-slot=slot_2] .cd-slot-image'),focused:document.activeElement===s.select,version:s.select.value,details:s.card.querySelector('details').open,badge:document.querySelector('[data-slot=slot_2] .cd-badge').textContent,removedCards:s.removedCards};
        });
        assert.deepEqual(changed,{first:true,firstImage:true,second:true,stage:true,focused:true,version:'0',details:true,badge:'已完成 · 1:1',removedCards:0});
        assert.equal(imageRequests.filter(url=>url==='/__fixture/second.svg').length,1);
        assert.deepEqual(errors,[]);
        await page.screenshot({path:path.join(output,'creative-polling-stable.png')});
        fs.writeFileSync(path.join(output,'polling-ui-check.json'),JSON.stringify({status:'passed',unchanged_polls:3,stable,changed,image_requests:imageRequests,page_errors:errors},null,2));
        console.log('creative polling passed: stable card/image/control nodes, zero reloads on unchanged polls, preserved focus/version/details/scroll, targeted completion update');
    }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
