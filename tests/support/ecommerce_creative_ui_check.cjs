/* 真实本地服务的界面回归；拦截唯一生成提交，避免回归套件触发付费生图。 */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');

(async()=>{
    const output=path.resolve(process.env.CREATIVE_TEST_OUTPUT||'本地资料/测试记录/创意设计-20261031');
    const base=process.env.CREATIVE_TEST_BASE_URL||'http://127.0.0.1:18764';
    const browser=await chromium.launch({channel:'chrome',headless:true});
    const context=await browser.newContext({storageState:path.join(output,'ui-session.json'),viewport:{width:1500,height:960},acceptDownloads:true});
    const page=await context.newPage();const errors=[];const calls=[];let planRequests=0,projectWrites=0;
    page.on('pageerror',error=>errors.push(error.message));
    page.on('request',request=>{
        if(request.method()!=='POST')return;
        const pathname=new URL(request.url()).pathname;
        if(/\/api\/ecommerce\/creative\/projects\/[^/]+\/plan$/.test(pathname))planRequests++;
        if(pathname==='/api/ecommerce/creative/projects')projectWrites++;
    });
    await page.addInitScript(()=>localStorage.setItem('studio_theme','dark'));
    await page.route('**/api/ecommerce/creative/projects/*/generate',async route=>{
        calls.push(route.request().postDataJSON());
        await route.fulfill({status:409,json:{detail:'回归测试已拦截生成，未调用图片 API'}});
    });
    try{
        await page.goto(base+'/static/ecommerce.html');
        await page.locator('[data-operation=creative_design]').click();
        await page.waitForFunction(()=>window.EcommerceCreative?.state.loaded);
        const root=page.locator('#creativeDesignWorkspace');
        await root.locator('[data-cd-action=new]').click();
        await page.waitForFunction(()=>!window.EcommerceCreative.state.project.id&&!window.EcommerceCreative.state.busy);
        await assert.equal(await root.isVisible(),true);
        await assert.equal(await page.locator('#ecommerceWorkspace').isVisible(),false);
        assert.equal(await root.getByText('编辑工作室',{exact:true}).count(),0);
        assert.equal(await root.locator('#cdEditPane,[data-cd-action=slot-edit]').count(),0);
        for(const action of ['plan','template']){
            await root.locator(`[data-cd-action=${action}]`).click();
            const popup=page.locator('dialog.cd-required-dialog[open]');await popup.waitFor();
            assert.ok((await popup.textContent()).includes('填写产品名称'));
            assert.ok((await popup.textContent()).includes('填写核心卖点'));
            assert.ok((await popup.textContent()).includes('上传至少一张产品主体图'));
            await popup.locator('[data-close]').click();
        }
        assert.equal(planRequests,0);assert.equal(projectWrites,0);
        await root.locator('[data-brief=name]').fill('创意回归 · 便携吊床');
        await root.locator('[data-brief=description]').fill('灰色绗缝布面，黑色金属支架，木质横杆。保持可见结构和材质，不虚构承重。');
        for(const action of ['plan','template']){
            await root.locator(`[data-cd-action=${action}]`).click();
            const popup=page.locator('dialog.cd-required-dialog[open]');await popup.waitFor();
            assert.ok((await popup.textContent()).includes('上传至少一张产品主体图'));
            assert.ok(!(await popup.textContent()).includes('填写产品名称'));
            await popup.screenshot({path:path.join(output,'creative-required-materials.png')});
            await popup.locator('[data-close]').click();
        }
        assert.equal(planRequests,0);assert.equal(projectWrites,0);
        await root.locator('[data-cd-action=template]').click();
        const chooserPromise=page.waitForEvent('filechooser');
        await page.locator('dialog.cd-required-dialog[open] [data-cd-action=required-upload]').click();
        await (await chooserPromise).setFiles(path.join(output,'hammock-reference.png'));
        await page.waitForFunction(()=>window.EcommerceCreative.state.project.materials.length===1);
        await root.locator('[data-material-category]').selectOption('style');
        await root.locator('[data-cd-action=plan]').click();
        assert.ok((await page.locator('dialog.cd-required-dialog[open]').textContent()).includes('分类为“产品主体”'));
        await page.locator('dialog.cd-required-dialog[open] [data-cd-action=required-materials]').click();
        await root.locator('[data-material-category]').selectOption('product');
        assert.equal(planRequests,0);assert.equal(projectWrites,0);
        await root.locator('[data-brief=scope]').selectOption('custom');
        await root.locator('[data-brief=main]').fill('1');
        await root.locator('[data-brief=sub]').fill('1');
        await root.locator('[data-brief=aplus]').fill('1');
        await root.locator('[data-cd-action=template]').click();
        await page.waitForFunction(()=>window.EcommerceCreative.state.project?.plan_source==='template'&&window.EcommerceCreative.state.project.status==='ready');
        assert.equal(await root.locator('#cdSlots .cd-slot').count(),3);
        await root.locator('#cdSlots .cd-slot').first().locator('summary').click();
        await root.locator('[data-slot-field=requirement]').first().fill('不出现人物，准确还原吊床支架。');
        await root.locator('[data-slot-ref]').first().check();
        await root.locator('[data-cd-action=save]').click();
        await page.waitForFunction(()=>!window.EcommerceCreative.state.dirty&&!window.EcommerceCreative.state.busy);
        const projectId=await page.evaluate(()=>window.EcommerceCreative.state.project.id);
        await page.screenshot({path:path.join(output,'creative-dark.png'),fullPage:true});
        await page.reload();
        await page.waitForFunction(()=>window.EcommerceCreative?.state.loaded);
        assert.equal(await page.evaluate(()=>window.EcommerceCreative.state.project.id),projectId);
        assert.equal(await page.evaluate(()=>window.EcommerceCreative.state.project.slots[0].requirement),'不出现人物，准确还原吊床支架。');
        assert.equal(await page.evaluate(()=>window.EcommerceCreative.state.project.slots[0].material_ids.length),1);
        await page.evaluate(()=>{
            const project=window.EcommerceCreative.state.project;
            for(const kind of ['edit','mobile'])project.slots.push({...project.slots[0],id:`legacy_${kind}`,kind,title:`历史${kind}`,status:'succeeded',versions:[{url:project.materials[0].url,created_at:Date.now()/1000}]});
        });
        await root.locator('[data-cd-action=select-none]').click();
        assert.equal(await root.locator('#cdSlots [data-slot^=legacy_]').count(),2);
        assert.equal(await root.locator('[data-cd-action=slot-edit]').count(),0);
        await page.reload();await page.waitForFunction(()=>window.EcommerceCreative?.state.loaded);
        assert.equal(await root.locator('#cdSlots .cd-slot').count(),3);
        await root.locator('[data-cd-action=select-none]').click();
        await root.locator('[data-slot-selected]').first().check();
        await root.locator('[data-cd-action=generate]').click();
        await page.waitForFunction(()=>document.querySelector('#cdMessage').textContent.includes('回归测试已拦截'));
        assert.equal(calls.length,1);assert.deepEqual(calls[0].slot_ids,['slot_1']);
        await root.locator('.cd-material img').first().click();
        await page.locator('dialog.cd-dialog[open] [data-cd-action=canvas-crop]').click();
        await page.locator('.cd-canvas-wrap canvas').waitFor({state:'visible'});
        const box=await page.locator('.cd-canvas-wrap canvas').boundingBox();
        await page.mouse.move(box.x+box.width*.3,box.y+box.height*.3);await page.mouse.down();await page.mouse.move(box.x+box.width*.6,box.y+box.height*.6,{steps:6});await page.mouse.up();
        const cropDownloadPromise=page.waitForEvent('download');
        await page.locator('dialog.cd-dialog[open] [data-cd-action=apply]').click();
        assert.match((await cropDownloadPromise).suggestedFilename(),/裁切/);
        await page.locator('dialog.cd-dialog[open]').screenshot({path:path.join(output,'creative-crop.png')});
        await page.locator('dialog.cd-dialog[open] [data-close]').click();
        await root.locator('[data-cd-action=history]').click();
        await page.locator('dialog.cd-dialog[open] [data-open]').first().waitFor();
        assert.ok((await page.locator('dialog.cd-dialog[open]').textContent()).includes('创意回归'));
        await page.locator('dialog.cd-dialog[open] [data-close]').click();
        await page.locator('[data-operation=universal]').click();
        assert.equal(await root.isVisible(),false);assert.equal(await page.locator('#ecommerceWorkspace').isVisible(),true);
        await page.locator('[data-operation=try_on]').click();assert.equal(await page.locator('#ecommerceWorkspace').isVisible(),true);
        await page.locator('[data-operation=creative_design]').click();
        await page.evaluate(()=>{document.documentElement.classList.remove('studio-theme-dark');document.body.classList.remove('studio-theme-dark');});
        await page.screenshot({path:path.join(output,'creative-light.png'),fullPage:true});
        await page.setViewportSize({width:740,height:900});
        await page.screenshot({path:path.join(output,'creative-narrow.png'),fullPage:true});
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth),false);
        assert.deepEqual(errors,[]);
        fs.writeFileSync(path.join(output,'ui-check.json'),JSON.stringify({status:'passed',project_id:projectId,intercepted_image_requests:calls.length,valid_plan_requests:planRequests,missing_inputs_blocked:true,editor_removed:true,page_errors:errors},null,2));
        console.log('creative UI regression passed: editor removed, missing-info/material dialogs, upload from dialog, custom slots, references, persistence, crop, history, old tabs, themes, narrow layout');
    }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
