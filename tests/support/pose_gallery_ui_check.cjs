// 原生素材库标签、真实图库与持久任务恢复检查；fixture模式不调用外部生成API。
const {chromium}=require('playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const base=process.argv[2]||'http://127.0.0.1:3000';
const output=path.resolve(process.argv[3]||'本地资料/产出/验证输出/角色合成工作台-20261102/fixture');
const root=path.resolve(__dirname,'../..');
const web=process.argv[4]?path.resolve(process.argv[4]):path.join(root,'static');
(async()=>{
    fs.mkdirSync(output,{recursive:true});
    const browser=await chromium.launch({headless:true});
    const page=await browser.newPage({viewport:{width:1540,height:1020},serviceWorkers:'block'}),errors=[];
    let account='pose-fixture',submitted=[],tasks=[],mode='success',nextStatus='running',uploadCount=0;
    const resultUrl='/assets/output/pose-fixture.png';
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/static/**',route=>{
        const file=path.resolve(web,decodeURIComponent(new URL(route.request().url()).pathname).slice('/static/'.length));
        return file.startsWith(web+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile()?route.fulfill({path:file}):route.fulfill({status:404});
    });
    await page.route('**/assets/output/pose-fixture.png*',r=>r.fulfill({path:path.join(web,'assets/pose-gallery/library/img/portrait/f71f980dde3.webp'),contentType:'image/webp',headers:{'Access-Control-Allow-Origin':'*'}}));
    await page.route('**/api/**',async route=>{
        const req=route.request(),u=new URL(req.url()),p=u.pathname;
        const json=data=>route.fulfill({json:data});
        if(p==='/api/account/me')return json({account:{id:account}});
        if(p==='/api/runtime/providers')return json({providers:[{id:'fixture',name:'当前测试配置',image_models:['fixture-image'],image_generation_ready:true}]});
        if(p==='/api/online-image-tasks'&&req.method()==='POST'){
            const payload=req.postDataJSON();submitted.push(payload);
            const task={id:'fixture-task-'+submitted.length,task_id:'fixture-task-'+submitted.length,status:mode==='pending'?'running':'succeeded',request:payload,result:{images:[resultUrl],provider_id:'fixture',model:'fixture-image'}};
            tasks.push(task);
            if(mode==='lost')return route.abort('failed');
            return json(task);
        }
        if(p==='/api/online-image-tasks')return json({tasks});
        if(p.startsWith('/api/online-image-tasks/')){
            const t=tasks.find(t=>p.endsWith('/'+t.id));
            if(mode==='pending')t.status=nextStatus;
            if(mode==='failure'){t.status='failed';t.error='测试上游返回失败';}
            return json(t||{});
        }
        if(p==='/api/ai/upload')return json({files:[{name:`上传参考${++uploadCount}.png`,url:resultUrl+'?upload='+uploadCount}]});
        if(p==='/api/prompt-libraries')return json({library:{libraries:[]}});
        if(p==='/api/asset-library')return json({library:{libraries:[],categories:[]}});
        if(p==='/api/reference-slot-types')return json({types:[]});
        if(p==='/api/works')return json({works:[]});
        return json({});
    });
    const open=async()=>{
        await page.goto(base+'/static/asset-manager.html');
        await page.locator('#assetTabRoleStudio').click();
        await page.waitForFunction(()=>!document.querySelector('[data-pg="generate"]').disabled||document.querySelector('[data-pg-library] .pg-card'));
        await page.waitForTimeout(200);
    };
    try{
        await open();
        assert.equal(await page.locator('#assetManagerRoot').isVisible(),false);
        assert.equal(await page.locator('#poseGalleryRoot h1').count(),0);
        const actions=await page.locator('#poseGalleryHeaderActions').boundingBox(),refresh=await page.locator('#refreshBtn').boundingBox();
        assert(Math.abs((actions.y+actions.height/2)-(refresh.y+refresh.height/2))<1);assert(actions.x>refresh.x);
        assert.equal(await page.locator('[data-pg-library] .pg-card').count(),48);
        // 配方格直接上传到对应角色；空格、图片替换、取消和移除均经过实际浏览器事件。
        const image={name:'slot.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL1sAAAAASUVORK5CYII=','base64')};
        const slot=r=>page.locator(`.pg-slot[data-role="${r}"]`);
        for(const r of ['portrait','costume','pose']){
            const [chooser]=await Promise.all([page.waitForEvent('filechooser'),slot(r).getByRole('button',{name:`上传${{portrait:'人物',costume:'服装',pose:'姿势'}[r]}图片`,exact:true}).click()]);
            assert.equal(chooser.isMultiple(),false);
            const nextUpload=uploadCount+1;
            await chooser.setFiles(image);
            await page.waitForFunction(({r,n})=>document.querySelector(`.pg-slot[data-role="${r}"] img`)?.getAttribute('src').endsWith('?upload='+n),{r,n:nextUpload});
        }
        const portraitSrc=await slot('portrait').locator('img').getAttribute('src'),poseUploadSrc=await slot('pose').locator('img').getAttribute('src');
        const [replace]=await Promise.all([page.waitForEvent('filechooser'),slot('costume').locator('img').click()]);
        const replacementCount=uploadCount+1;
        await replace.setFiles(image);
        await page.waitForFunction(n=>document.querySelector('.pg-slot[data-role="costume"] img')?.getAttribute('src').endsWith('?upload='+n),replacementCount);
        assert.equal(await slot('portrait').locator('img').getAttribute('src'),portraitSrc);
        assert.equal(await slot('pose').locator('img').getAttribute('src'),poseUploadSrc);
        const costumeSrc=await slot('costume').locator('img').getAttribute('src');
        // 点击卡片留白也打开选择器；空选择保留现有配方。
        const [cancel]=await Promise.all([page.waitForEvent('filechooser'),slot('costume').click({position:{x:2,y:2}})]);
        await cancel.setFiles([]);
        assert.equal(await slot('costume').locator('img').getAttribute('src'),costumeSrc);
        assert.equal(uploadCount,replacementCount);
        let unexpectedPicker=false;
        const onPicker=()=>{unexpectedPicker=true;};page.on('filechooser',onPicker);
        await slot('costume').getByRole('button',{name:'移除',exact:true}).click();
        assert.equal(await slot('costume').locator('img').count(),0);
        assert.equal(unexpectedPicker,false);page.off('filechooser',onPicker);
        await page.locator('[data-pg-library] [data-role="portrait"]').click();
        await page.locator('[data-pg-field=source]').selectOption('gallery');
        await page.locator('[data-pg="select"]').first().click();
        await page.locator('[data-pg-library] [data-role="costume"]').click();
        await page.locator('[data-pg="select"]').first().click();
        await page.locator('[data-pg-library] [data-role="pose"]').click();
        await page.locator('[data-pg-field=category]').selectOption('全身单人・标准系');
        await page.locator('[data-pg-field=angle]').selectOption('正面');
        await page.locator('[data-pg="select"]').first().click();
        const poseSrc=await page.locator('.pg-slot img').nth(2).getAttribute('src');
        await page.locator('[data-pg=depth]').click();
        const depthSrc=await page.locator('.pg-slot img').nth(2).getAttribute('src');
        assert(depthSrc.includes('/depth/'));assert.equal(await page.evaluate(async u=>(await fetch(u)).status,depthSrc),200);
        await page.locator('[data-pg=depth]').click();assert.equal(await page.locator('.pg-slot img').nth(2).getAttribute('src'),poseSrc);
        await page.locator('[data-pg-field=instruction]').fill('米色背景，保持人物身份与服装细节');
        await page.locator('[data-pg-field=provider]').selectOption('fixture');
        await page.locator('[data-pg-field=model]').selectOption('fixture-image');
        await page.locator('[data-pg-library] [data-role=extra]').click();
        await page.locator('[data-pg-upload]').setInputFiles({name:'extra.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL1sAAAAASUVORK5CYII=','base64')});
        await page.waitForFunction(()=>document.querySelectorAll('.pg-extra').length===1);
        await page.locator('[data-pg=generate]').click();
        await page.waitForSelector('.pg-result');
        assert.equal(submitted.length,1);assert.equal(submitted[0].reference_images.length,4);
        assert.deepEqual(submitted[0].reference_images.map(x=>x.role),['subject','full_garment','pose','style']);
        assert.equal(submitted[0].provider_id,'fixture');assert.equal(submitted[0].auto_optimize_prompt,false);
        assert(submitted[0].prompt.includes('图4'));assert(submitted[0].prompt.includes('米色背景'));
        const [download]=await Promise.all([page.waitForEvent('download',{timeout:10000}),page.locator('[data-pg=collage]').click()]).catch(async e=>{console.error('拼图页面状态：',await page.locator('.pg-message').allTextContents());throw e;});
        await download.saveAs(path.join(output,'reference-collage.jpg'));
        // 原有标签切换后保留同一工作台与配方。
        await page.locator('#assetTabLocal').click();assert.equal(await page.locator('#poseGalleryRoot').isVisible(),false);
        await page.locator('#assetTabRoleStudio').click();assert.equal(await page.locator('.pg-slot img').count(),3);
        await page.reload();await page.locator('#assetTabRoleStudio').click();await page.waitForSelector('.pg-result');
        assert.equal(submitted.length,1);assert.equal(await page.locator('.pg-extra').count(),1);
        // 刷新未完成任务，只查询原ID，不重复付费POST。
        mode='pending';nextStatus='running';
        const pendingSubmission=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/online-image-tasks'&&r.request().method()==='POST');
        await page.locator('[data-pg=generate]').click();await pendingSubmission;
        await page.waitForSelector('.pg-generation-overlay svg');
        await page.reload();await page.locator('#assetTabRoleStudio').click();
        nextStatus='succeeded';await page.waitForFunction(()=>document.querySelector('.pg-output-panel')?.dataset.taskStatus==='succeeded'&&!document.querySelector('.pg-generation-overlay'));
        assert.equal(submitted.length,2);
        // POST响应丢失：列表通过请求标识找回，仍然只提交一次。
        mode='lost';await page.locator('[data-pg=generate]').click();await page.waitForSelector('[data-pg=recover]');
        mode='success';await page.reload();await page.locator('#assetTabRoleStudio').click();
        await page.waitForFunction(()=>document.querySelector('.pg-output-panel')?.dataset.taskStatus==='succeeded'&&!document.querySelector('.pg-generation-overlay'));
        assert.equal(submitted.length,3);
        mode='failure';await page.locator('[data-pg=generate]').click();await page.waitForFunction(()=>document.querySelector('.pg-message')?.textContent.includes('测试上游返回失败'));
        assert.equal(submitted.length,4);assert.equal(await page.locator('[data-pg=generate]').isEnabled(),true);
        mode='success';
        for(const theme of ['light','dark','pure-white']){
            await page.evaluate(theme=>{document.documentElement.classList.remove('theme-dark','studio-theme-dark','theme-pure-white','studio-theme-pure-white');if(theme!=='light')document.documentElement.classList.add('theme-'+theme,'studio-theme-'+theme);},theme);
            await page.screenshot({path:path.join(output,theme+'.png')});
        }
        await page.setViewportSize({width:390,height:844});
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        await page.screenshot({path:path.join(output,'mobile.png'),fullPage:true});
        // 中文输入法期间不替换输入框。
        const input=page.locator('[data-pg-field=query]');await input.dispatchEvent('compositionstart');await input.fill('站姿');
        await input.dispatchEvent('compositionend');assert.equal(await page.locator('[data-pg-field=query]').inputValue(),'站姿');
        account='other-account';await page.reload();await page.locator('#assetTabRoleStudio').click();await page.waitForTimeout(500);
        assert.equal(await page.locator('.pg-slot img').count(),0);assert.equal(await page.locator('.pg-result').count(),0);
        // 首次账号加载失败后，页头刷新必须重试初始化，而不是只刷新API目录。
        const accountFault=route=>route.fulfill({status:503,json:{detail:'fixture account temporarily unavailable'}});
        await page.route('**/api/account/me',accountFault);
        await page.reload();await page.locator('#assetTabRoleStudio').click();
        await page.waitForFunction(()=>document.querySelector('.pg-message.error')?.textContent.includes('fixture account'));
        await page.unroute('**/api/account/me',accountFault);
        await page.locator('[data-pg=refresh]').click();
        await page.waitForFunction(()=>document.querySelectorAll('[data-pg-library] .pg-card').length===48);
        assert.equal(await page.locator('[data-pg=sync-gallery]').isEnabled(),true);
        // 已初始化后刷新也必须重读图库；模型目录故障不应阻止参考图库加载。
        let catalogVersion=1;
        await page.route('**/api/pose-gallery/catalog/costume',route=>route.fulfill({json:[{id:'refresh-check',标题:'refresh-check-'+catalogVersion,原图:'img/portrait/f71f980dde3.webp'}]}));
        await page.route('**/api/runtime/providers',route=>route.fulfill({status:503,json:{detail:'fixture providers temporarily unavailable'}}));
        await page.locator('[data-pg=refresh]').click();
        await page.locator('[data-pg-library] [data-role=costume]').click();
        await page.getByTitle('refresh-check-1',{exact:true}).waitFor();
        catalogVersion=2;await page.locator('#refreshBtn').click();
        await page.getByTitle('refresh-check-2',{exact:true}).waitFor();
        assert.equal(await page.locator('[data-pg-library] .pg-card').count(),1);
        // 作品请求挂起时，图库仍须立即显示；超时后也可选择参考并生成。
        await page.unroute('**/api/runtime/providers');
        let releaseWorks;
        const worksPending=new Promise(resolve=>{releaseWorks=resolve;});
        await page.route('**/api/works?**',async route=>{await worksPending;await route.fulfill({json:{works:[]}}).catch(()=>{});});
        await page.reload();await page.locator('#assetTabRoleStudio').click();
        await page.waitForFunction(()=>document.querySelectorAll('[data-pg-library] .pg-card').length===48,null,{timeout:5000});
        await page.locator('[data-pg=select]').first().click();
        await page.waitForFunction(()=>document.querySelector('[data-pg=generate]')?.disabled===false,null,{timeout:10000});
        releaseWorks();
        await page.locator('[data-pg-field=source]').selectOption('服装素材');
        assert.equal(await page.locator('[data-pg-library] .pg-card').count(),0);
        await page.locator('[data-pg=sync-gallery]').click();
        assert.equal(await page.locator('[data-pg-field=source]').inputValue(),'gallery');
        assert.equal(await page.locator('[data-pg-library] .pg-card').count(),48);
        assert.deepEqual(errors,[]);
        fs.writeFileSync(path.join(output,'report.json'),JSON.stringify({passed:true,checks:['3类真实图库分页','角度分类筛选','人物服装姿势补充参考编号','深度图切换','上传','API模型选择','拼图下载','原标签兼容','刷新恢复','运行任务不重复提交','响应丢失任务找回','失败显示与手动重试','三主题','390px无横向溢出','中文输入法','账号隔离','首次加载失败重试','两种入口刷新图库','模型接口故障隔离','作品请求挂起不阻塞图库与操作','手动同步展示上游来源','三类配方格直接上传、图片替换、取消保留与移除不弹窗'],postCount:submitted.length,pageErrors:errors},null,2));
        console.log('PASS: 22 项场景含配方格直接上传与替换，4 次模拟任务提交，真实生成 API 调用 0 次');
    }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
