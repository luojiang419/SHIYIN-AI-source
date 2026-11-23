// 任务333 B3/B4：配置不变不重建、仅重建依赖类型；交互中推迟远程合并。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const base=process.env.CANVAS_REMOTE_TEST_URL||'http://127.0.0.1:8993';
(async()=>{
    const browser=await chromium.launch();
    try{
        const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
        const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
        const credentials={account:'remotemerge',password:'remotemerge-test'};
        if((await page.request.post(base+'/api/account/register',{data:credentials})).status()!==201)await page.request.post(base+'/api/account/login',{data:credentials});
        const {canvas}=await (await page.request.post(base+'/api/canvases',{data:{title:'远程合并验收',kind:'classic'}})).json();
        await page.goto(base+'/static/canvas.html?id='+canvas.id);
        await page.waitForFunction(()=>window.CanvasEngine?.active&&eval('canvas?.id')&&!canvasEntryPreparing);
        await page.evaluate(async()=>{
            stopCanvasRemotePolling();viewport.x=30;viewport.y=30;viewport.scale=1;
            nodes=[{id:'static',type:'image',name:'素材',x:0,y:0,w:240,h:260},
                {id:'text',type:'text',text:'保留文字',x:280,y:0,w:200},
                {id:'dependent',type:'generator',title:'模型节点',x:560,y:0,w:300,h:500}];
            connections=[];render();applyViewport();scheduleSave();clearTimeout(saveTimer);saveTimer=null;await saveCanvas();
            window.__cfg=await CanvasStartup.readConfig();applyCanvasRuntimeConfig(__cfg);render();
        });
        await page.waitForTimeout(300);
        const config=await page.evaluate(()=>{
            const old=new Map(nodes.map(n=>[n.id,canvasNodeDomIndex.get(n.id)]));const revision=canvasConfigRevision;
            applyCanvasRuntimeConfig(JSON.parse(JSON.stringify(__cfg)));render();
            const unchanged=nodes.every(n=>old.get(n.id)===canvasNodeDomIndex.get(n.id));
            const sameRevision=revision===canvasConfigRevision;
            const next=JSON.parse(JSON.stringify(__cfg));next.image_models=[...(next.image_models||[]),'task333-test-model'];
            applyCanvasRuntimeConfig(next);render();
            return {unchanged,sameRevision,changed:Object.fromEntries(nodes.map(n=>[n.id,old.get(n.id)!==canvasNodeDomIndex.get(n.id)]))};
        });
        assert.ok(config.unchanged&&config.sameRevision,JSON.stringify(config));
        assert.deepEqual(config.changed,{static:false,text:false,dependent:true});
        await page.evaluate(()=>{applyCanvasRuntimeConfig(__cfg);render();});
        // B页真正保存一个节点，A页保持在交互状态；同步只能排队。
        await page.waitForFunction(()=>!savingCanvasNow&&!saveCanvasAgain&&!localCanvasDirty);
        const saved=await (await page.request.get(base+'/api/canvases/'+canvas.id)).json();
        assert.ok(saved.canvas.nodes.some(n=>n.id==='dependent'),'A页测试夹具尚未保存: '+JSON.stringify({revision:saved.canvas.revision,ids:saved.canvas.nodes.map(n=>n.id)}));
        const other=await context.newPage();await other.goto(base+'/static/canvas.html?id='+canvas.id);
        await other.waitForFunction(()=>window.CanvasEngine?.active&&eval('canvas?.id')&&!canvasEntryPreparing&&nodes.some(n=>n.id==='dependent'));
        await page.evaluate(()=>{
            window.__before=new Map(nodes.map(n=>[n.id,{node:n,dom:canvasNodeDomIndex.get(n.id)}]));
            dragBoard={x:0,y:0};
        });
        await other.evaluate(async()=>{nodes.find(n=>n.id==='dependent').title='B页修改';scheduleSave();clearTimeout(saveTimer);saveTimer=null;await saveCanvas();});
        await other.waitForFunction(()=>!savingCanvasNow&&!saveCanvasAgain&&!localCanvasDirty);
        await page.evaluate(async()=>{const r=await fetch('/api/canvases/'+canvas.id);const data=await r.json();window.__remote=data.canvas;applyRemoteCanvasData(data.canvas);});
        assert.equal(await page.evaluate(()=>nodes.find(n=>n.id==='dependent').title),'模型节点','交互中提前应用了远程数据');
        await page.evaluate(()=>{dragBoard=null;applyRemoteCanvasData(__remote);});
        const merged=await page.evaluate(()=>({title:nodes.find(n=>n.id==='dependent').title,
            retained:Object.fromEntries(nodes.map(n=>[n.id,{node:n===__before.get(n.id).node,dom:canvasNodeDomIndex.get(n.id)===__before.get(n.id).dom}]))}));
        assert.equal(merged.title,'B页修改');
        assert.deepEqual(merged.retained,{static:{node:true,dom:true},text:{node:true,dom:true},dependent:{node:false,dom:false}});
        assert.deepEqual(errors,[]);console.log(JSON.stringify({ok:true,config,merged}));
    }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
