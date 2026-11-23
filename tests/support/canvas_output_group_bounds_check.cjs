// 隔离画布：验证生成占位与完成媒体始终处于平台组边界内，不调用生成接口。
const {chromium} = require('playwright');
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../..');
const base = 'http://127.0.0.1:3067';
const output = path.join(root, '.codex-tmp/output-group-bounds');
(async () => {
    fs.mkdirSync(output, {recursive:true});
    const fixture = spawn('python', ['tests/support/canvas_startup_fixture.py', '--port', '3067', '--config-delay', '0', '--capability-delay', '0'], {cwd:root, windowsHide:true, stdio:'ignore'});
    let browser;
    try {
        for(let i=0;i<100;i++) {
            try { if((await fetch(base+'/fixture-state')).ok) break; } catch {}
            await new Promise(resolve=>setTimeout(resolve,100));
        }
        browser = await chromium.launch({headless:true});
        const page = await browser.newPage({viewport:{width:1500,height:1100}});
        const errors=[];page.on('pageerror',e=>errors.push(e.message));
        if(process.argv[2]) {
            const webRoot=path.resolve(process.argv[2]);
            await page.route('**/static/**', async route=>{
                const file=path.resolve(webRoot,decodeURIComponent(new URL(route.request().url()).pathname).slice('/static/'.length));
                if(!file.startsWith(webRoot+path.sep)||!fs.existsSync(file))return route.fulfill({status:404,body:''});
                await route.fulfill({path:file});
            });
        }
        await page.goto(base+'/static/canvas.html?id=production-output-bounds-'+Date.now());
        await page.waitForFunction(()=>window.CanvasEngine?.active&&typeof canvas!=='undefined'&&canvas&&!window.canvasEntryOverlay);
        const results=[];
        for(const scenario of [{images:0,pending:2},{images:0,pending:1},{images:0,pending:7},{images:1,pending:1},{images:2,pending:5},{images:7,pending:0},{images:0,pending:0},{images:0,pending:2,incremental:true},{images:1,pending:1,incremental:true},{images:2,pending:0,incremental:true},{images:0,pending:2,legacyHeight:0},{images:0,pending:2,legacyHeight:180},{images:1,pending:2,legacyHeight:180}]) {
            await page.evaluate(({images,pending,incremental,legacyHeight})=>{
                selected.clear();connections=[];
                if(!incremental)nodes=[{id:'out',type:'output',x:0,y:0,w:460,images:[],_pending:[]}];
                const out=nodes.find(n=>n.id==='out');
                out.images=Array.from({length:images},(_,i)=>({url:'/fixture.png?i='+i}));
                out._pending=Array.from({length:pending},(_,i)=>({id:'slot-'+i,startedAt:nowMs(),canvasTaskType:'ecommerce-lookbook',lookbookSlotIndex:i+1,lookbookTotal:pending}));
                if(legacyHeight!==undefined)Object.assign(out,{w:556,h:legacyHeight||undefined,platformLayoutVersion:1,platformPendingCount:pending});
                if(incremental)refreshOutputNodeContent(out);
                viewport={x:60,y:60,scale:.7};render();applyViewport();
            },scenario);
            await page.waitForTimeout(250);
            const bounds=await page.evaluate(()=>{
                const node=nodes.find(n=>n.id==='out'),el=document.querySelector('.platform-output-group');
                const rect=el.getBoundingClientRect(),shell=el.querySelector('.node-visual-shell').getBoundingClientRect();
                const cards=[...el.querySelectorAll('.platform-group-pending .output-img-wrap'),...(node.items||[]).map(id=>canvasNodeDomIndex.get(id)).filter(Boolean)];
                const inside=cards.every(card=>{const r=card.getBoundingClientRect();return r.left>=rect.left&&r.right<=rect.right+1&&r.top>=rect.top+42*viewport.scale&&r.bottom<=rect.bottom+1;});
                const rects=cards.map(card=>card.getBoundingClientRect());
                const noOverlap=rects.every((a,i)=>rects.every((b,j)=>i===j||a.right<=b.left+1||b.right<=a.left+1||a.bottom<=b.top+1||b.bottom<=a.top+1));
                return {inside,noOverlap,height:node.h,domHeight:rect.height,shellHeight:shell.height,cardCount:cards.length,pendingTop:el.querySelector('.platform-group-pending')?.style.top};
            });
            results.push({scenario,...bounds});
            if(scenario.images===0&&scenario.pending===2)await page.screenshot({path:path.join(output,'two-pending.png')});
        }
        const handle=await page.locator('.platform-output-group .resize-handle').boundingBox();
        await page.mouse.move(handle.x+handle.width/2,handle.y+handle.height/2);
        await page.mouse.down();await page.mouse.move(handle.x+handle.width/2+45,handle.y+handle.height/2,{steps:5});
        const resize=await page.evaluate(()=>{
            const out=nodes.find(n=>n.id==='out');
            return {height:out.h,autoHeight:classicNodeLayoutLimits(out).autoHeight};
        });
        await page.mouse.up();
        await page.mouse.move(1400,600);
        const shrinkHandle=await page.locator('.platform-output-group .resize-handle').boundingBox();
        await page.mouse.move(shrinkHandle.x+shrinkHandle.width/2,shrinkHandle.y+shrinkHandle.height/2);
        await page.mouse.down();await page.mouse.move(80,100,{steps:5});
        const shrink=await page.evaluate(()=>{
            const out=nodes.find(n=>n.id==='out'),limits=classicNodeLayoutLimits(out);
            return {passed:out.h>=limits.minHeight&&out.w>=limits.minWidth,height:out.h,width:out.w};
        });
        await page.mouse.up();
        await page.route('**/api/group-order-lab/status',route=>route.fulfill({json:{isolated:true,generation_enabled:false}}));
        await page.addScriptTag({path:path.join(root,'tests/support/platform_group_production_cases.js')});
        const compatibility=await page.evaluate(()=>runPlatformGroupProductionCases());
        fs.writeFileSync(path.join(output,'verification.json'),JSON.stringify({results,resize,shrink,compatibility,errors},null,2));
        console.log(JSON.stringify({results,resize,shrink,compatibility,errors}));
        assert.ok(results.every(r=>r.inside&&r.noOverlap&&r.cardCount===r.scenario.images+r.scenario.pending),'平台组卡片越界或重叠');
        assert.ok(Number.isFinite(resize.height)&&!resize.autoHeight,'输出组调整尺寸时丢失高度');
        assert.ok(shrink.passed,'输出组缩小后小于内容边界');
        assert.deepEqual(errors,[]);
    } finally { await browser?.close();fixture.kill(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
