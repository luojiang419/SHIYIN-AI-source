// 真实画布交互与参考链路回归；使用隔离 fixture，不调用外部生成接口。
const {chromium}=require('playwright');
const {spawn}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..');
const base='http://127.0.0.1:3068';
const output=path.join(root,'.codex-tmp/group-preview-side-detail');
(async()=>{
    fs.mkdirSync(output,{recursive:true});
    const fixture=spawn('python',['tests/support/canvas_startup_fixture.py','--port','3068','--config-delay','0','--capability-delay','0'],{cwd:root,windowsHide:true,stdio:'ignore'});
    let browser;
    try {
        for(let i=0;i<100;i++){
            try {if((await fetch(base+'/fixture-state')).ok)break;}catch{}
            await new Promise(resolve=>setTimeout(resolve,100));
        }
        browser=await chromium.launch({headless:true});
        const errors=[],results=[];
        const context=await browser.newContext({viewport:{width:1500,height:1100}});
        if(process.argv[2]){
            const webRoot=path.resolve(process.argv[2]);
            await context.route('**/static/**',async route=>{
                const file=path.resolve(webRoot,decodeURIComponent(new URL(route.request().url()).pathname).slice('/static/'.length));
                if(!file.startsWith(webRoot+path.sep)||!fs.existsSync(file))return route.fulfill({status:404,body:''});
                return route.fulfill({path:file});
            });
        }
        const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
        await page.goto(base+'/static/canvas.html?id=preview-side-detail-'+Date.now());
        await page.waitForFunction(()=>window.CanvasEngine?.active&&typeof canvas!=='undefined'&&canvas&&!window.canvasEntryOverlay);
        await page.evaluate(()=>{
            selected.clear();connections=[];
            nodes=[{id:'out',type:'output',x:0,y:0,w:700,images:[0,1,2].map(i=>({url:'/fixture.png?i='+i})),_pending:[]},
                {id:'other',type:'image',x:1800,y:0,url:'/fixture.png?outside=1'}];
            viewport={x:60,y:60,scale:.65};render();applyViewport();
        });
        // 先让可编辑控件持有焦点，验证双击后预览真正取得键盘焦点。
        await page.evaluate(()=>{const input=document.createElement('textarea');input.id='previous-editor';document.body.append(input);input.focus();});
        const member=await page.evaluate(()=>nodes.find(n=>n.id==='out').items[0]);
        await page.locator(`.node[data-id="${member}"] img`).first().dblclick();
        await page.waitForFunction(()=>outputLightbox.classList.contains('open'));
        const opened=await page.evaluate(()=>({url:currentOutputLightboxUrl,count:outputLightboxItems(nodes.find(n=>n.id===currentOutputLightboxOutId)).length,focused:document.activeElement===outputLightbox}));
        assert.equal(opened.count,3);assert.equal(opened.focused,true);
        await page.locator('#outputGroupNumber').waitFor({state:'visible'});
        assert.equal(await page.locator('#outputGroupNumber').textContent(),'1');
        const order=['/fixture.png?i=2','/fixture.png?i=0','/fixture.png?i=1','/fixture.png?i=2','/fixture.png?i=0'];
        for(const [i,url] of order.entries()){
            await page.keyboard.press(i===0?'ArrowLeft':'ArrowRight');
            assert.equal(await page.evaluate(()=>currentOutputLightboxUrl),url);
            assert.equal(await page.locator('#outputGroupNumber').textContent(),String(Number(url.at(-1))+1));
        }
        await page.evaluate(()=>{outputLightboxImg.src='/static/assets/camera-reference/angle-eye-front.png';});
        await page.locator('#outputLightboxImg').evaluate(img=>img.decode());
        await page.screenshot({path:path.join(output,'preview-number.png')});
        await page.evaluate(()=>document.documentElement.classList.add('theme-dark','studio-theme-dark'));
        await page.screenshot({path:path.join(output,'preview-number-dark.png')});
        await page.evaluate(()=>document.documentElement.classList.remove('theme-dark','studio-theme-dark'));
        console.log('passed stage',results.length+1);results.push({case:'double-click-and-bidirectional-wrap',passed:true,opened});
        await page.keyboard.press('Escape');
        assert.equal(await page.evaluate(()=>outputLightbox.classList.contains('open')),false);
        assert.equal(await page.locator('#outputGroupNumber').textContent(),'');
        const scopes=await page.evaluate(()=>{
            nodes=[{id:'single',type:'image',url:'/fixture.png?single=1'},
                {id:'a',type:'image',url:'/fixture.png?a=1'}, {id:'b',type:'image',url:'/fixture.png?b=1'},
                {id:'v',type:'image',url:'/fixture.mp4',mediaKind:'video'},
                {id:'empty',type:'image',url:''},
                {id:'group',type:'group',items:['a','v','empty','b']}];
            openOutputLightbox(nodes[0].url,nodes[0]);
            const single={count:outputLightboxItems(nodes[0]).length,moved:navigateOutputLightbox(1),badgeHidden:outputGroupNumber.hidden};
            const grouped=outputLightboxItems(nodes[1]);
            openOutputLightbox(nodes[2].url,nodes[2]);
            const mixedNumber=outputGroupNumber.textContent;
            openOutputLightbox(nodes[3].url,nodes[3]);
            const videoHidden=outputGroupNumber.hidden;
            closeOutputLightbox();
            return {single,grouped,mixedNumber,videoHidden};
        });
        assert.deepEqual(scopes.single,{count:1,moved:false,badgeHidden:true});
        assert.equal(scopes.mixedNumber,'4');assert.equal(scopes.videoHidden,true);
        assert.deepEqual(scopes.grouped.map(x=>x.url),['/fixture.png?a=1','/fixture.png?b=1']);
        console.log('passed stage',results.length+1);results.push({case:'standalone-and-mixed-group-scope',passed:true});
        const duplicate=await page.evaluate(()=>{
            nodes=[{id:'d1',type:'image',url:'/fixture.png?dup=1'}, {id:'d2',type:'image',url:'/fixture.png?dup=1'},
                {id:'d3',type:'image',url:'/fixture.png?dup=2'}, {id:'dg',type:'output',items:['d1','d2','d3'],images:[]}];
            openOutputLightbox(nodes[1].url,nodes[1]);
            const visited=[];
            for(let i=0;i<4;i++){navigateOutputLightbox(1);visited.push([currentOutputLightboxItemNodeId,outputGroupNumber.textContent]);}
            openGroupLightbox('dg',1);
            visited.push([currentOutputLightboxItemNodeId,outputGroupNumber.textContent]);
            closeOutputLightbox();return visited;
        });
        assert.deepEqual(duplicate,[['d3','3'],['d1','1'],['d2','2'],['d3','3'],['d2','2']]);
        const classic=await page.evaluate(async()=>{
            connections=[];nodes=[];selected.clear();
            const node=addMultiViewNode({x:0,y:0});node.multiViewInputMode='ports';node.h=1100;
            node.multiViewOptionalOutputs=['detail','front','side','back'];
            const roles=['model-front','front-detail','side-detail','side-detail','back-detail'];
            roles.forEach((role,i)=>{nodes.push({id:'ref-'+i,type:'image',url:'/fixture.png?ref='+i});connections.push({id:'c'+i,from:'ref-'+i,to:node.id,inputRole:role});});
            render();
            const refs=classicMultiViewInputRefs(node);
            const plans=Object.fromEntries(['front','side','back'].map(view=>[view,classicMultiViewReferencePlan(view,refs)]));
            const port=document.querySelector(`.node[data-id="${node.id}"] .classic-multi-view-slot[data-input-role="side-detail"]`);
            const ui={port:!!port,label:port?.textContent,count:CLASSIC_MULTI_VIEW_INPUT_SLOTS.length,height:node.h,multiple:classicMultiViewRoleAllowsMultiple(node.id,'side-detail')};
            const requests=[];
            createCanvasImageTask=async payload=>{requests.push(payload);return {task_id:'local-'+requests.length};};
            waitCanvasImageTaskResult=async id=>({images:['/fixture.png?result='+id]});
            await runClassicMultiViewNode(node.id);
            return {ui,plans,requests,status:node.multiViewStatus};
        });
        assert.equal(classic.ui.port,true);assert.match(classic.ui.label,/侧面细节/);assert.equal(classic.ui.count,13);
        assert.ok(classic.ui.height>=1144);assert.equal(classic.ui.multiple,true);
        assert.equal(classic.status,'done');assert.equal(classic.requests.length,5);
        for(const request of classic.requests){
            const sides=request.reference_images.filter(ref=>ref.role==='side-detail');
            const needsSide=request.prompt_context.view==='side'||request.prompt_context.output_kind!=='view';
            assert.equal(sides.length,needsSide?2:0);
            if(needsSide){assert.match(request.prompt,/侧面细节/);assert.match(request.prompt,/仅用于对应角度/);assert.ok(sides.every(ref=>ref.reference_id==='side-detail'));}
        }
        assert.ok(classic.plans.side.every(ref=>!['front-detail','back-detail'].includes(ref.role)));
        await page.screenshot({path:path.join(output,'classic.png')});
        console.log('passed stage',results.length+1);results.push({case:'classic-port-migration-and-five-generation-payloads',passed:true,ui:classic.ui});
        // 历史智能画布入口已重定向；仅在隔离测试中去掉重定向，验证兼容脚本。
        const smart=await context.newPage();smart.on('pageerror',e=>errors.push(e.message));
        await smart.route('**/static/smart-canvas.html?*',async route=>{
            const webRoot=process.argv[2]?path.resolve(process.argv[2]):path.join(root,'static');
            const html=fs.readFileSync(path.join(webRoot,'smart-canvas.html'),'utf8')
                .replace(/<script>\s*\(function\(\)\{\s*try\s*\{\s*var target = '\/static\/canvas\.html'[\s\S]*?<\/script>/,'');
            await route.fulfill({contentType:'text/html',body:html});
        });
        await smart.route('**/api/canvases/smart-side-detail-*',route=>route.fulfill({json:{canvas:{id:'smart-fixture',title:'兼容回归',nodes:[],connections:[],logs:[]}}}));
        await smart.goto(base+'/static/smart-canvas.html?id=smart-side-detail-'+Date.now());
        await smart.waitForFunction(()=>typeof createMultiViewNode==='function'&&typeof canvas!=='undefined'&&canvas);
        const smartResult=await smart.evaluate(async()=>{
            canvas.connections=[];nodes=[];
            const node=createMultiViewNode({x:0,y:0});
            node.multiViewOptionalOutputs=['detail','front','side','back'];
            const roles=['model-front','front-detail','side-detail','side-detail','back-detail'];
            roles.forEach((role,i)=>{nodes.push({id:'sref-'+i,type:'smart-image',images:[{url:'/fixture.png?sref='+i,kind:'image'}]});canvas.connections.push({id:'sc'+i,from:'sref-'+i,to:node.id,inputRole:role,kind:'input'});});
            const refs=multiViewInputRefs(node),requests=[];
            smartMultiViewSettingsForNode=()=>({provider_id:'custom',model:'private-image'});
            runApiGeneration=async(prompt,references)=>{requests.push({prompt,references});return {taskIds:['local-'+requests.length]};};
            pollSmartCanvasTask=async id=>({images:['/fixture.png?result='+id]});
            await generateSmartMultiView(node);
            return {status:node.multiViewStatus,count:MULTI_VIEW_INPUT_SLOTS.length,sideCount:refs.sideDetails.length,requests};
        });
        assert.equal(smartResult.count,13);assert.equal(smartResult.sideCount,2);assert.equal(smartResult.status,'done');assert.equal(smartResult.requests.length,5);
        assert.deepEqual(smartResult.requests.map(r=>r.references.filter(ref=>ref.role==='side-detail').length),[2,2,0,2,0]);
        await smart.screenshot({path:path.join(output,'smart.png')});
        console.log('passed stage',results.length+1);results.push({case:'smart-reference-collection-and-five-generations',passed:true});
        assert.deepEqual(errors,[]);
        fs.writeFileSync(path.join(output,process.argv[2]?'installed.json':'source.json'),JSON.stringify({results,errors},null,2));
        console.log(JSON.stringify({results,errors}));
    }finally{await browser?.close();fixture.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
