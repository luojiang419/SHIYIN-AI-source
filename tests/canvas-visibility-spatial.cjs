const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const base=process.env.CANVAS_SPATIAL_TEST_URL||'http://127.0.0.1:8993';
(async()=>{
    const browser=await chromium.launch();
    try{
        const page=await browser.newPage({viewport:{width:1440,height:900},serviceWorkers:'block'});
        const credentials={account:'spatial333',password:'spatial-test'};
        if((await page.request.post(base+'/api/account/register',{data:credentials})).status()!==201)await page.request.post(base+'/api/account/login',{data:credentials});
        const {canvas}=await (await page.request.post(base+'/api/canvases',{data:{title:'空间可见性验收',kind:'classic'}})).json();
        await page.goto(base+'/static/canvas.html?id='+canvas.id);await page.waitForFunction(()=>window.CanvasEngine?.active&&eval('canvas?.id')&&!canvasEntryPreparing);
        await page.evaluate(()=>{
            stopCanvasRemotePolling();nodes=Array.from({length:500},(_,i)=>({id:'spatial-'+i,type:i%5?'image':'generator',x:i%25*400,y:Math.floor(i/25)*400,w:300,h:300}));
            connections=[];viewport.x=30;viewport.y=30;viewport.scale=1;render();applyViewport();
            const original=Element.prototype.querySelectorAll;let reads=0;
            Element.prototype.querySelectorAll=function(selector){if(selector==='video,audio')reads++;return original.call(this,selector);};
            window.__spatialProbe={count:()=>reads,restore:()=>{Element.prototype.querySelectorAll=original;}};
        });
        const views=[[30,30,1],[-800,-400,1],[-1600,-1200,.5],[-3200,-2000,.3],[-50,-80,2],[-1000,-900,.7]];
        for(const view of views){
            await page.evaluate(([x,y,k])=>{viewport.x=x;viewport.y=y;viewport.scale=k;applyViewport();},view);await page.waitForTimeout(150);
            const result=await page.evaluate(()=>{
                const r=board.getBoundingClientRect(),left=-viewport.x/viewport.scale-280,top=-viewport.y/viewport.scale-280,right=left+r.width/viewport.scale+560,bottom=top+r.height/viewport.scale+560;
                const expected=nodes.filter(n=>{const s=CanvasEngineBridge.nodeSize(n);return n.x+s.w>left&&n.x<right&&n.y+s.h>top&&n.y<bottom;}).map(n=>n.id).sort();
                return {expected,actual:CanvasEngine.visibleIds().sort()};
            });assert.deepEqual(result.actual,result.expected,'空间查询与矩形基准不一致 '+view);
        }
        const queries=await page.evaluate(()=>{const n=__spatialProbe.count();__spatialProbe.restore();return n;});
        assert.equal(queries,0,'平移逐节点查询video/audio: '+queries);
        const pinned=await page.evaluate(async()=>{
            viewport.x=30;viewport.y=30;viewport.scale=1;applyViewport();await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
            const el=canvasNodeDomIndex.get('spatial-0'),media=document.createElement('video');Object.defineProperty(media,'paused',{value:false,configurable:true});el.append(media);media.dispatchEvent(new Event('play'));
            viewport.x=-5000;applyViewport();await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
            const retained=CanvasEngine.visibleIds().includes('spatial-0')&&el.isConnected;
            Object.defineProperty(media,'paused',{value:true});media.dispatchEvent(new Event('pause'));CanvasEngine.refreshVisibility();
            return retained;
        });assert.ok(pinned,'离屏播放节点被卸载');
        console.log(JSON.stringify({ok:true,views:views.length,queries,pinned}));
    }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
