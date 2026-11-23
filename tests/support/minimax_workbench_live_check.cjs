// MiniMax 当前服务的工作台验收；--generate 只提交一次真实图片，默认仅读取已有任务。
const {chromium}=require('playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const base=process.env.MINIMAX_TEST_BASE||'http://127.0.0.1:7860';
const output=path.resolve('本地资料/产出/验证输出/MiniMax工作流API-20261111');
(async()=>{
    const browser=await chromium.launch({headless:true});const context=await browser.newContext({viewport:{width:1440,height:1000}});
    const page=await context.newPage(),errors=[],missing=[];let posts=0;
    page.on('pageerror',e=>errors.push(e.message));
    page.on('response',r=>{if(r.status()>=400&&/\.(?:js|css)(?:\?|$)/.test(r.url()))missing.push({url:r.url(),status:r.status()});});
    page.on('request',r=>{if(r.method()==='POST'&&new URL(r.url()).pathname==='/api/image-studio/jobs')posts++;});
    const report={pages:[],errors,missing,posts:0};
    try{
        await page.goto(base+'/');await page.waitForFunction(()=>window.MinimaxBrowser&&document.querySelector('.hero-status')?.textContent.includes('已就绪'));
        report.version=await page.locator('.brand-version').innerText();
        for(const name of ['workbench','clone','works','settings','image']){
            await page.locator(`.dock [data-target="${name}"]`).click();
            await page.waitForFunction(name=>document.querySelector('.page.active')?.dataset.page===name,name);
            if(name==='workbench')await page.locator('.video-workflow-select option[value="mystic-ref-flow"]').waitFor({state:'attached'});
            if(name==='clone')await page.frameLocator('.clone-center-frame').locator('#supplement-editor').waitFor({timeout:30000});
            if(name==='settings'){
                await page.locator('.settings-nav-group summary').click();
                await page.locator('[data-setting="workflows"]').click();
                await page.locator('[data-setting-pane="workflows"] .wc-table-wrap tbody tr').first().waitFor({timeout:30000});
                report.workflowRows=await page.locator('[data-setting-pane="workflows"] .wc-table-wrap tbody tr').count();
            }
            report.pages.push(name);
        }
        const frame=page.frameLocator('.image-studio-frame');
        await frame.locator('#imageWorkflow option[value="qwen-default"]').waitFor({state:'attached',timeout:30000});
        report.imageWorkflowOptions=await frame.locator('#imageWorkflow').evaluate(el=>[...el.options].map(o=>({value:o.value,text:o.textContent,disabled:o.disabled})));
        await frame.locator('#imageWorkflow').selectOption('qwen-default');
        assert.equal(await frame.locator('#imageModel').inputValue(),'qwen-image-2.1');
        assert.equal(await frame.locator('#steps').isEnabled(),true);
        const prompt='workbench-api-compatibility-20261112: A blue ceramic cup on a wooden table in soft daylight, simple product photograph, no text.';
        let job;
        if(process.argv.includes('--generate')){
            await frame.locator('#resolution').selectOption('512');
            await frame.locator('#steps').fill('8');await frame.locator('#seed').fill('42');
            await frame.locator('#prompt-editor').fill(prompt);
            const responsePromise=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/api/image-studio/jobs',{timeout:120000});
            await frame.locator('#generate').click();const response=await responsePromise;
            assert.equal(response.status(),202,await response.text());job=await response.json();
            report.submittedJob=job.id;
            for(let i=0;i<360;i++){
                job=await (await context.request.get(base+'/api/image-studio/jobs/'+job.id)).json();
                if(!['queued','running'].includes(job.status))break;
                await page.waitForTimeout(2000);
            }
            assert.equal(job.status,'completed',JSON.stringify({status:job.status,error:job.error}));
            assert.equal(posts,1);assert.equal(job.workflow.id,'qwen-default');assert.equal(job.steps,8);assert.equal(job.seed,42);
            assert.equal(job.size,'512x512');
            const image=job.images[0];
            await frame.locator(`[data-image-id="${image.id}"]`).waitFor({timeout:15000});
            await frame.locator(`[data-image-id="${image.id}"]`).first().click();
            const file=await context.request.get(base+image.url);assert.equal(file.status(),200);
            fs.writeFileSync(path.join(output,'minimax-workbench-generated.png'),await file.body());
            await page.screenshot({path:path.join(output,'minimax-workbench-generated.png.ui.png')});
            await frame.locator('#useReference').click();
            assert.equal(await frame.locator('#prompt').inputValue(),job.raw_prompt);
            assert.equal(await frame.locator('#steps').inputValue(),'8');
            const works=await (await context.request.get(base+'/api/works/page?media_type=image&limit=200&query='+encodeURIComponent(prompt.slice(0,34)))).json();
            assert(works.items.some(w=>w.id===image.id));
            await page.locator('.dock [data-target="works"]').click();
            await page.locator('.works-search').fill(prompt.slice(0,34));
            await page.locator(`.work-card[data-work-id="${image.id}"]`).waitFor({timeout:30000});
            await page.screenshot({path:path.join(output,'minimax-workbench-works.png')});
            report.job={id:job.id,status:job.status,workflow:job.workflow,steps:job.steps,seed:job.seed,size:job.size,imageId:image.id,referenceCount:job.reference_count};
            report.continueEdit=true;report.worksVerified=true;
        }
        report.posts=posts;assert.deepEqual(errors,[]);assert.deepEqual(missing,[]);
        fs.writeFileSync(path.join(output,'minimax-workbench-live.json'),JSON.stringify(report,null,2));
        console.log(JSON.stringify(report));
    }catch(error){console.log(JSON.stringify({errors,missing,posts,active:await page.locator('.page.active').getAttribute('data-page')}));throw error;}
    finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
