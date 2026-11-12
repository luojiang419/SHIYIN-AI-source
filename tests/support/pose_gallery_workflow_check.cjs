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
        if(process.argv.includes('--installed')){
            const {execFileSync}=require('node:child_process');
            const command=execFileSync('powershell.exe',['-NoProfile','-Command',"(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'canvas-backend.exe' -and $_.ExecutablePath -like 'D:\\Program Files\\SHIYIN AI\\*' -and $_.CommandLine -match '--port 3000' } | Select-Object -First 1).CommandLine"],{encoding:'utf8'});
            const token=command.match(/--desktop-token\s+([^\s"]+)/)?.[1];assert(token,'未找到安装版凭据');
            try{await context.request.get(base+'/api/auth/bootstrap',{params:{token},maxRedirects:0,timeout:15000});}
            catch{throw new Error('安装版桌面认证暂未响应，请检查安装服务健康状态后重试');}
        }else{
            const login=await context.request.post(base+'/api/account/login',{data:{account:'workflowvalidation',password:'LocalWorkflowValidation2026!'}});
            assert.equal(login.status(),200);
        }
        const account=(await (await context.request.get(base+'/api/account/me')).json()).account;
        const id=account.account_id||account.id;
        const providers=(await (await context.request.get(base+'/api/runtime/providers')).json()).providers;
        const provider=providers.find(p=>p.id==='local-qwen-image');
        let resumedTask;
        if(resume){
            const tasks=(await (await context.request.get(base+'/api/online-image-tasks?limit=200')).json()).tasks;
            resumedTask=tasks.find(t=>t.status==='succeeded'&&t.request?.prompt_context?.source==='pose-gallery-workbench'&&(!process.env.WORKFLOW_TEST_MODEL||t.request.model===process.env.WORKFLOW_TEST_MODEL));
            assert(resumedTask,'没有可恢复的成功工作流任务');
        }
        const model=resumedTask?.request.model||process.env.WORKFLOW_TEST_MODEL||provider.image_models.find(m=>m.startsWith('workflow:custom-417'));
        const modelDetails=provider.image_model_details.find(m=>m.id===model);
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
        if(resumedTask){
            await page.evaluate(({id,t})=>{
                const request=t.request,r=t.result,refs=request.reference_images||[];
                const item=index=>refs[index]?{id:'resumed-'+index,name:refs[index].name||'参考',url:refs[index].url,thumb:refs[index].url}:null;
                const [width,height]=request.size.split('x').map(Number);
                const result={id:t.id+'-0',url:r.images[0],model:r.model,provider:r.provider_name||r.provider_id};
                localStorage.setItem('shiyin-role-studio-v1:'+id,JSON.stringify({
                    provider:request.provider_id,model:request.model,parameters:{...request.generation_parameters,n:request.n},
                    ratio:'custom',width,height,recipe:{portrait:item(0),costume:item(1),pose:item(2),extraImages:[]},
                    task:{id:t.id,status:t.status},history:[result],result}));
            },{id,t:resumedTask});
        }
        if(!resume){
            const poseCatalog=process.argv.includes('--full-recipe')?await (await context.request.get(base+'/api/pose-gallery/catalog/pose')).json():[];
            const pose=poseCatalog.find(p=>p.id==='full_single_P015_front')||poseCatalog[0];
            await page.evaluate(({id,model,advanced,pose,full})=>{
                const file=(url,name)=>({id:name,name,url,thumb:url});
                const root='/static/assets/pose-gallery/library/img/';
                const state={recipe:{portrait:file(root+'portrait/f71f980dde3.webp','人物'),costume:full?file(root+'costume/SPR-0001.webp','服装'):null,pose:pose?file('/api/pose-gallery/files/'+pose.原图,'姿势'):null,extraImages:[]},
                    provider:'local-qwen-image',model,parameters:{steps:8,seed:42,cfg:1,...(advanced?{advanced:{upscale:{steps:1}}}:{})},ratio:'custom',width:512,height:512,resolution:'1k',
                    instruction:'一位成年女性站在米色摄影棚中，穿着完整的蓝色长袖外套与白色长裤，自然全身人像，保持参考人物的脸型和发型，无文字。',
                    task:null,history:[],result:null};
                localStorage.setItem('shiyin-role-studio-v1:'+id,JSON.stringify(state));
            },{id,model,advanced:!!modelDetails.metadata.parameters.advanced?.properties?.upscale,pose,full:process.argv.includes('--full-recipe')});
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
            const works=await (await context.request.get(base+'/api/works?media_type=image&limit=200',{timeout:180000})).json();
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
        const report={live,resume,installed:process.argv.includes('--installed'),model,workflowOptions:options,taskId,posts:submitted.length,pageErrors:errors,result:state.result,
            parameters:state.parameters,worksVerified:live};
        fs.writeFileSync(path.join(output,live?'live-report.json':'controls-report.json'),JSON.stringify(report,null,2));
        if(process.argv.includes('--installed'))fs.writeFileSync(path.join(output,'installed-generation.json'),JSON.stringify(report,null,2));
        if(live){const name=model.replace(/[^a-zA-Z0-9_-]/g,'_');fs.writeFileSync(path.join(output,'live-'+name+'.json'),JSON.stringify(report,null,2));fs.copyFileSync(path.join(output,'live-generated.png'),path.join(output,'live-'+name+'.png'));}
        console.log(JSON.stringify({live,resume,model,taskId,posts:submitted.length,pageErrors:errors,result:state.result?.url}));
    }finally{await browser.close();}
})().catch(e=>{console.error(String(e.message||e).replace(/cookie:[^\r\n]+/gi,'cookie: [redacted]').replace(/token=[^&\s]+/gi,'token=[redacted]').replace(/authorization:[^\r\n]+/gi,'authorization: [redacted]'));process.exitCode=1;});
