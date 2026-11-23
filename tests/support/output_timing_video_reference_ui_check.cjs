// 隔离画布服务：验证真实拖拽菜单、引用提交和输出耗时恢复，不调用外部生成 API。
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

(async () => {
    const base = process.argv[2] || 'http://127.0.0.1:3028';
    const out = process.argv[3] || '.codex-tmp/output-timing-video-reference';
    fs.mkdirSync(out, {recursive:true});
    const browser = await chromium.launch({headless:true, channel:'chrome'});
    const errors = [], requests = [];
    try {
        const page = await browser.newPage({viewport:{width:1600,height:1100}});
        page.on('pageerror', error => errors.push(error.message));
        await page.route('**/api/canvas-video', async route => {
            requests.push(route.request().postDataJSON());
            await route.fulfill({json:{videos:[{url:'/fixture-result.mp4',kind:'video'}]}});
        });
        await page.goto(`${base}/static/canvas.html?id=output-timing-${Date.now()}`);
        await page.waitForSelector('.poseReplicate-node');
        await page.evaluate(() => {
            nodes.splice(0,nodes.length); connections.splice(0,connections.length);
            nodes.push({id:'source-video',type:'image',url:'/fixture-source.mp4',kind:'video',name:'source.mp4',x:0,y:0,w:450});
            nodes.push({id:'timing-output',type:'output',x:0,y:420,w:450,images:[
                {url:'/fixture.png',kind:'image',runMs:152000,viewed:true},
                {url:'/fixture-source.mp4',kind:'video',runMs:65000,viewed:true}
            ]});
            viewport.x=60;viewport.y=45;viewport.scale=1;render();
        });
        const pills = page.locator('[data-id="timing-output"] .output-time-pill');
        assert.deepEqual(await pills.allTextContents(), ['2m 32s','1m 05s']);
        // 从真实输出端口拖到空白处并点击新增选项。
        const port = await page.locator('[data-id="source-video"] .port.out').boundingBox();
        await page.mouse.move(port.x+port.width/2,port.y+port.height/2);
        await page.mouse.down();
        await page.mouse.move(800,250,{steps:12});
        await page.mouse.up();
        const create = page.locator('#linkCreateMenu [data-link-create="video"]');
        await create.waitFor({state:'visible'});
        assert.equal(await create.innerText(),'视频生成');
        assert.equal(await create.getAttribute('data-link-input-role'),'reference-video');
        await create.click();
        const createdId = await page.evaluate(() => {
            const link = connections.find(item => item.from==='source-video');
            if(!link || link.inputRole!=='reference-video') throw new Error('未连接视频参考端口');
            const node = nodes.find(item => item.id===link.to);
            node.apiProvider='custom';node.model='private-video';node.prompt='参考视频继续生成';
            render();
            return node.id;
        });
        assert.deepEqual(await page.evaluate(id => generatorSources(nodes.find(n=>n.id===id)).flatMap(s=>s.refs).map(r=>r.url),createdId), ['/fixture-source.mp4']);
        await page.evaluate(id => runVideoNode(id),createdId);
        assert.equal(requests.length,1);
        assert.deepEqual(requests[0].videos,['/fixture-source.mp4']);
        // 已生成 video 节点也有相同菜单选项，且耗时在预览后保留。
        assert.deepEqual(await page.evaluate(id => linkCreateOptions({originId:id,originKind:'out'}).find(o=>o.type==='video'),createdId),
            {type:'video',label:'视频生成',icon:'clapperboard',inputRole:'reference-video'});
        const generatedPort = await page.locator(`[data-id="${createdId}"] .port.out`).boundingBox();
        await page.mouse.move(generatedPort.x+generatedPort.width/2,generatedPort.y+generatedPort.height/2);
        await page.mouse.down();
        await page.mouse.move(1250,760,{steps:12});
        await page.mouse.up();
        await create.waitFor({state:'visible'});
        await create.click();
        assert.deepEqual(await page.evaluate(id => {
            const link=connections.find(c=>c.from===id && nodes.find(n=>n.id===c.to)?.type==='video');
            return {role:link?.inputRole,refs:generatorSources(nodes.find(n=>n.id===link?.to)).flatMap(s=>s.refs).map(r=>r.url)};
        },createdId),{role:'reference-video',refs:['/fixture-result.mp4']});
        await page.evaluate(() => markOutputViewed(nodes.find(n=>n.id==='timing-output'),'/fixture.png'));
        assert.deepEqual(await pills.allTextContents(), ['2m 32s','1m 05s']);
        // 模拟逐张回填：计时只在该结果首次出现时冻结，补齐服务器耗时会更新已有 DOM。
        const timing = await page.evaluate(() => {
            const node=CanvasLookbookNode.createNode({});
            node.lookbookAutoRepair=true;CanvasLookbookNode.normalize(node);
            if(node.lookbookAutoRepair) throw new Error('旧画布修复仍开启');
            const output=nodes.find(n=>n.id==='timing-output');
            output._pending=[{id:'fixture-pending',canvasTaskId:'fixture-lookbook',lookbookGroupId:'fixture-group',lookbookSlotIndex:1,lookbookTotal:1,startedAt:nowMs()-8000,run:{node:{id:'missing'}}}];
            const task={partial_result:{image_items:[{url:'/fixture.png?shot=1',shot_index:1}],candidate_total:1}};
            syncEcommerceLookbookPartial('fixture-lookbook',task);render();
            const first=output.images.find(i=>i.lookbookTaskId==='fixture-lookbook').runMs;
            output._pending[0].startedAt-=60000;
            syncEcommerceLookbookPartial('fixture-lookbook',task);
            const second=output.images.find(i=>i.lookbookTaskId==='fixture-lookbook').runMs;
            task.partial_result.image_items[0].generation_elapsed_seconds=12.5;
            syncEcommerceLookbookPartial('fixture-lookbook',task);refreshOutputNodeContent(output);
            const domDuration=document.querySelector('[data-output-url="/fixture.png?shot=1"] .output-time-pill').textContent;
            output._pending=[];render();
            return {first,second,final:output.images.find(i=>i.lookbookTaskId==='fixture-lookbook').runMs,domDuration};
        });
        assert.equal(timing.first,timing.second);
        assert.equal(timing.final,12500);
        assert.equal(timing.domDuration,'13s');
        assert.deepEqual(await pills.allTextContents(),['2m 32s','1m 05s','13s']);
        // 复现用户10m46总等待却显示1m26：服务端时间须覆盖分镜与质检，且不受页面计时重置影响。
        const totalTiming = await page.evaluate(() => {
            const output=nodes.find(n=>n.id==='timing-output');
            output._pending=[{id:'total-pending',canvasTaskId:'total-lookbook',canvasTaskType:'ecommerce-lookbook',lookbookGroupId:'total-group',lookbookSlotIndex:1,lookbookTotal:1,startedAt:nowMs()-1000,run:{node:{id:'missing'}}}];
            const created=1792035341.0508049;
            const result={images:['/fixture.png?total=1'],image_items:[{url:'/fixture.png?total=1',shot_index:1,generation_elapsed_seconds:85.766}],candidate_total:1,generation_completed_at:created+595.128};
            const task={status:'running',created_at:created,partial_result:result};
            syncEcommerceLookbookPartial('total-lookbook',task);render();
            const first=output.images.find(i=>i.lookbookTaskId==='total-lookbook').runMs;
            output._pending[0].startedAt-=60000;
            syncEcommerceLookbookPartial('total-lookbook',task);
            const repeated=output.images.find(i=>i.lookbookTaskId==='total-lookbook').runMs;
            completeEcommerceLookbookTask('total-lookbook',{status:'succeeded',created_at:created,updated_at:created+646.1903,result});
            const item=output.images.find(i=>i.lookbookTaskId==='total-lookbook');
            const pill=document.querySelector('[data-output-url="/fixture.png?total=1"] .output-time-pill');
            // 输出转接复制也必须保留两种耗时口径。
            const copy={images:[]};appendOutputImages(copy,[item]);
            return {first,repeated,final:item.runMs,image:item.lookbookImageRunMs,text:pill.textContent,title:pill.title,copied:copy.images[0]};
        });
        assert.equal(totalTiming.first,totalTiming.repeated);
        assert.ok(Math.abs(totalTiming.final-646190.3)<1);
        assert.equal(totalTiming.image,85766);
        assert.equal(totalTiming.text,'10m 46s');
        assert.match(totalTiming.title,/总耗时.*本图生图耗时 1m 26s/);
        assert.equal(totalTiming.copied.lookbookTotalRunMs,totalTiming.final);
        assert.equal(totalTiming.copied.lookbookImageRunMs,85766);
        await page.evaluate(()=>saveCanvas());
        await page.reload();
        await page.waitForSelector('[data-id="timing-output"] .output-time-pill');
        assert.deepEqual(await pills.allTextContents(),['2m 32s','1m 05s','13s','10m 46s']);
        assert.match(await pills.last().getAttribute('title'),/总耗时.*本图生图耗时 1m 26s/);
        assert.equal(await page.evaluate(id=>connections.find(c=>c.to===id)?.inputRole,createdId),'reference-video');
        await page.screenshot({path:path.join(out,'output-timing-and-reference.png')});
        assert.deepEqual(errors,[]);
        fs.writeFileSync(path.join(out,'results.json'),JSON.stringify({requests,timing,totalTiming,errors,persistence:true},null,2));
        console.log(JSON.stringify({requests:requests.length,timing,totalTiming,errors,persistence:true}));
    } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
