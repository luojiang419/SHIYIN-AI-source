const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const base=process.env.CANVAS_FRAME_TEST_URL||'http://127.0.0.1:8993';
(async()=>{
    const browser=await chromium.launch();
    try{
        const page=await browser.newPage({viewport:{width:1440,height:900},serviceWorkers:'block'});
        const credentials={account:'framework333',password:'framework-test'};
        if((await page.request.post(base+'/api/account/register',{data:credentials})).status()!==201)await page.request.post(base+'/api/account/login',{data:credentials});
        const {canvas}=await (await page.request.post(base+'/api/canvases',{data:{title:'每帧工作验收',kind:'classic'}})).json();
        await page.goto(base+'/static/canvas.html?id='+canvas.id);await page.waitForFunction(()=>window.CanvasEngine?.active&&eval('canvas?.id')&&!canvasEntryPreparing);
        const during=await page.evaluate(async()=>{
            stopCanvasRemotePolling();let writes=0,reads=0,rects=0;
            const put=Storage.prototype.setItem,get=Storage.prototype.getItem,rect=board.getBoundingClientRect.bind(board);
            Storage.prototype.setItem=function(k,...args){if(k===CANVAS_SESSION_VIEWPORTS_KEY)writes++;return put.call(this,k,...args);};
            Storage.prototype.getItem=function(k){if(k===CANVAS_SESSION_VIEWPORTS_KEY)reads++;return get.call(this,k);};
            board.getBoundingClientRect=()=>{rects++;return rect();};
            window.__frameProbe={counts:()=>({writes,reads,rects}),restore(){Storage.prototype.setItem=put;Storage.prototype.getItem=get;board.getBoundingClientRect=rect;}};
            for(let i=0;i<60;i++){viewport.x=i;applyViewport();scheduleViewportSave();await new Promise(r=>requestAnimationFrame(r));}
            return __frameProbe.counts();
        });
        assert.equal(during.writes,0,'平移过程中写sessionStorage');assert.ok(during.rects<=3,'每帧读取画布尺寸: '+during.rects);
        await page.waitForTimeout(300);
        const after=await page.evaluate(()=>{const value=__frameProbe.counts();__frameProbe.restore();return value;});
        assert.equal(after.writes,1,'平移结束应只保存一次');
        const hover=await page.evaluate(()=>{
            let reads=0;const original=document.elementFromPoint.bind(document);document.elementFromPoint=(...args)=>{reads++;return original(...args);};
            selectDrag={};updateConnectionHoverFromMouse({clientX:10,clientY:10,target:board});selectDrag=null;document.elementFromPoint=original;return reads;
        });assert.equal(hover,0,'框选仍采样连线悬停');
        console.log(JSON.stringify({ok:true,during,after,hover}));
    }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
