// 显式执行一次安装版真实配置生成，并校验相同URL进入作品管理。会调用付费图片API。
const {chromium}=require('playwright');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
(async()=>{
    const base='http://127.0.0.1:3000';
    const outputAt=process.argv.indexOf('--output');
    const output=path.resolve(outputAt>=0?process.argv[outputAt+1]:'本地资料/产出/验证输出/角色合成工作台-20261102/live');fs.mkdirSync(output,{recursive:true});
    // 本机启动凭据仅在内存使用，不写文件、不打印、不进入截图或报告。
    const command=execFileSync('powershell.exe',['-NoProfile','-Command',"(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'canvas-backend.exe' -and $_.ExecutablePath -like 'D:\\Program Files\\SHIYIN AI\\*' -and $_.CommandLine -match '--port 3000' } | Select-Object -First 1).CommandLine"],{encoding:'utf8'});
    const token=command.match(/--desktop-token\s+([^\s"]+)/)?.[1];assert(token,'未找到预期本机运行进程');
    const browser=await chromium.launch({headless:true});
    const context=await browser.newContext({viewport:{width:1580,height:1050}}),page=await context.newPage(),errors=[],requests=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{if(r.method()==='POST'&&new URL(r.url()).pathname==='/api/online-image-tasks')requests.push(r.postDataJSON());});
    try{
        await context.request.get(base+'/api/auth/bootstrap',{params:{token}});
        const me=await context.request.get(base+'/api/account/me');assert.equal(me.status(),200);
        const identity=(await me.json()).account;
        const resume=process.argv.includes('--resume');let resumedTask=null;
        if(resume){
            const tasks=(await (await context.request.get(base+'/api/online-image-tasks?limit=200')).json()).tasks;
            resumedTask=tasks.find(t=>t.status==='succeeded'&&(t.request?.prompt_context||t.prompt_context)?.source==='pose-gallery-workbench');
            assert(resumedTask,'没有已完成的工作台任务可供复查');
        }
        await page.goto(base+'/static/asset-manager.html');
        if(resumedTask){
            await page.evaluate(({t,id})=>{
                const refs=t.request.reference_images,r=t.result;
                const h={id:t.id+'-0',url:r.images[0],provider:r.provider_name||r.provider_id,model:r.model};
                const item=i=>({id:'live-ref-'+i,url:refs[i].url,name:refs[i].name});
                localStorage.setItem('shiyin-role-studio-v1:'+id,JSON.stringify({recipe:{portrait:item(0),costume:item(1),pose:item(2),extraImages:[]},uploads:[],style:'realistic',provider:'',model:'',ratio:'3:4',resolution:'1k',instruction:'',task:{id:t.id,status:'succeeded'},history:[h],result:h}));
            },{t:resumedTask,id:identity.account_id||identity.id});
        }
        await page.locator('#assetTabRoleStudio').click();
        await page.waitForFunction(()=>document.querySelectorAll('[data-pg-library] .pg-card').length===48);
        if(!resume){
        await page.locator('[data-pg=clear]').click();
        await page.locator('[data-pg="select"][data-id="f71f980dde3"]').click();
        await page.locator('[data-pg-library] [data-role=costume]').click();
        await page.locator('[data-pg="select"][data-id="SPR-0001"]').click();
        await page.locator('[data-pg-library] [data-role=pose]').click();
        await page.locator('[data-pg-field=category]').selectOption('全身单人・标准系');
        await page.locator('[data-pg-field=angle]').selectOption('正面');
        await page.locator('[data-pg-field=query]').fill('full_single_P015_front');
        await page.locator('[data-pg="select"][data-id="full_single_P015_front"]').click();
        await page.locator('[data-pg-field=provider]').selectOption('');
        await page.locator('[data-pg-field=style]').selectOption('realistic');
        await page.locator('[data-pg-field=instruction]').fill('成年女性时尚全身穿搭照片。保持图1人物的面容与短发，完整穿着图2的针织上衣、外套、半身裙与鞋袜，按图3站立手扶腰。温暖米色摄影棚，柔和自然光，单人完整全身，双脚完整入画。');
        await page.screenshot({path:path.join(output,'before-generation.png')});
        const start=Date.now();
        await page.locator('[data-pg=generate]').click();
        await page.waitForFunction(()=>document.querySelector('.pg-output-panel')?.dataset.taskStatus==='succeeded'&&!document.querySelector('.pg-generation-overlay')||document.querySelector('.pg-message.error'),null,{timeout:600000});
        assert.equal(await page.locator('.pg-message.error').count(),0);
        assert.equal(requests.length,1);assert.equal(requests[0].n,1);assert.equal(requests[0].provider_id,'');
        }
        const start=Date.now();
        const imageUrl=await page.locator('.pg-result').getAttribute('src');
        const state=await page.evaluate(()=>JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k=>k.startsWith('shiyin-role-studio-v1:')))));
        const taskResponse=await context.request.get(base+'/api/online-image-tasks/'+state.task.id),task=await taskResponse.json();
        assert.equal(task.status,'succeeded');assert(task.result.images.includes(imageUrl));
        const works=await (await context.request.get(base+'/api/works?media_type=image&limit=200')).json();
        const work=works.works.find(w=>w.url===imageUrl);assert(work,'生成结果未出现在作品列表');
        const image=await context.request.get(base+imageUrl);assert.equal(image.status(),200);
        const bytes=await image.body(),file=path.join(output,'generated'+(path.extname(imageUrl.split('?')[0])||'.png'));fs.writeFileSync(file,bytes);
        await page.evaluate(()=>{document.documentElement.classList.add('theme-dark','studio-theme-dark');document.querySelectorAll('.pg-scroll').forEach(x=>x.scrollTop=0);});
        await page.screenshot({path:path.join(output,'installed-generated-dark.png')});
        if(process.argv.includes('--preview')){
            await page.locator('.pg-result').click();const viewer=page.locator('.pg-viewer[open]');await viewer.waitFor();
            await viewer.evaluate(async el=>Promise.all(el.getAnimations().map(a=>a.finished.catch(()=>{}))));
            await viewer.locator('[data-viewer-action=in]').click();await page.keyboard.press('ArrowRight');
            await page.screenshot({path:path.join(output,'installed-fullscreen.png')});
            await page.keyboard.press('Escape');await viewer.waitFor({state:'detached'});
        }
        await page.reload();await page.locator('#assetTabRoleStudio').click();await page.waitForSelector('.pg-result');
        assert.equal(await page.locator('.pg-result').getAttribute('src'),imageUrl);assert.equal(requests.length,resume?0:1);
        const worksPage=await context.newPage();await worksPage.goto(base+'/static/works.html');
        await worksPage.locator(`[data-work-id="${work.id}"]`).waitFor({timeout:60000});
        await worksPage.waitForFunction(id=>{const image=document.querySelector(`[data-work-id="${id}"] img`);return image?.complete&&image.naturalWidth>0;},work.id,{timeout:60000});
        await worksPage.screenshot({path:path.join(output,'works-page.png')});
        const served=[];
        for(const rel of ['js/asset-manager.js','css/pose-gallery.css','css/pose-gallery-viewer.css','css/canvas-generation-wait.css','vendor/js/pose-gallery-workbench.js','assets/pose-gallery/LICENSE']){
            const response=await context.request.get(base+'/static/'+rel);assert.equal(response.status(),200);
            const actual=crypto.createHash('sha256').update(await response.body()).digest('hex');
            const expected=crypto.createHash('sha256').update(fs.readFileSync(path.join('D:/Program Files/SHIYIN AI/app/web',rel))).digest('hex');
            assert.equal(actual,expected);served.push({path:rel,status:200,sha256:actual});
        }
        const html=await (await context.request.get(base+'/static/asset-manager.html')).text();assert(html.includes('poseGalleryHeaderActions'));assert(html.includes('pose-gallery=20261102.4'));
        fs.writeFileSync(path.join(output,'served-resources.json'),JSON.stringify(served,null,2));
        const payload=requests[0]||task.request;
        const report={passed:true,generation_elapsed_seconds:task.result.generation_elapsed_seconds,verification_elapsed_seconds:Math.round((Date.now()-start)/100)/10,requests_this_run:requests.length,resumed_existing_generation:resume,
            task_id:state.task.id,status:task.status,provider_id:task.result.provider_id,model:task.result.model,images:task.result.images,
            references:payload.reference_images,prompt:payload.prompt,output_file:file,sha256:crypto.createHash('sha256').update(bytes).digest('hex'),
            work:{id:work.id,url:work.url,width:work.width,height:work.height,model:work.model},works_card_visible:true,reload_preserved:true,page_errors:errors};
        fs.writeFileSync(path.join(output,'report.json'),JSON.stringify(report,null,2));
        assert.deepEqual(errors,[]);
        console.log(JSON.stringify({passed:true,provider:report.provider_id,model:report.model,task_id:report.task_id,image:imageUrl,work_id:work.id,generation_elapsed_seconds:report.generation_elapsed_seconds,requests_this_run:requests.length,resumed:resume,pageErrors:errors}));
    }finally{await browser.close();}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
