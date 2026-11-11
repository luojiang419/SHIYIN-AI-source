// 默认隔离 API；--live 在独立验收账号中提交一次真实工作流任务，--resume 只查询。
const {chromium}=require('playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const base=process.env.WORKFLOW_TEST_BASE||'http://127.0.0.1:8978';
const output=path.resolve('本地资料/产出/验证输出/MiniMax工作流API-20261111');
const live=process.argv.includes('--live'),resume=process.argv.includes('--resume');
(async()=>{
    fs.mkdirSync(output,{recursive:true});
    const browser=await chromium.launch({headless:true});
    const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage();
    const errors=[],submitted=[];page.on('pageerror',e=>errors.push(e.message));
    let taskId;
    try{
        const login=await context.request.post(base+'/api/account/login',{data:{account:'workflowvalidation',password:'LocalWorkflowValidation2026!'}});
        assert.equal(login.status(),200);
        const account=(await (await context.request.get(base+'/api/account/me')).json()).account;
        const id=account.account_id||account.id;
        const providers=(await (await context.request.get(base+'/api/runtime/providers')).json()).providers;
        const provider=providers.find(p=>p.id==='local-qwen-image');
        const model=process.env.WORKFLOW_TEST_MODEL||provider.image_models.find(m=>m.startsWith('workflow:custom-417'));
        assert(model);assert(provider.image_model_details.find(m=>m.id===model)?.metadata.ready);
        if(!live){
            await page.route('**/api/online-image-tasks',async route=>{
                if(route.request().method()!=='POST')return route.continue();
                const request=route.request().postDataJSON();submitted.push(request);
                return route.fulfill({json:{id:'workflow-fixture',status:'succeeded',result:{images:['/static/assets/pose-gallery/library/img/portrait/f71f980dde3.webp'],model:request.model,provider_id:request.provider_id}}});
            });
            await page.route('**/api/online-image-tasks/workflow-fixture',route=>route.fulfill({json:{id:'workflow-fixture',status:'succeeded',result:{images:['/static/assets/pose-gallery/library/img/portrait/f71f980dde3.webp'],model,provider_id:provider.id}}}));
        }else page.on('request',r=>{if(r.method()==='POST'&&new URL(r.url()).pathname==='/api/online-image-tasks')submitted.push(r.postDataJSON());});
        await page.goto(base+'/static/asset-manager.html');
        if(!resume){
            await page.evaluate(({id,model})=>{
                const file=(url,name)=>({id:name,name,url,thumb:url});
                const root='/static/assets/pose-gallery/library/img/';
                const state={recipe:{portrait:file(root+'portrait/f71f980dde3.webp','人物'),costume:null,pose:null,extraImages:[]},
                    provider:'local-qwen-image',model,parameters:{steps:8,seed:42,cfg:1,advanced:{upscale:{steps:1}}},ratio:'custom',width:512,height:512,resolution:'1k',
                    instruction:'一位成年女性站在米色摄影棚中，穿着完整的蓝色长袖外套与白色长裤，自然全身人像，保持参考人物的脸型和发型，无文字。',
                    task:null,history:[],result:null};
                localStorage.setItem('shiyin-role-studio-v1:'+id,JSON.stringify(state));
            },{id,model});
        }
        await page.locator('#assetTabRoleStudio').click();
        await page.waitForFunction(()=>document.querySelector('[data-pg-param="steps"]'),null,{timeout:20000});
        assert.equal(await page.locator('[data-pg-field=model]').inputValue(),model);
        const options=await page.locator('[data-pg-field=model] option').allTextContents();
        assert(options.some(t=>t.includes('V9.1'))&&options.some(t=>t.includes('Qwen'))&&options.some(t=>t.includes('资源未就绪')));
        if(!live){
            await page.locator('[data-pg-field=model]').selectOption('workflow:moss-moody-minimal');
            assert(await page.locator('[data-pg=generate]').isDisabled());
            assert((await page.locator('.pg-message.error').allTextContents()).some(s=>s.includes('尚未就绪')));
            await page.locator('[data-pg-field=model]').selectOption(model);
            assert.equal(await page.locator('[data-pg-param=steps]').inputValue(),'');
            await page.locator('[data-pg-param=steps]').fill('8');
            await page.locator('[data-pg-param=seed]').fill('42');
            await page.locator('[data-pg-param=cfg]').fill('1.5');
            await page.locator('[data-pg-param=scheduler]').selectOption('beta');
            await page.locator('[data-pg-param=n]').fill('2');
        }
        if(!resume){
            await page.locator('[data-pg=generate]').click();
            await page.waitForFunction(()=>document.querySelector('.pg-output-panel')?.dataset.taskStatus==='succeeded'||document.querySelector('.pg-output-panel .pg-message.error'),null,{timeout:1200000});
        }else{
            await page.waitForFunction(()=>document.querySelector('.pg-result')||document.querySelector('.pg-output-panel .pg-message.error'),null,{timeout:1200000});
        }
        const failures=await page.locator('.pg-output-panel .pg-message.error').allTextContents();
        assert.equal(failures.length,0,failures.join('\n'));
        await page.locator('.pg-result').waitFor();
        const state=await page.evaluate(id=>JSON.parse(localStorage.getItem('shiyin-role-studio-v1:'+id)),id);
        taskId=state.task.id;
        if(!resume){assert.equal(submitted.length,1);assert.equal(submitted[0].model,model);assert.equal(submitted[0].generation_parameters.steps,8);}
        if(!live){assert.equal(submitted[0].n,2);assert.equal(submitted[0].generation_parameters.scheduler,'beta');}
        let task;
        if(live){
            task=await (await context.request.get(base+'/api/online-image-tasks/'+taskId)).json();assert.equal(task.status,'succeeded');
            assert.equal(task.result.model,model);
            const works=await (await context.request.get(base+'/api/works?media_type=image&limit=200')).json();
            assert(works.works.some(w=>w.url===state.result.url));
            const image=await context.request.get(base+state.result.url);assert.equal(image.status(),200);
            fs.writeFileSync(path.join(output,'live-generated.png'),await image.body());
        }
        await page.screenshot({path:path.join(output,live?'live-workflow.png':'model-controls.png')});
        await page.reload();await page.locator('#assetTabRoleStudio').click();await page.locator('.pg-result').waitFor();
        assert.equal(submitted.length,resume?0:1);
        await page.setViewportSize({width:390,height:844});
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        assert.deepEqual(errors,[]);
        const report={live,resume,model,workflowOptions:options,taskId,posts:submitted.length,pageErrors:errors,result:state.result,
            parameters:state.parameters,worksVerified:live};
        fs.writeFileSync(path.join(output,live?'live-report.json':'controls-report.json'),JSON.stringify(report,null,2));
        console.log(JSON.stringify({live,resume,model,taskId,posts:submitted.length,pageErrors:errors,result:state.result?.url}));
    }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
