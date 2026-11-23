/* 需明确授权后单独运行：真实助手构思 + 一次单图生图，不属于常规回归套件。 */
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');

(async()=>{
    if(process.env.CREATIVE_REAL_GENERATION!=='authorized')throw new Error('需要明确授权后设置 CREATIVE_REAL_GENERATION=authorized');
    const out=path.resolve(process.env.CREATIVE_TEST_OUTPUT||'本地资料/测试记录/创意设计-20261031');
    const base=process.env.CREATIVE_TEST_BASE_URL||'http://127.0.0.1:3000';
    const browser=await chromium.launch({channel:'chrome',headless:true});
    const context=await browser.newContext({storageState:path.join(out,'ui-session-installed.json'),viewport:{width:1500,height:960},acceptDownloads:true});
    const page=await context.newPage();const errors=[],submissions=[];let projectId='';
    page.on('pageerror',error=>errors.push(error.message));
    page.on('request',request=>{if(request.method()==='POST'&&/\/api\/ecommerce\/creative\/projects\/[^/]+\/generate$/.test(new URL(request.url()).pathname))submissions.push(request.postDataJSON());});
    const save=(name,data)=>fs.writeFileSync(path.join(out,name),JSON.stringify(data,null,2));
    try{
        await page.addInitScript(()=>localStorage.setItem('studio_theme','dark'));
        await page.goto(base+'/static/ecommerce.html');
        await page.locator('[data-operation=creative_design]').click();
        await page.waitForFunction(()=>window.EcommerceCreative?.state.loaded);
        const root=page.locator('#creativeDesignWorkspace');
        await root.locator('[data-cd-action=new]').click();
        await page.waitForFunction(()=>!window.EcommerceCreative.state.project.id&&!window.EcommerceCreative.state.busy);
        await root.locator('[data-brief=name]').fill('户外吊床 · 创意设计实测');
        await root.locator('[data-brief=description]').fill('产品参考来自公开网页演示：灰色绗缝吊床布面和枕垫、黑色弯管金属支架、木质横杆与绳网连接。展示庭院中安静休息的使用氛围。所有结构、颜色与配件以参考图为准，不编造承重、尺寸或认证。');
        await root.locator('[data-brief=requirements]').fill('只生成一张独立成品图，不要拼图，不出现人物。不虚构规格或医学健康承诺。画面中出现的英文标题为 Quiet Moments, Anywhere，标题清晰，商品结构准确。');
        await root.locator('[data-brief=scope]').selectOption('custom');
        await root.locator('[data-brief=main]').fill('0');await root.locator('[data-brief=sub]').fill('1');await root.locator('[data-brief=aplus]').fill('0');
        await root.locator('[data-brief=density]').selectOption('low');await root.locator('[data-brief=scene]').selectOption('high');
        await root.locator('#cdUpload').setInputFiles(path.join(out,'hammock-reference.png'));
        await page.waitForFunction(()=>window.EcommerceCreative.state.project.materials.length===1);
        await root.locator('[data-cd-action=save]').click();
        await page.waitForFunction(()=>window.EcommerceCreative.state.project.id&&!window.EcommerceCreative.state.busy&&!window.EcommerceCreative.state.dirty);
        projectId=await page.evaluate(()=>window.EcommerceCreative.state.project.id);
        save('real-progress.json',{stage:'planning',project_id:projectId});
        console.log('Real assistant planning started');
        await root.locator('[data-cd-action=plan]').click();
        const planningDeadline=Date.now()+10*60*1000;let project;
        while(Date.now()<planningDeadline){
            await page.waitForTimeout(2000);
            const response=await context.request.get(base+'/api/ecommerce/creative/projects/'+projectId);project=await response.json();
            save('real-progress.json',{stage:'planning',project_id:projectId,status:project.status,error:project.error});
            if(!['planning'].includes(project.status))break;
        }
        assert.equal(project.plan_source,'assistant',project.error||'AI 构思未完成');assert.equal(project.slots.length,1);
        save('real-plan.json',project);
        await page.waitForFunction(()=>window.EcommerceCreative.state.project.status==='ready'&&!window.EcommerceCreative.state.busy);
        await root.locator('[data-cd-action=select-none]').click();await root.locator('[data-slot-selected]').first().check();
        await page.evaluate(()=>{document.querySelector('#cdDesignPane').scrollTop=0;document.querySelector('.cd-brief').scrollTop=0;});
        await page.screenshot({path:path.join(out,'real-plan.png'),fullPage:true});
        const started=Date.now();
        await root.locator('[data-cd-action=generate]').click();
        await page.waitForFunction(()=>window.EcommerceCreative.state.project.status==='running'||document.querySelector('#cdMessage').classList.contains('error'));
        const ui=await page.evaluate(()=>({status:window.EcommerceCreative.state.project.status,message:document.querySelector('#cdMessage').textContent}));
        assert.equal(ui.status,'running',ui.message);
        assert.equal(submissions.length,1);assert.equal(submissions[0].slot_ids.length,1);
        console.log('One real image task submitted; waiting without resubmission');
        const deadline=Date.now()+20*60*1000;
        while(Date.now()<deadline){
            await page.waitForTimeout(2000);
            const response=await context.request.get(base+'/api/ecommerce/creative/projects/'+projectId);project=await response.json();
            save('real-progress.json',{stage:'generating',project_id:projectId,status:project.status,slots:project.slots.map(slot=>({id:slot.id,status:slot.status,task_id:slot.task_id,error:slot.error})),elapsed_seconds:Math.round((Date.now()-started)/1000)});
            if(!['running','stopping'].includes(project.status))break;
        }
        const slot=project.slots[0];assert.equal(slot.status,'succeeded',slot.error||'任务未完成');assert.equal(slot.versions.length,1);
        save('real-project.json',project);
        const imageResponse=await context.request.get(base+slot.versions[0].url);assert.equal(imageResponse.status(),200);
        const contentType=imageResponse.headers()['content-type']||'';const ext=contentType.includes('jpeg')?'jpg':contentType.includes('webp')?'webp':'png';
        const resultFile=path.join(out,'real-result.'+ext);fs.writeFileSync(resultFile,await imageResponse.body());
        await page.reload();await page.waitForFunction(()=>window.EcommerceCreative?.state.loaded);
        await page.waitForFunction(()=>window.EcommerceCreative.state.project.slots[0]?.versions?.length===1);
        assert.equal(await page.evaluate(()=>window.EcommerceCreative.state.project.id),projectId);
        const dimensions=await root.locator('.cd-slot-image img').first().evaluate(async img=>{await img.decode();return [img.naturalWidth,img.naturalHeight];});
        await page.evaluate(()=>{document.querySelector('#cdDesignPane').scrollTop=0;document.querySelector('.cd-brief').scrollTop=0;});
        await page.screenshot({path:path.join(out,'real-generated.png'),fullPage:true});
        const archive=page.waitForEvent('download');await root.locator('[data-cd-action=export]').click();const download=await archive;await download.saveAs(path.join(out,'real-project-export.zip'));
        assert.deepEqual(errors,[]);
        const report={status:'succeeded',project_id:projectId,task_id:slot.task_id,route:project.route,assistant_source:project.plan_source,
            single_generation_submissions:submissions.length,generated_images:slot.versions.length,dimensions,elapsed_seconds:Math.round((Date.now()-started)/1000),
            reference_source:'公开网站案例 ultra_1.jpg 左上产品图，非用户误上传附件',result_file:resultFile,page_errors:errors,reload_restored:true,zip_downloaded:true};
        save('real-verification.json',report);console.log(JSON.stringify(report));
    }catch(error){save('real-failure.json',{project_id:projectId,error:String(error),image_submissions:submissions.length,page_errors:errors});throw error;}
    finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
