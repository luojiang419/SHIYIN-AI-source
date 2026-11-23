// 真实隔离画布：模拟慢提交及并发完成，不访问用户数据或付费生成接口。
const {chromium} = require('playwright');
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../..');
const base = 'http://127.0.0.1:3073';
const webRoot = process.env.IMAGE_REPEAT_WEB_ROOT ? path.resolve(process.env.IMAGE_REPEAT_WEB_ROOT) : null;
const output = path.join(root, '本地资料/测试记录/323-图片重复生成', webRoot ? 'installed' : 'source');

(async () => {
    fs.mkdirSync(output, {recursive:true});
    const fixture = spawn('python', ['tests/support/canvas_startup_fixture.py', '--port', '3073', '--config-delay', '0', '--capability-delay', '0'], {cwd:root, windowsHide:true, stdio:'ignore'});
    let browser;
    const submissions = [], states = new Map(), errors = [], results = [];
    try {
        for(let i=0;i<100;i++) {
            try { if((await fetch(base+'/fixture-state')).ok) break; } catch {}
            await new Promise(resolve=>setTimeout(resolve,100));
        }
        browser = await chromium.launch({headless:true});
        const page = await browser.newPage({viewport:{width:1500,height:1000}});
        page.on('pageerror',error=>errors.push(error.message));
        if(webRoot) await page.route('**/static/**',route=>{
            const file=path.resolve(webRoot,decodeURIComponent(new URL(route.request().url()).pathname).slice('/static/'.length));
            if(!file.startsWith(webRoot+path.sep)||!fs.existsSync(file)) return route.fulfill({status:404,body:''});
            return route.fulfill({path:file});
        });
        await page.route('**/repeat-ref.svg',route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="768" height="1024"><rect width="768" height="1024" fill="#ddd"/><circle cx="384" cy="230" r="100" fill="#777"/><path d="M230 390H538L500 940H410L384 660L358 940H268Z" fill="#555"/></svg>'}));
        // 可传旧脚本路径复现修复前的失败；默认使用当前源码。
        if(process.argv[2]) await page.route('**/static/js/canvas.js?*',route=>route.fulfill({path:path.resolve(process.argv[2])}));
        await page.route('**/api/canvas-image-tasks', async route=>{
            const index = submissions.length + 1;
            const submission = {route, payload:route.request().postDataJSON(), index};
            submissions.push(submission);
            if(index===1) {
                states.set('task-1', 'succeeded');
                await route.fulfill({json:{task_id:'task-1'}});
            }
        });
        await page.route('**/api/canvas-image-tasks/*',route=>{
            const id = new URL(route.request().url()).pathname.split('/').pop();
            return route.fulfill({json:{status:states.get(id)||'running', result:{images:[`/fixture.png?result=${id}`]}}});
        });
        await page.goto(base+'/static/canvas.html?id=image-repeat-'+Date.now());
        await page.waitForFunction(()=>window.CanvasEngine?.active&&typeof canvas!=='undefined'&&canvas&&!window.canvasEntryOverlay);
        await page.evaluate(()=>{
            selected.clear();
            nodes=[
                {id:'ref',type:'image',x:0,y:0,url:'/repeat-ref.svg',name:'reference.svg',width:768,height:1024},
                {id:'gen',type:'generator',x:470,y:0,apiProvider:'custom',model:'private-image',ratio:'source',resolution:'2k',count:1,prompt:'保留参考人物，测试重复生成'}
            ];
            connections=[{id:'ref-link',from:'ref',to:'gen'}];
            viewport={x:30,y:60,scale:.7};render();applyViewport();
        });
        const generate=page.locator('.node[data-id="gen"] .gen-btn');
        const snapshot=()=>page.evaluate(()=>{
            const out=nodes.find(node=>node.type==='output');
            return {images:out?.images?.length||0, pending:out?._pending?.length||0,
                cards:document.querySelectorAll('.platform-group-pending [data-pending-id]').length,
                status:nodes.find(node=>node.id==='gen').runStatus,
                active:typeof activeCanvasImagePendingIds==='undefined'?null:activeCanvasImagePendingIds.size};
        });
        await generate.click();
        await page.waitForFunction(()=>nodes.find(node=>node.type==='output')?.images?.length===1);
        results.push({stage:'first-complete',...await snapshot()});
        // 第一轮的解锁计时器也必须结束，模拟用户完成后正常再次点击。
        await page.waitForTimeout(2200);
        await generate.click();
        await page.waitForFunction(()=>nodes.find(node=>node.type==='output')?._pending?.length===1);
        await page.waitForTimeout(2400);
        await page.evaluate(()=>refreshOutputTimer());
        const slow=await snapshot();results.push({stage:'second-slow-submit',...slow});
        assert.equal(slow.pending,1,'第二轮超过两秒仍未返回任务编号时，占位被误删');
        assert.ok(slow.cards>=1,'第二轮占位没有显示');
        assert.equal(slow.images,1,'重复生成不应删除原结果');
        await page.screenshot({path:path.join(output,'第二轮慢提交占位.png')});
        assert.equal(submissions.length,2);
        states.set('task-2','running');
        await submissions[1].route.fulfill({json:{task_id:'task-2'}});
        await page.waitForFunction(()=>nodes.find(node=>node.type==='output')?._pending?.[0]?.canvasTaskId==='task-2');
        await generate.click();
        await page.waitForFunction(()=>nodes.find(node=>node.type==='output')?._pending?.length===2);
        // 第三轮还在提交，第二轮先完成，会把源节点状态重新置为 done。
        states.set('task-2','succeeded');
        await page.waitForFunction(()=>nodes.find(node=>node.type==='output')?.images?.length===2);
        await page.waitForTimeout(2300);
        await page.evaluate(()=>refreshOutputTimer());
        const overlap=await snapshot();results.push({stage:'older-task-completed',...overlap});
        assert.equal(overlap.pending,1,'旧任务完成误删了新任务尚未取得编号的占位');
        assert.ok(overlap.cards>=1);
        assert.equal(submissions.length,3);
        states.set('task-3','succeeded');
        await submissions[2].route.fulfill({json:{task_id:'task-3'}});
        await page.waitForFunction(()=>nodes.find(node=>node.type==='output')?.images?.length===3&&activeCanvasImagePendingIds.size===0);
        results.push({stage:'three-results',...await snapshot()});
        await page.screenshot({path:path.join(output,'三轮完成结果.png')});
        assert.ok(submissions.every(item=>item.payload.size===submissions[0].payload.size),'适配比例的请求尺寸不一致');
        assert.equal(submissions[0].payload.size,'1536x2048','3:4 参考图应按 2K 长边适配');
        await generate.click();
        await page.waitForFunction(()=>nodes.find(node=>node.type==='output')?._pending?.length===1);
        // 等待请求到达，之后拒绝提交，验证活动记录和占位均收敛。
        await page.waitForTimeout(100);
        assert.equal(submissions.length,4);
        await submissions[3].route.fulfill({status:503,json:{detail:'fixture submit failed'}});
        await page.waitForFunction(()=>nodes.find(node=>node.id==='gen').runStatus==='failed'&&activeCanvasImagePendingIds.size===0);
        const failed=await snapshot();results.push({stage:'submit-failed',...failed});
        assert.equal(failed.pending,0);assert.equal(failed.images,3);
        const cleanup=await page.evaluate(()=>{
            const gen=nodes.find(node=>node.id==='gen'),out=nodes.find(node=>node.type==='output');
            gen.running=false;gen.runStatus='done';
            out._pending=[
                {id:'stale',run:{node:{id:'gen'}}},
                {id:'resumable',canvasTaskId:'saved-task',run:{node:{id:'gen'}}},
                {id:'recoverable',recoverTaskId:'upstream-task',run:{node:{id:'gen'}}}
            ];
            pruneCompletedOrphanOutputPending();
            const retained=out._pending.map(item=>item.id);
            out._pending=[];refreshRunNodes(gen,out);scheduleSave();
            return retained;
        });
        assert.deepEqual(cleanup,['resumable','recoverable']);
        assert.deepEqual(errors,[]);
        const report={results,requestSizes:submissions.map(item=>item.payload.size),cleanup,errors};
        fs.writeFileSync(path.join(output,'verification.json'),JSON.stringify(report,null,2));
        console.log(JSON.stringify(report));
    } finally {
        // 关闭隔离上下文会取消仍被挂起的模拟请求。
        await browser?.close();fixture.kill();
    }
})().catch(error=>{console.error(error);process.exitCode=1;});
