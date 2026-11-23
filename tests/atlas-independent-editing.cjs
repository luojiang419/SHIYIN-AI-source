// 正式页面及 HTTP：生成提交在途时跨图上传、编辑、并发提交、完成和取消。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1560,height:1050}}),errors=[],failures=[],runs=[],cancels=[];
    page.setDefaultTimeout(25000);
    page.on('pageerror',error=>errors.push(error.message));
    page.on('response',response=>{if(response.url().includes('/api/atlas/')&&response.status()>=400)failures.push([response.status(),response.url()]);});
    const releases=[];
    await page.route('**/jobs/*/run',async route=>{
      runs.push(route.request().url().split('/').at(-2));
      await new Promise(resolve=>releases.push(resolve));
      await route.continue();
    });
    page.on('request',request=>{if(request.url().endsWith('/cancel'))cancels.push(request.url().split('/').at(-2));});
    await page.goto(process.env.ATLAS_TEST_URL||'http://127.0.0.1:8975/');
    await page.waitForFunction(()=>window.atlasLocalEditor&&window.atlasLocalHost&&!document.querySelector('#templateInput').disabled);
    const file=path.resolve('atlas-reconstruct-vision/atlas-architecture-package/reference.jpg');
    const add=async()=>{
      const previous=await page.evaluate(()=>atlasLocalHost.getDocument()?.document_id);
      await page.locator('#templateInput').setInputFiles(file);
      await page.waitForFunction(id=>atlasLocalHost.getDocument()?.document_id!==id&&!document.querySelector('#templateInput').disabled,previous);
      return page.evaluate(()=>atlasLocalHost.getDocument().document_id);
    };
    const edit=async prompt=>{
      await page.evaluate(async()=>{
        slots.length=0;slots.push({id:'01',key:'manual-1',name:'编辑区域',meta:'scene',x:10,y:10,w:160,h:200,z:1,ai:{protected_boxes:[]}});
        state.selected=0;build();select(0,false);await atlasLocalHost.saveDocument();await atlasLocalEditor.open('SLOT_01',500,250);
      });
      await page.locator('#atlasLocalPrompt').fill(prompt);
      await page.evaluate(()=>{const target=document.querySelector('#atlasLocalTarget');target.value='region';target.dispatchEvent(new Event('change'));});
    };
    const start=async count=>{
      await page.evaluate(()=>{atlasLocalEditor.close();void atlasLocalHost.runBatch().catch(console.error);});
      await page.waitForFunction(()=>!document.querySelector('#templateInput').disabled&&document.querySelector('#renderBtn').disabled);
      await assertEventually(()=>runs.length===count);
    };
    const switchTo=async id=>{await page.evaluate(async id=>{await atlasLocalHost.openDocument(id);await atlasLocalEditor.reload(id);},id);};
    const a=await add();await edit('A 图：只改为蓝色');await start(1);
    assert.equal(await page.locator('.design-tab-add').isEnabled(),true);
    const b=await add();assert.notEqual(a,b);assert.equal(await page.locator('#renderBtn').isEnabled(),true);
    await edit('B 图：只改为绿色');
    // 不先点保存，切图仍应保留新图草稿，且 A 的生成锁保持。
    await switchTo(a);assert.equal(await page.locator('#renderBtn').isDisabled(),true);
    await switchTo(b);assert.equal(await page.evaluate(()=>atlasLocalEditor.getState().drafts.SLOT_01.prompt),'B 图：只改为绿色');
    await start(2);assert.equal(runs.length,2);
    const snapshot=await page.evaluate(()=>({id:atlasLocalHost.getDocument().document_id,slots:atlasLocalHost.getSlots(),prompt:atlasLocalEditor.getState().drafts.SLOT_01.prompt}));
    releases[0]();
    if(process.env.ATLAS_TEST_SLOW_GENERATION){
      await page.waitForFunction(id=>AtlasGenerationQueue.snapshot().some(job=>(job.parent_job_id||job.job_id)===id&&job.status==='running'),runs[0]);
      const count=await page.locator('.design-tab').count();
      // 真实生成已开始后拖入第三张图，队列与 B 的在途提交保持独立。
      await page.evaluate(async()=>{const blob=await fetch('/reference.jpg').then(r=>r.blob()),transfer=new DataTransfer();transfer.items.add(new File([blob],'拖入设计图.jpg',{type:'image/jpeg'}));document.querySelector('#canvasArea').dispatchEvent(new DragEvent('drop',{dataTransfer:transfer,bubbles:true,cancelable:true}));});
      await page.waitForFunction(n=>document.querySelectorAll('.design-tab').length===n+1&&!document.querySelector('#templateInput').disabled,count);
      assert.notEqual(await page.evaluate(()=>atlasLocalHost.getDocument().document_id),b);
      await switchTo(b);
    }
    await page.waitForFunction(id=>AtlasGenerationQueue.snapshot().some(job=>(job.parent_job_id||job.job_id)===id&&job.status==='succeeded'),runs[0],{timeout:45000});
    assert.deepEqual(await page.evaluate(()=>({id:atlasLocalHost.getDocument().document_id,slots:atlasLocalHost.getSlots(),prompt:atlasLocalEditor.getState().drafts.SLOT_01.prompt})),snapshot);
    assert.equal(await page.locator('#renderBtn').isDisabled(),true);
    assert.equal(await page.locator('#modal').evaluate(el=>el.classList.contains('show')),false);
    // A 完成不能解除 B 的提交锁；同图重复调用不会发出额外请求。
    await page.evaluate(()=>atlasLocalHost.runBatch());assert.equal(runs.length,2);
    releases[1]();
    await page.waitForFunction(()=>!document.querySelector('#renderBtn').disabled&&atlasLocalEditor.getState()?.candidates.some(c=>c.status==='succeeded'),null,{timeout:45000});
    await switchTo(a);await page.waitForFunction(()=>Object.keys(atlasLocalEditor.getState()?.active||{}).length===1);
    assert.equal(await page.evaluate(()=>atlasLocalEditor.getState().drafts.SLOT_01.prompt),'A 图：只改为蓝色');
    // 同时有历史任务时取消只针对当前图，并支持关闭正在提交的标签。
    await start(3);await switchTo(b);await start(4);
    await page.evaluate(()=>atlasLocalHost.cancelBatch());assert.deepEqual(cancels,[runs[3]]);
    await switchTo(a);
    await page.locator('.design-tab-wrap.active .design-tab-close').click();
    await page.waitForFunction(id=>atlasLocalHost.getDocument()?.document_id===id,b);
    releases[2]();releases[3]();
    await page.waitForFunction(ids=>ids.every(id=>AtlasGenerationQueue.snapshot().some(j=>(j.parent_job_id||j.job_id)===id&&!['running','queued','prepared'].includes(j.status))),runs.slice(2),{timeout:45000});
    assert.equal(await page.evaluate(()=>atlasLocalHost.getDocument().document_id),b);
    await page.reload();await page.waitForFunction(()=>window.atlasLocalEditor?.getState()?.drafts.SLOT_01?.prompt==='B 图：只改为绿色');
    assert.deepEqual(errors,[]);assert.deepEqual(failures,[]);
    const out=process.env.ATLAS_TEST_OUTPUT||'本地资料/测试记录/20261104-Atlas并行编辑';await fs.mkdir(out,{recursive:true});
    await page.screenshot({path:path.join(out,'independent-editing.png')});
    const result={status:'passed',documents:[a,b],runs,cancels,uploadDuringSubmission:true,unsavedDraftPreserved:true,parallelJobs:true,backgroundCompletionIsolated:true,duplicatePrevented:true,closeRunningTab:true,reloadRecovery:true,pageErrors:errors,apiFailures:failures};
    await fs.writeFile(path.join(out,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
async function assertEventually(check){for(let i=0;i<250;i++){if(check())return;await new Promise(r=>setTimeout(r,100));}assert.ok(check());}
