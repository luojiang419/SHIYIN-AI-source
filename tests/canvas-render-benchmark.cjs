// 任务333 C0：固定种子500节点/1000连线，真实画布事件+CDP指标；相同脚本用于前后对照。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const base=process.env.CANVAS_BENCHMARK_TEST_URL||'http://127.0.0.1:8993';
(async()=>{
    const browser=await chromium.launch();
    try {
        const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
        const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
        const credentials={account:'renderbench',password:'renderbench-test'};
        if((await page.request.post(base+'/api/account/register',{data:credentials})).status()!==201)await page.request.post(base+'/api/account/login',{data:credentials});
        const created=await page.request.post(base+'/api/canvases',{data:{title:'任务333合成性能画布',kind:'classic'}});
        assert.equal(created.status(),200);const {canvas}=await created.json();
        await page.goto(`${base}/static/canvas.html?id=${canvas.id}`);
        await page.waitForFunction(()=>window.CanvasEngine?.active&&eval('canvas?.id'));
        await page.waitForTimeout(500);
        const fixture=await page.evaluate(async()=>{
            stopCanvasRemotePolling();
            const image=document.createElement('canvas');image.width=image.height=96;image.getContext('2d').fillRect(0,0,96,96);
            const form=new FormData();form.append('files',await new Promise(r=>image.toBlob(r,'image/png')),'bench.png');
            const url=(await (await fetch('/api/ai/upload',{method:'POST',body:form})).json()).files[0].url;
            let seed=333;const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
            nodes=Array.from({length:500},(_,i)=>({id:'bench-'+i,type:['image','text','generator','video','output'][i%5],
                x:(i%25)*360+rand()*8,y:Math.floor(i/25)*340+rand()*8,w:300,h:280,
                url:i%5===0?url:undefined,text:'固定种子文字节点 '+i,title:'性能节点 '+i,images:[],natural_w:96,natural_h:96}));
            connections=Array.from({length:1000},(_,i)=>({id:'link-'+i,from:'bench-'+(i%500),to:'bench-'+((i*17+13)%500)}));
            viewport.x=30;viewport.y=30;viewport.scale=.45;render();applyViewport();
            window.__benchNodes=nodes;window.__benchLinks=connections;
            return {nodes:nodes.length,connections:connections.length};
        });
        // 走实际保存API并保留同一份合成夹具，供离线复测。
        await page.evaluate(()=>saveCanvas());
        await page.waitForTimeout(500);
        const cdp=await context.newCDPSession(page);await cdp.send('Performance.enable');
        let layers=0;cdp.on('LayerTree.layerTreeDidChange',e=>{layers=e.layers?.length||layers;});await cdp.send('LayerTree.enable');
        const metrics=async()=>Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m=>[m.name,m.value]));
        const report={fixture,scenarios:{}};const traceEvents=[];cdp.on('Tracing.dataCollected',e=>traceEvents.push(...e.value));
        for(const kind of ['pan','zoom','drag']){
            await page.evaluate(()=>{viewport.x=30;viewport.y=30;viewport.scale=.45;applyViewport();});
            await page.waitForTimeout(300);const before=await metrics();
            if(kind==='zoom'&&process.env.CANVAS_BENCHMARK_TRACE)await cdp.send('Tracing.start',{categories:'devtools.timeline,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.stack',transferMode:'ReportEvents'});
            const timings=await page.evaluate(async kind=>{
                const times=[];let last=performance.now();const count=kind==='zoom'?30:60;
                const rect=board.getBoundingClientRect();const x=rect.left+120,y=rect.top+120;
                const surface=document.querySelector('#canvasEngineRoot > div');
                const initial={x:viewport.x,k:viewport.scale,nodeX:nodes[0].x};
                const pointer=(type,px,py,target=window)=>target.dispatchEvent(new PointerEvent(type,{bubbles:true,clientX:px,clientY:py,button:0,buttons:1,pointerId:333,pointerType:'mouse'}));
                const mouse=(type,x,y,target=board,extra={})=>target.dispatchEvent(new MouseEvent(type,{bubbles:true,clientX:x,clientY:y,button:0,buttons:1,...extra}));
                if(kind==='pan'){window.dispatchEvent(new KeyboardEvent('keydown',{code:'Space',key:' ',bubbles:true}));surface.setPointerCapture=()=>{};pointer('pointerdown',x,y,surface);}
                if(kind==='drag'){
                    const node=canvasNodeDomIndex.get('bench-0');const head=node?.querySelector('.node-header,.node-head')||node;
                    mouse('mousedown',x,y,head);mouse('mousemove',x+8,y+8,document);
                }
                for(let i=0;i<count;i++){
                    await new Promise(r=>requestAnimationFrame(r));const now=performance.now();times.push(now-last);last=now;
                    if(kind==='zoom')surface.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,clientX:x,clientY:y,deltaY:38}));
                    else if(kind==='pan')pointer('pointermove',x+i*3,y+i*1.5);
                    else mouse('mousemove',x+i*3,y+i*1.5,document);
                }
                if(kind==='pan'){pointer('pointerup',x+180,y+90);window.dispatchEvent(new KeyboardEvent('keyup',{code:'Space',key:' ',bubbles:true}));}else mouse('mouseup',x+180,y+90,document,{buttons:0});
                await new Promise(r=>requestAnimationFrame(r));
                times.sort((a,b)=>a-b);
                return {p50:times[Math.floor(times.length*.5)],p95:times[Math.floor(times.length*.95)],mounted:document.querySelectorAll('#nodes .node').length,scale:viewport.scale,changed:kind==='pan'?viewport.x!==initial.x:kind==='zoom'?viewport.scale!==initial.k:nodes[0].x!==initial.nodeX};
            },kind);
            assert.ok(timings.changed,kind+'手势未改变画布状态');
            const after=await metrics();report.scenarios[kind]={...timings,layers};
            for(const key of ['TaskDuration','LayoutCount','RecalcStyleCount'])report.scenarios[kind][key]=after[key]-before[key];
            if(kind==='zoom'&&process.env.CANVAS_BENCHMARK_TRACE){const complete=new Promise(resolve=>cdp.once('Tracing.tracingComplete',resolve));await cdp.send('Tracing.end');await complete;fs.writeFileSync(process.env.CANVAS_BENCHMARK_TRACE,JSON.stringify({traceEvents}));}
        }
        assert.deepEqual(errors,[]);
        if(process.env.CANVAS_BENCHMARK_ENFORCE==='1')for(const value of Object.values(report.scenarios))assert.ok(value.p95<33,JSON.stringify(report));
        if(process.env.CANVAS_BENCHMARK_OUTPUT)fs.writeFileSync(process.env.CANVAS_BENCHMARK_OUTPUT,JSON.stringify(report,null,2));
        console.log(JSON.stringify(report));
    } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
