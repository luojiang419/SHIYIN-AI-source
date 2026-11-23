// 上传即时预览回归：画布新建/填充上传节点立即显示本机预览，保存不写入 blob 地址，上传完成后换成服务端缩略图。
// 用法：以独立 CANVAS_DATA_DIR 启动后端；CANVAS_UPLOAD_TEST_URL 指定地址，CANVAS_UPLOAD_SAMPLE 可指定大图路径。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const base=process.env.CANVAS_UPLOAD_TEST_URL||'http://127.0.0.1:8981';
function samplePath(){
    if(process.env.CANVAS_UPLOAD_SAMPLE) return path.resolve(process.env.CANVAS_UPLOAD_SAMPLE);
    // 默认生成一张 4000×3000 的 PNG（无压缩块体积较大，模拟真实大图）。
    const file=path.join(os.tmpdir(),'canvas-upload-sample.png');
    if(!fs.existsSync(file)){
        const {PNG}=(()=>{try{return require('pngjs');}catch(e){return {};}})();
        if(!PNG) throw new Error('请设置 CANVAS_UPLOAD_SAMPLE 指向一张大图');
        const png=new PNG({width:4000,height:3000});png.data.fill(180);fs.writeFileSync(file,PNG.sync.write(png));
    }
    return file;
}
(async()=>{
    const sample=samplePath();
    const browser=await chromium.launch();
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    const saves=[];page.on('request',r=>{if(r.method()==='PUT'&&/\/api\/canvases\//.test(r.url()))saves.push(r.postData()||'');});
    try{
        const credentials={account:'uploadperf',password:'upload-perf'};
        if((await page.request.post(base+'/api/account/register',{data:credentials})).status()!==201) assert.equal((await page.request.post(base+'/api/account/login',{data:credentials})).status(),200);
        const {canvas}=await (await page.request.post(base+'/api/canvases',{data:{title:'上传即时预览验收',kind:'classic'}})).json();
        await page.goto(`${base}/static/canvas.html?id=${encodeURIComponent(canvas.id)}`);
        await page.waitForFunction(()=>typeof uploadImages==='function'&&eval('canvas?.id'));
        await page.evaluate(()=>{const input=document.createElement('input');input.type='file';input.id='upload-test-input';input.multiple=true;document.body.appendChild(input);});
        // 人为延迟响应，避免快速后端在检查本机预览前已经完成上传。
        await page.route('**/api/ai/upload',async route=>{await new Promise(resolve=>setTimeout(resolve,2000));await route.continue();});
        await page.setInputFiles('#upload-test-input',sample);
        const timing=await page.evaluate(async()=>{
            const files=document.getElementById('upload-test-input').files;
            const start=performance.now();const out={};
            const task=uploadImages(files).then(created=>{out.uploaded=Math.round(performance.now()-start);out.id=created?.[0]?.id;});
            const until=async(check,limit=60000)=>{while(performance.now()-start<limit){const value=check();if(value)return value;await new Promise(r=>setTimeout(r,15));}return null;};
            const blobImg=await until(()=>[...document.querySelectorAll('.node.canvas-upload-pending img')].find(img=>img.src.startsWith('blob:')&&img.complete&&img.naturalWidth>0));
            out.localPreview=blobImg?Math.round(performance.now()-start):null;
            out.pendingUrlDuringUpload=eval('nodes').find(node=>node._uploadPending)?.url??null;
            out.pendingSerialized=JSON.stringify(serializableCanvasNodes()).includes('blob:');
            await task;
            const node=eval('nodes').find(item=>item.id===out.id);
            out.urlAfterUpload=node?.url||'';
            const swapped=await until(()=>{const el=document.querySelector(`.node[data-id="${out.id}"]`);const img=el?.querySelector('img');return !node._uploadPending&&img&&img.src.includes('/api/media-preview')&&img.complete&&img.naturalWidth>0;});
            out.serverPreview=swapped?Math.round(performance.now()-start):null;
            // 填充已有空白上传节点。
            const blank={id:'upload-blank',type:'image',x:900,y:200,url:'',name:''};eval('nodes').push(blank);render();
            const originalRender=window.render;
            const originalFetch=window.fetch;
            const originalRefresh=window.refreshCanvasNodeUploadPreview;
            const fillSteps=[];
            let fillRenders=0;
            window.render=(...args)=>{fillRenders++;return originalRender(...args);};
            window.fetch=(url,...args)=>{
                if(url==='/api/ai/upload')fillSteps.push('request');
                return originalFetch(url,...args);
            };
            window.refreshCanvasNodeUploadPreview=(...args)=>{
                fillSteps.push('preview');
                return originalRefresh(...args);
            };
            const startFill=performance.now();
            const fill=fillImageNode('upload-blank',files);
            const fillLocal=await until(()=>document.querySelector('.node[data-id="upload-blank"] img[src^="blob:"]'));
            out.fillLocalPreview=fillLocal?Math.round(performance.now()-startFill):null;
            out.rendersBeforeCommit=fillRenders;
            await fill;
            out.fillUrl=eval('nodes').find(item=>item.id==='upload-blank')?.url||'';
            const fillSwapped=await until(()=>document.querySelector('.node[data-id="upload-blank"] img[src*="/api/media-preview"]'));
            out.fillSwapped=Boolean(fillSwapped);
            out.fillRenders=fillRenders;
            out.fillSteps=fillSteps;
            window.render=originalRender;
            window.fetch=originalFetch;
            window.refreshCanvasNodeUploadPreview=originalRefresh;
            return out;
        });
        await page.waitForTimeout(1500);
        assert.ok(timing.localPreview!==null&&timing.localPreview<1500,`本机预览未及时出现：${timing.localPreview}`);
        assert.equal(timing.pendingUrlDuringUpload,'','上传完成前节点地址不应写入 blob');
        assert.equal(timing.pendingSerialized,false,'保存数据包含 blob 地址');
        assert.match(timing.urlAfterUpload,/^\/assets\/input\/ai_ref_/,'上传完成后未写回服务端地址');
        assert.ok(timing.serverPreview!==null,'未换成服务端缩略图');
        assert.ok(timing.fillLocalPreview!==null&&timing.fillLocalPreview<1500,'上传节点未立即显示本机预览');
        assert.match(timing.fillUrl,/^\/assets\/input\/ai_ref_/,'上传节点未写回服务端地址');
        assert.equal(timing.fillSwapped,true,'上传节点未换成服务端缩略图');
        assert.equal(timing.rendersBeforeCommit,0,'本机预览触发全画布重绘');
        assert.equal(timing.fillRenders,1,'全画布刷新应只由原图提交触发');
        assert.deepEqual(timing.fillSteps.slice(0,2),['request','preview'],'文件选择回调应先发出上传请求');
        assert.ok(saves.length>0&&saves.every(body=>!body.includes('blob:')),'保存请求包含 blob 地址');
        assert.deepEqual(errors,[],'页面脚本错误');
        console.log(JSON.stringify({ok:true,sample:path.basename(sample),...timing}));
    } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exit(1);});
