// 隔离真实画布：验证简洁上传、端口切换、保存恢复和参考语义，不访问外部生成服务。
const {chromium}=require('playwright');
const {spawn}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..'),base='http://127.0.0.1:3070';
const output=path.join(root,'.codex-tmp/multi-view-compact');
(async()=>{
    fs.mkdirSync(output,{recursive:true});
    const fixture=spawn('python',['tests/support/canvas_startup_fixture.py','--port','3070','--config-delay','0','--capability-delay','0'],{cwd:root,windowsHide:true,stdio:'ignore'});
    let browser;
    try {
        for(let i=0;i<100;i++){try{if((await fetch(base+'/fixture-state')).ok)break;}catch{}await new Promise(resolve=>setTimeout(resolve,100));}
        browser=await chromium.launch({headless:true});
        const page=await browser.newPage({viewport:{width:1500,height:1100}}),errors=[],results=[];
        page.on('pageerror',e=>errors.push(e.message));
        if(process.argv[2]){
            const webRoot=path.resolve(process.argv[2]);
            await page.route('**/static/**',async route=>{
                const file=path.resolve(webRoot,decodeURIComponent(new URL(route.request().url()).pathname).slice('/static/'.length));
                if(!file.startsWith(webRoot+path.sep)||!fs.existsSync(file))return route.fulfill({status:404,body:''});
                return route.fulfill({path:file});
            });
        }
        let uploads=0,failUpload=false;
        await page.route('**/api/media-preview?*',route=>route.fulfill({path:path.join(root,'static/assets/camera-reference/angle-eye-front.png')}));
        await page.route('**/api/ai/upload',async route=>{
            uploads++;
            if(failUpload)return route.fulfill({status:500,json:{detail:'fixture upload failed'}});
            const count=(route.request().postDataBuffer().toString().match(/name="files";/g)||[]).length;
            await route.fulfill({json:{files:Array.from({length:count},(_,i)=>({url:`/static/assets/camera-reference/angle-eye-front.png?upload=${uploads}-${i}`,name:`manual-${uploads}-${i}.png`,kind:'image'}))}});
        });
        const canvasId='compact-check-'+Date.now();
        await page.goto(base+'/static/canvas.html?id='+canvasId);
        await page.waitForFunction(()=>window.CanvasEngine?.active&&typeof canvas!=='undefined'&&canvas&&!window.canvasEntryOverlay);
        const id=await page.evaluate(()=>{
            selected.clear();connections=[];nodes=[];
            const node=addMultiViewNode({x:0,y:0});
            nodes.push({id:'linked',type:'image',x:-650,y:0,url:'/static/assets/camera-reference/angle-eye-front.png',name:'原有模特'});
            connections.push({id:'linked-model',from:'linked',to:node.id,inputRole:'model-front'});
            viewport={x:90,y:90,scale:.95};render();applyViewport();return node.id;
        });
        const card=group=>page.locator(`[data-id="${id}"] [data-multi-view-card="${group}"]`);
        const button=mode=>page.locator(`[data-id="${id}"] [data-multi-view-input-mode="${mode}"]`);
        const layout=await page.evaluate(id=>{
            const node=nodes.find(n=>n.id===id),el=canvasNodeDomIndex.get(id),body=el.querySelector('.node-body'),run=el.querySelector('[data-multi-view-run]');
            return {mode:node.multiViewInputMode,height:node.h,cards:el.querySelectorAll('[data-multi-view-card]').length,
                portOpacity:getComputedStyle(el.querySelector('.classic-multi-view-port')).opacity,
                bodyHeight:body.clientHeight,bodyScroll:body.scrollHeight,runInside:run.getBoundingClientRect().bottom<=el.getBoundingClientRect().bottom};
        },id);
        assert.equal(layout.mode,'compact');assert.equal(layout.cards,5);assert.equal(layout.portOpacity,'0');assert.ok(layout.height<800);assert.ok(layout.runInside);
        assert.ok(layout.bodyScroll<=layout.bodyHeight+2,'简洁节点仍需要纵向滚动：'+JSON.stringify(layout));
        results.push({case:'compact-five-categories-and-short-layout',...layout});
        await page.waitForFunction(id=>{const img=canvasNodeDomIndex.get(id).querySelector('.multi-view-upload-slot img');return img?.complete&&img.naturalWidth>0;},id);
        await page.screenshot({path:path.join(output,'compact-empty.png')});
        const png=fs.readFileSync(path.join(root,'static/images/logo.png'));
        const [chooser]=await Promise.all([page.waitForEvent('filechooser'),card('model').locator('[data-multi-view-upload-role]').click()]);
        await chooser.setFiles({name:'model.png',mimeType:'image/png',buffer:png});
        await page.waitForFunction(id=>nodes.find(n=>n.id===id).multiViewManualInputs['model-front']?.length===1,id);
        assert.match(await card('model').locator('.multi-view-input-caption').textContent(),/手动/);
        const refsAfterUpload=await page.evaluate(id=>({url:classicMultiViewInputRefs(nodes.find(n=>n.id===id)).modelFront.url,connections:connections.map(c=>c.id)}),id);
        assert.match(refsAfterUpload.url,/upload=/);assert.ok(refsAfterUpload.connections.includes('linked-model'));
        await button('ports').click();
        assert.equal(await page.locator(`[data-id="${id}"] .classic-multi-view-slot`).count(),13);
        assert.equal(await page.evaluate(id=>nodes.find(n=>n.id===id).h,id),1144);
        await button('compact').click();
        assert.equal(await page.evaluate(id=>nodes.find(n=>n.id===id).h,id),720);
        await card('model').locator('[data-multi-view-remove]').click();
        assert.equal(await page.evaluate(id=>classicMultiViewInputRefs(nodes.find(n=>n.id===id)).modelFront.url,id),'/static/assets/camera-reference/angle-eye-front.png');
        results.push({case:'click-upload-mode-switch-and-connected-reference-recovery',passed:true});
        await card('detail').locator('[data-multi-view-tab="side-detail"]').click();
        await card('detail').locator('input[type=file]').setInputFiles([{name:'side1.png',mimeType:'image/png',buffer:png},{name:'side2.png',mimeType:'image/png',buffer:png}]);
        await page.waitForFunction(id=>classicMultiViewInputRefs(nodes.find(n=>n.id===id)).sideDetails.length===2,id);
        // 用真实 DataTransfer 触发文件、素材及输出图片的 drop 路由。
        await card('accessory').locator('[data-multi-view-upload-role]').evaluate((el,bytes)=>{
            const transfer=new DataTransfer();transfer.items.add(new File([new Uint8Array(bytes)],'bag.png',{type:'image/png'}));
            el.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
        },[...png]);
        await page.waitForFunction(id=>classicMultiViewInputRefs(nodes.find(n=>n.id===id)).accessories.length===1,id);
        await card('upper').locator('[data-multi-view-tab="product-upper-side"]').click();
        await card('upper').locator('[data-multi-view-upload-role]').evaluate(el=>{
            const transfer=new DataTransfer();transfer.setData('application/x-canvas-asset',JSON.stringify({url:'/static/assets/camera-reference/angle-eye-front.png?asset=upper',name:'上装侧面',kind:'image'}));
            el.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
        });
        await page.waitForFunction(id=>classicMultiViewInputRefs(nodes.find(n=>n.id===id)).products['product-upper-side']?.url.includes('asset=upper'),id);
        await card('lower').locator('[data-multi-view-tab="product-lower-back"]').click();
        await card('lower').locator('[data-multi-view-upload-role]').evaluate(el=>{
            const transfer=new DataTransfer();transfer.setData('application/x-canvas-output-image','/static/assets/camera-reference/angle-eye-front.png?output=lower');
            el.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
        });
        await page.waitForFunction(id=>classicMultiViewInputRefs(nodes.find(n=>n.id===id)).products['product-lower-back']?.url.includes('output=lower'),id);
        results.push({case:'multiple-side-details-file-asset-and-output-drops',passed:true});
        await page.waitForFunction(id=>[...canvasNodeDomIndex.get(id).querySelectorAll('.multi-view-upload-slot img')].every(img=>img.complete&&img.naturalWidth>0),id);
        const filledLayout=await page.evaluate(id=>{const body=canvasNodeDomIndex.get(id).querySelector('.node-body');return {height:body.clientHeight,scroll:body.scrollHeight};},id);
        assert.ok(filledLayout.scroll<=filledLayout.height+2,'添加参考后出现纵向滚动：'+JSON.stringify(filledLayout));
        await page.locator('.multi-view-upload-slot img').evaluateAll(imgs=>Promise.all(imgs.map(img=>img.decode())));
        await page.waitForTimeout(200); // 等待图片解码后的绘制及上传状态过渡。
        await page.screenshot({path:path.join(output,'compact-filled.png')});
        // 失败和非图片不改动参考；运行中禁止上传。
        failUpload=true;
        await card('accessory').locator('input[type=file]').setInputFiles({name:'failed.png',mimeType:'image/png',buffer:png});
        await page.waitForFunction(()=>document.querySelector('#errorModal.open'));
        await page.evaluate(()=>{document.getElementById('errorModal').classList.remove('open');});
        assert.equal(await page.evaluate(id=>classicMultiViewInputRefs(nodes.find(n=>n.id===id)).accessories.length,id),1);
        failUpload=false;
        const uploadCount=uploads;
        await card('accessory').locator('[data-multi-view-upload-role]').evaluate(el=>{
            const transfer=new DataTransfer();transfer.setData('application/x-canvas-asset',JSON.stringify({url:'/fixture.mp4',kind:'video'}));
            el.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
        });
        await page.waitForFunction(()=>document.querySelector('#errorModal.open'));
        await page.evaluate(id=>{document.getElementById('errorModal').classList.remove('open');nodes.find(n=>n.id===id).multiViewStatus='running';render();},id);
        assert.equal(await card('accessory').locator('input[type=file]').isDisabled(),false);
        await card('accessory').locator('[data-multi-view-upload-role]').evaluate((el,bytes)=>{
            const transfer=new DataTransfer();transfer.items.add(new File([new Uint8Array(bytes)],'busy.png',{type:'image/png'}));
            el.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:transfer}));
        },[...png]);
        await page.waitForFunction(count=>document.querySelectorAll('[data-multi-view-card="accessory"] img').length>count,1);
        assert.equal(uploads,uploadCount+1);
        await page.evaluate(id=>{nodes.find(n=>n.id===id).multiViewStatus='idle';render();},id);
        results.push({case:'upload-failure-nonimage-and-editable-person-running',passed:true});
        const generation=await page.evaluate(async id=>{
            const node=nodes.find(n=>n.id===id),payloads=[];
            node.multiViewOptionalOutputs=['detail','front','side','back'];
            createCanvasImageTask=async payload=>{payloads.push(payload);return {task_id:'mock-'+payloads.length};};
            waitCanvasImageTaskResult=async task=>({images:['/fixture.png?generated='+task]});
            await runClassicMultiViewNode(id);
            return {status:node.multiViewStatus,payloads,nodeCount:nodes.length};
        },id);
        assert.equal(generation.status,'done');assert.equal(generation.payloads.length,5);
        assert.deepEqual(generation.payloads.map(p=>p.reference_images.filter(r=>r.role==='side-detail').length),[2,2,0,2,0]);
        assert.ok(generation.payloads.every(p=>p.reference_images.some(r=>r.role==='product-upper-side')&&p.reference_images.some(r=>r.role==='product-lower-back')));
        results.push({case:'manual-references-reach-five-generation-payloads',passed:true});
        await page.evaluate(async()=>{await saveCanvas();});
        await page.waitForFunction(()=>!savingCanvasNow&&!saveCanvasAgain);
        await page.reload();
        await page.waitForFunction(id=>typeof nodes!=='undefined'&&nodes.some(n=>n.id===id),id);
        const restored=await page.evaluate(id=>{
            const node=nodes.find(n=>n.id===id),refs=classicMultiViewInputRefs(node);
            return {mode:node.multiViewInputMode,height:node.h,tabs:node.multiViewInputTabs,side:refs.sideDetails.length,accessories:refs.accessories.length,linked:connections.some(c=>c.id==='linked-model')};
        },id);
        assert.equal(restored.mode,'compact');assert.equal(restored.side,2);assert.equal(restored.accessories,2);assert.equal(restored.linked,true);assert.equal(restored.tabs.detail,'side-detail');
        results.push({case:'actual-save-and-reload',passed:true,restored});
        // 旧节点自动紧凑化；建筑输入的五张图片也使用格子。
        const legacy=await page.evaluate(()=>{
            nodes=[{id:'legacy',type:'multiView',x:0,y:0,w:700,h:1144},{id:'building',type:'multiView',x:800,y:0,w:700,h:780,multiViewMode:'building'}];connections=[];selected.clear();render();
            return nodes.map(n=>{const el=canvasNodeDomIndex.get(n.id),body=el.querySelector('.node-body');return {id:n.id,mode:n.multiViewInputMode,height:n.h,cards:el.querySelectorAll('[data-multi-view-card]').length,bodyHeight:body.clientHeight,bodyScroll:body.scrollHeight};});
        });
        assert.deepEqual(legacy.map(n=>[n.mode,n.height,n.cards]),[['compact',720,5],['compact',620,5]]);
        assert.ok(legacy.every(n=>n.bodyScroll<=n.bodyHeight+2),'旧节点或建筑节点仍需纵向滚动：'+JSON.stringify(legacy));
        results.push({case:'legacy-and-building-compact-migration',passed:true});
        await page.evaluate(()=>{document.documentElement.classList.add('theme-dark','studio-theme-dark');viewport={x:80,y:80,scale:.95};applyViewport();});
        await page.waitForTimeout(250); // 等待主题颜色过渡。
        await page.screenshot({path:path.join(output,'compact-dark.png')});
        assert.deepEqual(errors,[]);
        fs.writeFileSync(path.join(output,process.argv[2]?'installed.json':'source.json'),JSON.stringify({results,uploads,errors},null,2));
        console.log(JSON.stringify({results,uploads,errors}));
    }finally{await browser?.close();fixture.kill();}
})().catch(error=>{console.error(error);process.exitCode=1;});
