// 隔离画布内验证多轮追加、乱序返回、编号、失败和恢复；不调用外部生成服务。
const {chromium} = require('playwright');
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname,'../..');
const base = 'http://127.0.0.1:3074';
const output = path.join(root,'本地资料/产出/验证输出/multi-view-append');
(async()=>{
    fs.mkdirSync(output,{recursive:true});
    const fixture = spawn('python',['tests/support/canvas_startup_fixture.py','--port','3074','--config-delay','0','--capability-delay','0'],{cwd:root,windowsHide:true,stdio:'ignore'});
    let browser;
    try {
        for(let i=0;i<100;i++) {try {if((await fetch(base+'/fixture-state')).ok) break;} catch {} await new Promise(resolve=>setTimeout(resolve,100));}
        browser = await chromium.launch({headless:true});
        const page = await browser.newPage({viewport:{width:1800,height:1200}}), errors=[];
        page.on('pageerror',error=>errors.push(error.message));
        if(process.argv[2]){
            const web = path.resolve(process.argv[2]);
            await page.route('**/static/**',route=>{
                const file=path.resolve(web,decodeURIComponent(new URL(route.request().url()).pathname).slice('/static/'.length));
                return file.startsWith(web+path.sep)&&fs.existsSync(file) ? route.fulfill({path:file}) : route.fulfill({status:404});
            });
        }
        await page.route('**/api/canvas-image-tasks/**',route=>route.fulfill({json:{status:'running'}}));
        await page.goto(base+'/static/canvas.html?id=append-'+Date.now());
        await page.waitForFunction(()=>window.CanvasEngine?.active && typeof canvas!=='undefined' && canvas && !window.canvasEntryOverlay);
        const id = await page.evaluate(()=>{
            nodes=[];connections=[];selected.clear();
            const node=addMultiViewNode({x:0,y:0});
            nodes.push({id:'model',type:'image',x:-600,y:0,url:'/static/images/logo.png'});
            connections.push({id:'model-link',from:'model',to:node.id,inputRole:'model-front'});
            const out=outputForNode(node,780,true);out.images=[{url:'/static/images/logo.png?old=1'}];
            viewport={x:60,y:100,scale:.7};render();applyViewport();
            window.appendRequests=[];window.appendDeferred={};window.appendRuns=[];
            createCanvasImageTask=async payload=>{appendRequests.push(payload);return {task_id:'mock-'+appendRequests.length};};
            waitCanvasImageTaskResult=id=>new Promise((resolve,reject)=>appendDeferred[id]={resolve,reject});
            return node.id;
        });
        const node = page.locator(`[data-id="${id}"]`);
        await node.locator('[data-multi-view-output="detail"]').check();
        await node.locator('[data-multi-view-run]').click();
        await page.waitForFunction(()=>Object.keys(appendDeferred).length===2);
        const state = ()=>page.evaluate(id=>{
            const source=nodes.find(n=>n.id===id),out=nodes.find(n=>n.type==='output');
            const pending=[...document.querySelectorAll(`[data-id="${out.id}"] [data-pending-id]`)].map(el=>({id:el.dataset.pendingId,number:el.querySelector('.canvas-group-number')?.textContent}));
            const images=out.items.map(id=>nodes.find(n=>n.id===id)).filter(n=>n?.type==='image').map(n=>({url:n.url,number:canvasNodeDomIndex.get(n.id)?.querySelector('.canvas-group-number')?.textContent,x:n.x,y:n.y,sequence:n.platformMultiViewSequence}));
            return {images,pending,status:source.multiViewStatus,out:out.id,failed:(out._pending||[]).filter(p=>p.failed).length};
        },id);
        await page.waitForFunction(()=>document.querySelectorAll('.platform-group-pending [data-pending-id]').length===2);
        let current=await state();assert.equal(current.images.length,1);assert.deepEqual(current.pending.map(p=>p.number),['2','3']);
        assert.equal(await node.locator('[data-multi-view-run]').isEnabled(),true);
        assert.equal(await node.locator('[data-multi-view-prompt]').isEnabled(),true);
        assert.equal(await node.locator('[data-multi-view-card="model"] input[type=file]').isEnabled(),true);
        await node.locator('[data-multi-view-output="detail"]').uncheck();
        await node.locator('[data-multi-view-output="back"]').check();
        await node.locator('[data-multi-view-prompt]').fill('第二轮保留黑色配饰');
        await node.locator('[data-multi-view-run]').click();
        await page.waitForFunction(()=>Object.keys(appendDeferred).length===4);
        await page.waitForFunction(()=>document.querySelectorAll('.platform-group-pending [data-pending-id]').length===4);
        current=await state();assert.equal(current.images.length,1);assert.deepEqual(current.pending.map(p=>p.number),['2','3','4','5']);
        const payloads=await page.evaluate(()=>appendRequests);
        assert.doesNotMatch(payloads[0].prompt,/第二轮保留黑色配饰/);assert.match(payloads[2].prompt,/第二轮保留黑色配饰/);
        await page.screenshot({path:path.join(output,process.argv[2]?'installed-pending.png':'source-pending.png')});
        await page.evaluate(()=>{
            appendDeferred['mock-4'].resolve({images:['/static/images/logo.png?new=5']});
            appendDeferred['mock-3'].resolve({images:['/static/images/logo.png?new=4']});
        });
        await page.waitForFunction(()=>nodes.find(n=>n.type==='output').images.length===3);
        current=await state();assert.equal(current.status,'running');assert.deepEqual(current.images.map(p=>p.number),['1','4','5']);
        assert.deepEqual(current.pending.map(p=>p.number),['2','3']);
        await page.evaluate(()=>{
            appendDeferred['mock-2'].reject(new Error('测试细节图失败'));
            appendDeferred['mock-1'].resolve({images:['/static/images/logo.png?new=2']});
        });
        await page.waitForFunction(()=>nodes.find(n=>n.type==='output').images.length===4 && nodes.find(n=>n.type==='multiView').multiViewStatus==='error');
        current=await state();assert.deepEqual(current.images.map(p=>p.number),['1','2','4','5']);assert.equal(current.failed,1);
        assert.deepEqual(current.pending.map(p=>p.number),['3']);
        await page.evaluate(()=>{document.getElementById('errorModal').classList.remove('open');});
        await node.locator('[data-multi-view-output="back"]').uncheck();
        await node.locator('[data-multi-view-run]').click();
        await page.waitForFunction(()=>Object.keys(appendDeferred).length===5);
        await page.evaluate(async()=>{await saveCanvas();});
        await page.waitForFunction(()=>!savingCanvasNow&&!saveCanvasAgain);
        await page.reload();
        await page.waitForFunction(id=>typeof nodes!=='undefined'&&nodes.some(n=>n.id===id),id);
        await page.evaluate(()=>completeCanvasImageTask('mock-5',{images:['/static/images/logo.png?new=6']}));
        await page.waitForFunction(()=>nodes.find(n=>n.type==='output').images.length===5);
        current=await state();assert.deepEqual(current.images.map(p=>p.number),['1','2','4','5','6']);assert.deepEqual(current.pending.map(p=>p.number),['3']);
        const geometry=await page.evaluate(()=>{
            const out=nodes.find(n=>n.type==='output'),entries=[...out.items.map(id=>nodes.find(n=>n.id===id)).filter(n=>n?.type==='image').map(n=>({x:n.x,y:n.y,w:n.w,h:n.h}))];
            const scale=viewport.scale,rect=canvasNodeDomIndex.get(out.id).getBoundingClientRect();
            document.querySelectorAll(`[data-id="${out.id}"] [data-pending-id]`).forEach(el=>{const b=el.getBoundingClientRect();entries.push({x:out.x+(b.x-rect.x)/scale,y:out.y+(b.y-rect.y)/scale,w:b.width/scale,h:b.height/scale});});
            const overlap=entries.some((a,i)=>entries.slice(i+1).some(b=>a.x<b.x+b.w-1&&a.x+a.w>b.x+1&&a.y<b.y+b.h-1&&a.y+a.h>b.y+1));
            return {overlap,contained:entries.every(a=>a.x>=out.x&&a.y>=out.y&&a.x+a.w<=out.x+out.w+1&&a.y+a.h<=out.y+out.h+1)};
        });
        assert.deepEqual(geometry,{overlap:false,contained:true});
        await page.evaluate(()=>document.documentElement.classList.add('theme-dark','studio-theme-dark'));
        await page.screenshot({path:path.join(output,process.argv[2]?'installed-restored.png':'source-restored.png')});
        await page.evaluate(()=>{
            const out=nodes.find(n=>n.type==='output'),pending=out._pending[0];
            completeRecoverPendingOutput(out,pending,{images:['/static/images/logo.png?new=3']});
        });
        await page.waitForFunction(()=>nodes.find(n=>n.type==='output').images.length===6);
        current=await state();assert.deepEqual(current.images.map(p=>p.number),['1','2','3','4','5','6']);assert.equal(current.pending.length,0);
        const fullNumber=await page.evaluate(()=>{
            const out=nodes.find(n=>n.type==='output'),child=nodes.find(n=>n.platformMultiViewSequence===4);
            openOutputLightbox(child.url,out,child.id);return outputGroupNumber.textContent;
        });
        assert.equal(fullNumber,'4');
        await page.evaluate(async id=>{
            closeOutputLightbox();
            createCanvasImageTask=async()=>{throw new Error('测试提交失败，没有任务ID');};
            await runClassicMultiViewNode(id);
            await saveCanvas();
        },id);
        await page.waitForFunction(()=>!savingCanvasNow&&!saveCanvasAgain);
        await page.reload();
        await page.waitForFunction(id=>typeof nodes!=='undefined'&&nodes.some(n=>n.id===id),id);
        current=await state();assert.equal(current.images.length,6);assert.equal(current.failed,1);assert.deepEqual(current.pending.map(p=>p.number),['7']);
        assert.deepEqual(errors,[]);
        const report={cases:['old-results-retained','immediate-numbered-slots','editable-and-append-while-running','snapshot-isolation','out-of-order-replacement','partial-failure','save-reload-and-resume','nonoverlapping-contained-layout','failed-slot-recovery-and-lightbox-number','submission-failure-survives-reload'],state:current,geometry,errors};
        fs.writeFileSync(path.join(output,process.argv[2]?'installed.json':'source.json'),JSON.stringify(report,null,2));
        console.log(JSON.stringify(report));
    } finally {await browser?.close();fixture.kill();}
})().catch(error=>{console.error(error);process.exitCode=1;});
