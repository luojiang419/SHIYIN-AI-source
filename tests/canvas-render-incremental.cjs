const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const base=process.env.CANVAS_INCREMENTAL_TEST_URL||'http://127.0.0.1:8993';
(async()=>{
    const browser=await chromium.launch();
    try{
        const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
        const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
        const credentials={account:'incremental333',password:'incremental-test'};
        if((await page.request.post(base+'/api/account/register',{data:credentials})).status()!==201)await page.request.post(base+'/api/account/login',{data:credentials});
        const {canvas}=await (await page.request.post(base+'/api/canvases',{data:{title:'增量热路径验收',kind:'classic'}})).json();
        await page.goto(base+'/static/canvas.html?id='+canvas.id);await page.waitForFunction(()=>window.CanvasEngine?.active&&eval('canvas?.id'));
        const index=await page.evaluate(()=>{
            stopCanvasRemotePolling();
            nodes=Array.from({length:500},(_,i)=>({id:'n'+i,type:'generator',x:i%25*300,y:Math.floor(i/25)*300,w:260,h:260}));
            connections=Array.from({length:1000},(_,i)=>({id:'c'+i,from:'n'+i%500,to:'n'+((i*7+1)%500)}));
            render();rebuildClassicConnectionModelIndexes();classicConnectionDirtyIds.clear();
            let scans=0;const original=connections.forEach;connections.forEach=function(...args){scans++;return original.apply(this,args);};
            markClassicConnectionsDirtyForNodes(['n0']);connections.forEach=original;
            const actual=[...classicConnectionDirtyIds].sort();const expected=connections.filter(c=>c.from==='n0'||c.to==='n0').map(c=>c.id).sort();
            const a=canvasPortIndexKey('n0','out'),b=canvasPortIndexKey('n1','out');portPoint('n0','out');portPoint('n1','out');
            let keyScans=0;const keys=canvasPortGeometryIndex.keys;canvasPortGeometryIndex.keys=function(){keyScans++;return keys.call(this);};
            invalidateCanvasGeometry(['n0']);canvasPortGeometryIndex.keys=keys;
            return {scans,keyScans,actual,expected,invalidated:!canvasPortGeometryIndex.has(a),retained:canvasPortGeometryIndex.has(b)};
        });
        assert.deepEqual(index.actual,index.expected);assert.equal(index.scans,0,'单节点移动遍历了全部连线');
        assert.equal(index.keyScans,0,'单节点失效遍历了全部端口几何');assert.ok(index.invalidated&&index.retained);
        await page.evaluate(()=>document.fonts.ready);await page.waitForTimeout(1500);
        const cdp=await context.newCDPSession(page);await cdp.send('Performance.enable');
        const layouts=async()=>((await cdp.send('Performance.getMetrics')).metrics.find(m=>m.name==='LayoutCount').value);
        const traces=[];cdp.on('Tracing.dataCollected',e=>traces.push(...e.value));
        if(process.env.CANVAS_INCREMENTAL_TRACE)await cdp.send('Tracing.start',{categories:'devtools.timeline,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.stack',transferMode:'ReportEvents'});
        const before=await layouts();
        await page.evaluate(()=>{
            nodes=Array.from({length:200},(_,i)=>({id:'text'+i,type:'text',text:'布局测量 '+i,x:i%20*120,y:Math.floor(i/20)*80,w:100,textWrapWidth:100,textStyle:{size:16}}));
            connections=[];viewport.x=20;viewport.y=20;viewport.scale=.5;render();applyViewport();
        });await page.waitForTimeout(250);
        const initialLayouts=await layouts()-before;
        const beforeRepeat=await layouts();await page.evaluate(()=>render());await page.waitForTimeout(100);
        const repeatLayouts=await layouts()-beforeRepeat;
        if(process.env.CANVAS_INCREMENTAL_TRACE){const complete=new Promise(r=>cdp.once('Tracing.tracingComplete',r));await cdp.send('Tracing.end');await complete;require('node:fs').writeFileSync(process.env.CANVAS_INCREMENTAL_TRACE,JSON.stringify({traceEvents:traces}));}
        assert.ok(initialLayouts<=8,`200个文字节点产生${initialLayouts}次Layout`);
        assert.ok(repeatLayouts<=2,`未变化的文字节点产生${repeatLayouts}次Layout`);
        const patch=await page.evaluate(()=>{
            nodes=[{id:'image',type:'image',url:'/assets/input/test.png',x:0,y:0,w:200,h:260},
                {id:'generator',type:'generator',x:350,y:0,w:300,h:500}];connections=[];viewport.scale=1;render();applyViewport();
            const untouched=canvasNodeDomIndex.get('image');let renders=0;const original=window.render;window.render=(...args)=>{renders++;return original(...args);};
            connections.push({id:'new-link',from:'image',to:'generator'});markClassicConnectionStructureDirty();syncGeneratorInputs();
            patchCanvasNodeCreates([],['generator']);window.render=original;
            return {renders,retained:untouched===canvasNodeDomIndex.get('image'),links:document.querySelectorAll('#links .link-hit').length};
        });
        assert.equal(patch.renders,0,'创建连线调用了整次render');assert.ok(patch.retained);assert.equal(patch.links,1);
        assert.deepEqual(errors,[]);console.log(JSON.stringify({ok:true,index,initialLayouts,repeatLayouts,patch}));
    }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
