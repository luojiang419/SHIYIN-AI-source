// 任务331第二批：节点因 revision 变化/失效重建时复用已解码 <img>，输出组刷新不再成组闪白。
// 用法：先按避坑指南以独立 CANVAS_DATA_DIR 启动源码后端，再设置 CANVAS_REDRAW_TEST_URL 运行。
// 设置 CANVAS_TEST_BASELINE_DIR 时用该目录下的旧版 canvas.js 等文件替换页面脚本，用于对照修复前行为。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const base=process.env.CANVAS_REDRAW_TEST_URL||'http://127.0.0.1:8991';
const baselineDir=process.env.CANVAS_TEST_BASELINE_DIR||'';
const baselineFiles={'/static/js/canvas.js':'canvas.js','/static/js/canvas-platform-groups.js':'canvas-platform-groups.js',
    '/static/js/canvas-group-motion.js':'canvas-group-motion.js','/static/vendor/js/infinite-canvas-engine.js':'infinite-canvas-engine.js'};
// Playwright 启用 page.route 后会关闭 HTTP/内存缓存；主流程不拦截缩略图，按真实缓存行为计数请求。
async function routeBaseline(page){
    if(!baselineDir) return;
    await page.route(url=>Boolean(baselineFiles[url.pathname]),route=>route.fulfill({contentType:'application/javascript',
        body:fs.readFileSync(path.join(baselineDir,baselineFiles[new URL(route.request().url()).pathname]))}));
}
const frames=(page,n)=>page.evaluate(n=>new Promise(resolve=>{let left=n;const step=()=>(--left<=0?resolve():requestAnimationFrame(step));requestAnimationFrame(step);}),n);
(async()=>{
    const browser=await chromium.launch();
    // Service Worker 会绕过 page.route 并自带缓存，测试中禁用。
    const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
    const page=await context.newPage();
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    const previews=[];page.on('request',r=>{if(new URL(r.url()).pathname==='/api/media-preview') previews.push(r.url());});
    try{
        await routeBaseline(page);
        const credentials={account:'redraw',password:'redraw-test'};
        const registered=await page.request.post(base+'/api/account/register',{data:credentials});
        if(registered.status()!==201) assert.equal((await page.request.post(base+'/api/account/login',{data:credentials})).status(),200,'测试账号登录失败');
        const created=await page.request.post(base+'/api/canvases',{data:{title:'重建复用图片隔离验收',kind:'classic'}});
        assert.equal(created.status(),200,'创建隔离画布失败');
        const {canvas}=await created.json();
        await page.goto(`${base}/static/canvas.html?id=${encodeURIComponent(canvas.id)}`);
        await page.waitForFunction(()=>typeof renderLinks==='function'&&window.CanvasEngine?.active&&eval('canvas?.id'));
        await page.waitForTimeout(600);
        // 在页面内生成 5 张不同颜色的图片并上传到隔离数据目录。
        const urls=await page.evaluate(async()=>{
            const form=new FormData();
            for(const [index,color] of ['#d33','#3a3','#33d','#dd3','#3dd'].entries()){
                const c=document.createElement('canvas');c.width=96;c.height=96;
                const ctx=c.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,96,96);ctx.fillStyle='#fff';ctx.fillText(String(index),40,50);
                form.append('files',await new Promise(resolve=>c.toBlob(resolve,'image/png')),`redraw-${index}.png`);
            }
            const response=await fetch('/api/ai/upload',{method:'POST',body:form});
            return (await response.json()).files.map(item=>item.url);
        });
        assert.equal(urls.length,5,'上传测试图片失败');
        await page.evaluate(urls=>{
            stopCanvasRemotePolling();
            viewport.x=40;viewport.y=40;viewport.scale=1;applyViewport();
            nodes=[
                {id:'img-a',type:'image',url:urls[0],name:'a.png',x:0,y:0,w:260,h:300},
                {id:'out-g',type:'output',title:'输出组',images:urls.slice(1,4).map(url=>({url})),x:320,y:0,w:600,h:600}
            ];
            connections=[];
            syncGeneratorInputs();
            render();
        },urls);
        await page.waitForFunction(()=>{const imgs=[...document.querySelectorAll('#nodes .image-node img')];return imgs.length>=4&&imgs.every(img=>img.complete&&img.naturalWidth>0);},null,{timeout:20000});
        await frames(page,3);
        await page.waitForTimeout(300);
        const setup=await page.evaluate(()=>{
            const out=nodes.find(n=>n.id==='out-g');
            window.__outFirstChild=out.items[0];
            window.__imgIds=[...document.querySelectorAll('#nodes .image-node')].map(el=>el.dataset.id);
            window.__originalImages=new Map(window.__imgIds.map(id=>[id,canvasNodeDomIndex.get(id).querySelector('img')]));
            return {members:(out.items||[]).length,images:window.__imgIds.length};
        });
        assert.ok(setup.members>=3,`输出组未生成成员图片节点: ${JSON.stringify(setup)}`);
        const before=previews.length;
        const scenarios={
            full:'render()',
            refreshNodes:'refreshNodes(全部图片与输出组)',
            invalidate:'CanvasEngine.invalidate + render',
            refreshOutput:'CanvasPlatformGroups.refreshOutput(输出组)',
            refreshOutputOne:'输出组单个子项变化',
            config:'canvasConfigRevision++ 后全部 revision 变化',
            offscreen:'离屏卸载后失效再回到视口'
        };
        const results={};
        for(const kind of Object.keys(scenarios)){
            results[kind]=await page.evaluate(async kind=>{
                const ids=[...window.__imgIds,'out-g'];
                const frames=n=>new Promise(resolve=>{let left=n;const step=()=>(--left<=0?resolve():requestAnimationFrame(step));requestAnimationFrame(step);});
                const rebuilt=new Map(ids.map(id=>[id,canvasNodeDomIndex.get(id)]));
                if(kind==='full') render();
                else if(kind==='refreshNodes') refreshNodes(ids);
                else if(kind==='invalidate'){ CanvasEngine.invalidate(ids); render(); }
                else if(kind==='refreshOutput') CanvasPlatformGroups.refreshOutput(nodes.find(n=>n.id==='out-g'));
                else if(kind==='refreshOutputOne'){const out=nodes.find(n=>n.id==='out-g');out.images[0].name='单项名称变化';CanvasPlatformGroups.refreshOutput(out);}
                else if(kind==='config'){ canvasConfigRevision++; render(); }
                else {
                    viewport.x=-200000;applyViewport();await frames(3);
                    const unmounted=ids.every(id=>!canvasNodeDomIndex.get(id));
                    CanvasEngine.invalidate(ids);render();
                    viewport.x=40;applyViewport();await frames(3);
                    if(!unmounted) return {error:'节点未离屏卸载'};
                }
                await frames(3);
                return window.__imgIds.map(id=>{
                    const el=canvasNodeDomIndex.get(id), img=el?.querySelector('img'), original=window.__originalImages.get(id);
                    return {id,sameImg:img===original,rebuilt:el!==rebuilt.get(id),connected:original.isConnected,ready:original.complete&&original.naturalWidth>0};
                });
            },kind);
            const list=results[kind];
            assert.ok(Array.isArray(list),`${scenarios[kind]}: ${JSON.stringify(list)}`);
            assert.ok(list.every(item=>item.sameImg&&item.connected&&item.ready),`${scenarios[kind]} 未复用已解码图片: ${JSON.stringify(list)}`);
        }
        // 失效类场景必须真的重建了节点外壳，才能证明复用来自重建路径。
        for(const kind of ['refreshNodes','invalidate','offscreen']) assert.ok(results[kind].every(item=>item.rebuilt),`${scenarios[kind]} 未重建节点，测试无效`);
        // refreshOutput 只失效输出组及其成员，独立图片节点保持原样。
        assert.ok(results.refreshOutput.every(item=>!item.rebuilt),`${scenarios.refreshOutput} 重建范围不符: ${JSON.stringify(results.refreshOutput)}`);
        assert.ok(results.config.every(item=>!item.rebuilt),'配置版本不应重建素材图片');
        const first=await page.evaluate(()=>__outFirstChild);
        assert.ok(results.refreshOutputOne.every(item=>item.rebuilt===(item.id===first)),'仅变化的输出子项应重建');
        await page.waitForTimeout(400);
        const redrawRequests=previews.length-before;
        assert.equal(redrawRequests,0,`未变化的缩略图被重新请求: ${previews.slice(before).join(', ')}`);

        // 更换资源时不能复用旧图片；加载中的新图片在再次重建时保留且不重复请求。
        let releasePending=null, replacementRequests=0;
        const replaced=encodeURIComponent(urls[4]);
        await page.route(url=>url.pathname==='/api/media-preview'&&url.search.includes(replaced),async route=>{
            replacementRequests++;
            await new Promise(resolve=>{releasePending=resolve;});
            await route.continue();
        });
        await page.evaluate(url=>{nodes.find(n=>n.id==='img-a').url=url;refreshNodes(['img-a']);},urls[4]);
        assert.equal(await page.evaluate(()=>window.__originalImages.get('img-a').isConnected),false,'不同资源复用了旧图片');
        await page.waitForFunction(()=>canvasNodeDomIndex.get('img-a')?.querySelector('img')?.dataset.previewState==='loading');
        await page.evaluate(()=>{window.__pendingImage=canvasNodeDomIndex.get('img-a').querySelector('img');refreshNodes(['img-a']);});
        await frames(page,2);
        assert.ok(await page.evaluate(()=>window.__pendingImage.isConnected),'重建丢弃了加载中的图片');
        await page.waitForFunction(()=>Boolean(window.__pendingImage),null,{timeout:5000});
        for(let i=0;i<50&&!releasePending;i++) await page.waitForTimeout(100);
        releasePending?.();
        await page.waitForFunction(()=>canvasNodeDomIndex.get('img-a')?.querySelector('img')?.naturalWidth>0,null,{timeout:15000});
        assert.equal(replacementRequests,1,'加载中重建重复请求了新资源');

        // 暂存只跟随引擎离屏缓存；节点删除后不残留旧元素。
        const leak=await page.evaluate(async()=>{
            const sizeWithNodes=detachedClassicNodeElements.size;
            nodes=[];connections=[];render();
            await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
            return {sizeWithNodes,sizeAfterDelete:detachedClassicNodeElements.size,cached:CanvasEngine.stats().cached};
        });
        assert.equal(leak.sizeAfterDelete,0,`删除节点后暂存未清理: ${JSON.stringify(leak)}`);
        assert.deepEqual(errors,[],'页面脚本错误');
        console.log(JSON.stringify({ok:true,setup,redrawRequests,replacementRequests,leak}));
    } finally {
        await browser.close();
    }
})().catch(error=>{console.error(error);process.exit(1);});
