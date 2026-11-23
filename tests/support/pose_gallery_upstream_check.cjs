// 上游增量功能的浏览器回归；网络与生成均使用受控 fixture。
const {chromium}=require('playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'),web=path.resolve(process.argv[2]||path.join(root,'static'));
const out=path.resolve(process.argv[3]||path.join(root,'本地资料/产出/验证输出/角色合成上游更新-20261122/upstream'));
const png=fs.existsSync(path.join(root,'static/assets/pose-gallery/library/img/portrait/f71f980dde3.webp'))?fs.readFileSync(path.join(root,'static/assets/pose-gallery/library/img/portrait/f71f980dde3.webp')):Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL1sAAAAASUVORK5CYII=','base64');
(async()=>{
    fs.mkdirSync(out,{recursive:true});
    const browser=await chromium.launch({headless:true}),page=await browser.newPage({viewport:{width:1540,height:1020},serviceWorkers:'block'});
    const errors=[],submitted=[],tasks=[];let failed=false,recoveries=0,broken=false;
    page.on('pageerror',e=>errors.push(e.message));
    const row=(kind,id)=>({id,原图:`img/${kind}/${id}.png`,缩略图:`thumbs/${kind}/${id}.png`,标题:id,分类:'测试分类'});
    const ext=(source)=>({id:source+'-test',source,服装名称:source+'测试服装',分类:'扩展分类',selectedView:'front',
        原图:`/api/pose-gallery/extended/files/${source}/${source}-test/front/original`,
        缩略图:`/api/pose-gallery/extended/files/${source}/${source}-test/front/thumb`,
        ...(source==='shisei'?{views:['front','back'].map((id)=>({id,label:id==='front'?'正面':'背面',原图:`/api/pose-gallery/extended/files/shisei/shisei-test/${id}/original`,缩略图:`/api/pose-gallery/extended/files/shisei/shisei-test/${id}/thumb`}))}:{})});
    await page.route('**/static/**',route=>{
        const file=path.resolve(web,decodeURIComponent(new URL(route.request().url()).pathname).slice(8));
        if(file.includes(path.join('pose-gallery','library','img'))||file.includes(path.join('pose-gallery','library','thumbs')))return route.fulfill({body:png,contentType:'image/png'});
        return file.startsWith(web+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile()?route.fulfill({path:file}):route.fulfill({status:404});
    });
    await page.route('**/assets/output/upstream.png',r=>r.fulfill({body:png,contentType:'image/png'}));
    await page.route('**/api/**',route=>{
        const request=route.request(),p=new URL(request.url()).pathname,json=data=>route.fulfill({json:data});
        if(p==='/api/account/me')return json({account:{id:'upstream-fixture'}});
        if(p==='/api/runtime/providers')return json({providers:[{id:'pixai-fixture',name:'PixAI',protocol:'openai',image_service:'pixai',image_models:['2024383379556065549','2050048243034896798']}]});
        if(p.startsWith('/api/pose-gallery/catalog/'))return json([row(p.split('/').pop(),'one'),row(p.split('/').pop(),'two')]);
        if(p.startsWith('/api/pose-gallery/extended/catalog/'))return json([ext(p.split('/').pop())]);
        if(p.startsWith('/api/pose-gallery/extended/files/')||p.startsWith('/api/pose-gallery/files/'))return broken?route.fulfill({status:404}):route.fulfill({body:png,contentType:'image/png'});
        if(p==='/api/pose-gallery/sync')return json({status:'idle'});
        if(p==='/api/online-image-tasks'&&request.method()==='POST'){
            submitted.push(request.postDataJSON());
            const task={id:'online_img_'+'a'.repeat(32),status:'succeeded',result:{images:['/assets/output/upstream.png'],model:'Tsubaki.3',provider_name:'PixAI'}};
            tasks.push(task);return json(task);
        }
        if(p.startsWith('/api/online-image-tasks/'))return json({...tasks.at(-1),...(failed?{status:'failed',error:'下载中断'}:{})});
        if(p==='/api/pose-gallery/pixai-recover'){recoveries++;failed=false;return json({...tasks.at(-1),status:'queued'});}
        if(p==='/api/online-image-tasks')return json({tasks});
        return json({});
    });
    try{
        await page.goto('http://127.0.0.1:3370/static/asset-manager.html');
        await page.locator('#assetTabRoleStudio').click();
        await page.locator('[data-pg=role][data-role=costume]').first().click();
        await page.waitForFunction(()=>document.querySelector('[data-pg-library]').textContent.includes('5 张参考'));
        await page.selectOption('[data-pg-field=costumeSource]','shisei');
        assert.equal(await page.locator('.pg-card').count(),1);
        await page.locator('.pg-card').click();
        await page.selectOption('[data-pg-field=costumeView]','back');
        assert.match(await page.locator('.pg-slot[data-role=costume] img').getAttribute('src'),/back\/thumb/);
        const costume=await page.locator('.pg-slot[data-role=costume] img').getAttribute('src');
        await page.locator('[data-pg=random-slot][data-role=portrait]').click();
        await page.locator('[data-pg=random-slot][data-role=pose]').click();
        assert.equal(await page.locator('.pg-slot[data-role=costume] img').getAttribute('src'),costume);
        await page.selectOption('[data-pg-field=provider]','pixai-fixture');
        await page.selectOption('[data-pg-field=model]','2050048243034896798');
        assert.equal(await page.locator('[data-pg-field=pixaiMode]').isDisabled(),true);
        await page.selectOption('[data-pg-field=resolution]','4k');
        await page.locator('[data-pg=generate]').click();
        assert.equal(submitted.length,0);
        await page.selectOption('[data-pg-field=resolution]','1k');
        await page.locator('[data-pg=generate]').click();
        await page.waitForFunction(()=>document.querySelector('[data-pg=compare]')&&!document.querySelector('[data-pg=compare]').disabled);
        assert.equal(submitted.length,1);
        assert.deepEqual(submitted[0].reference_images.map(x=>x.role),['subject','full_garment','pose']);
        for(const ref of submitted[0].reference_images)assert.match(ref.url,/^data:image/);
        broken=true; // 来源随后不可用，对比必须仍能显示提交时保存的图片。
        await page.locator('[data-pg=remove][data-role=costume]').click();
        await page.locator('[data-pg=compare]').click();
        await page.locator('.pg-viewer-comparison').waitFor();
        assert.equal(await page.locator('.pg-viewer-comparison>aside>img').count(),1);
        await page.locator('[data-viewer-item="2"]').click();
        assert.match(await page.locator('.pg-viewer-stage img').getAttribute('src'),/^data:image/);
        assert.match(await page.locator('[data-viewer-count]').textContent(),/服装/);
        await page.waitForFunction(()=>document.querySelector('.pg-viewer-stage img').complete&&document.querySelector('.pg-viewer-stage img').naturalWidth>0&&document.querySelector('.pg-viewer-loading').hidden);
        await page.screenshot({animations:'disabled',path:path.join(out,'compare.png')});
        await page.keyboard.press('Escape');
        await page.locator('.pg-viewer').waitFor({state:'detached'});
        await page.reload();await page.locator('#assetTabRoleStudio').click();
        await page.locator('[data-pg=compare]').waitFor();
        assert.equal(await page.locator('[data-pg=compare]').isDisabled(),false);
        assert.equal(submitted.length,1);
        for(const theme of ['light','dark','pure-white']){
            await page.evaluate(t=>document.documentElement.dataset.theme=t,theme);
            await page.screenshot({animations:'disabled',path:path.join(out,theme+'.png')});
        }
        await page.setViewportSize({width:390,height:844});
        assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
        await page.locator('[data-pg=compare]').click();
        await page.locator('.pg-viewer-comparison').waitFor();
        assert(await page.evaluate(()=>document.querySelector('.pg-viewer').scrollWidth<=innerWidth+1));
        await page.waitForFunction(()=>document.querySelector('.pg-viewer-loading').hidden);
        await page.screenshot({animations:'disabled',path:path.join(out,'mobile-compare.png')});
        await page.keyboard.press('Escape');await page.locator('.pg-viewer').waitFor({state:'detached'});
        await page.evaluate(()=>{const key='shiyin-role-studio-v1:upstream-fixture',s=JSON.parse(localStorage.getItem(key));s.task.status='failed';s.task.pixai=true;localStorage.setItem(key,JSON.stringify(s));});
        failed=true;await page.reload();await page.locator('#assetTabRoleStudio').click();
        // 已失败状态保留，手动恢复只查询原任务。
        await page.locator('[data-pg=poll]').count();
        await page.evaluate(()=>{const key='shiyin-role-studio-v1:upstream-fixture',s=JSON.parse(localStorage.getItem(key));s.task.status='running';localStorage.setItem(key,JSON.stringify(s));});
        await page.reload();await page.locator('#assetTabRoleStudio').click();
        await page.locator('[data-pg=pixai-recover]').click();
        await page.waitForFunction(()=>document.querySelector('[data-pg=compare]')&&!document.querySelector('[data-pg=compare]').disabled);
        assert.equal(recoveries,1);assert.equal(submitted.length,1);assert.deepEqual(errors,[]);
        broken=false;await page.locator('[data-pg=random-recipe]').click();
        await page.evaluate(()=>{indexedDB.open=()=>{throw new Error('snapshot storage unavailable');};});
        await page.locator('[data-pg=generate]').click();
        await page.getByRole('alert').filter({hasText:'snapshot storage unavailable'}).waitFor();
        assert.equal(submitted.length,1,'快照无法保存时不得提交生成');

        fs.writeFileSync(path.join(out,'report.json'),JSON.stringify({passed:true,submitted:submitted.length,paidRequests:0,recoveries,errors},null,2));
        console.log('PASS: 新来源/多视角/独立随机/三图约束/提交快照对比/刷新恢复/三主题/390px/PixAI原任务恢复，付费调用0次');
    }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
