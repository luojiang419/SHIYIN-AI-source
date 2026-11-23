// 任务331第二批：拖动图片进出平台组不在拖动中渲染/保存、live() 合帧、松手只失效变化的组、单击不拍撤销快照、滚轮缩放合帧并限制范围。
// 用法：先按避坑指南以独立 CANVAS_DATA_DIR 启动源码后端，再设置 CANVAS_DRAG_TEST_URL 运行。
// 设置 CANVAS_TEST_BASELINE_DIR 时用该目录下的旧版 canvas.js 等文件替换页面脚本，用于对照修复前行为。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const base=process.env.CANVAS_DRAG_TEST_URL||'http://127.0.0.1:8991';
const baselineDir=process.env.CANVAS_TEST_BASELINE_DIR||'';
const baselineFiles={'/static/js/canvas.js':'canvas.js','/static/js/canvas-platform-groups.js':'canvas-platform-groups.js',
    '/static/js/canvas-group-motion.js':'canvas-group-motion.js','/static/vendor/js/infinite-canvas-engine.js':'infinite-canvas-engine.js'};
const frames=(page,n)=>page.evaluate(n=>new Promise(resolve=>{let left=n;const step=()=>(--left<=0?resolve():requestAnimationFrame(step));requestAnimationFrame(step);}),n);
(async()=>{
    const browser=await chromium.launch();
    const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
    const page=await context.newPage();
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    const checks=[];
    // CANVAS_TEST_SOFT=1 时记录失败项后继续，便于与修复前版本逐项对照。
    const soft=process.env.CANVAS_TEST_SOFT==='1', failed=[];
    const check=(name,ok,detail)=>{if(soft&&!ok){failed.push(name);return;}assert.ok(ok,`${name}: ${JSON.stringify(detail)}`);checks.push(name);};
    try{
        if(baselineDir) await page.route(url=>Boolean(baselineFiles[url.pathname]),route=>route.fulfill({contentType:'application/javascript',
            body:fs.readFileSync(path.join(baselineDir,baselineFiles[new URL(route.request().url()).pathname]))}));
        const credentials={account:'dragpath',password:'dragpath-test'};
        const registered=await page.request.post(base+'/api/account/register',{data:credentials});
        if(registered.status()!==201) assert.equal((await page.request.post(base+'/api/account/login',{data:credentials})).status(),200,'测试账号登录失败');
        const created=await page.request.post(base+'/api/canvases',{data:{title:'拖拽热路径隔离验收',kind:'classic'}});
        assert.equal(created.status(),200,'创建隔离画布失败');
        const {canvas}=await created.json();
        await page.goto(`${base}/static/canvas.html?id=${encodeURIComponent(canvas.id)}`);
        await page.waitForFunction(()=>typeof renderLinks==='function'&&window.CanvasEngine?.active&&eval('canvas?.id'));
        await page.waitForTimeout(600);
        const urls=await page.evaluate(async()=>{
            const form=new FormData();
            for(const [index,color] of ['#c33','#3a3','#33c','#cc3','#3cc'].entries()){
                const c=document.createElement('canvas');c.width=96;c.height=96;
                const ctx=c.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,96,96);
                form.append('files',await new Promise(resolve=>c.toBlob(resolve,'image/png')),`drag-${index}.png`);
            }
            return (await (await fetch('/api/ai/upload',{method:'POST',body:form})).json()).files.map(item=>item.url);
        });
        assert.equal(urls.length,5,'上传测试图片失败');
        await page.evaluate(urls=>{
            stopCanvasRemotePolling();
            viewport.x=40;viewport.y=60;viewport.scale=.6;applyViewport();
            nodes=[
                {id:'free',type:'image',url:urls[0],name:'free.png',x:0,y:0,w:240,h:240,preserveOutputThumbnailSize:true},
                {id:'grp',type:'group',title:'平台组',x:420,y:0,w:600,h:600,items:['m1','m2','m3']},
                {id:'m1',type:'image',url:urls[1],name:'m1.png',x:440,y:60,w:240,h:240},
                {id:'m2',type:'image',url:urls[2],name:'m2.png',x:700,y:60,w:240,h:240},
                {id:'m3',type:'image',url:urls[3],name:'m3.png',x:440,y:320,w:240,h:240},
                {id:'far',type:'image',url:urls[4],name:'far.png',x:0,y:700,w:240,h:240},
                {id:'gen',type:'generator',x:1200,y:0}
            ];
            // 预置原图尺寸，避免选中图片后异步补测尺寸触发的 refreshNodes 计入拖动阶段。
            nodes.filter(n=>n.type==='image').forEach(n=>{n.natural_w=96;n.natural_h=96;});
            connections=[{id:'c-grp-gen',from:'grp',to:'gen'}];
            syncGeneratorInputs();
            render();
        },urls);
        await page.waitForFunction(()=>[...document.querySelectorAll('#nodes .image-node img')].length>=5);
        await frames(page,4);
        await page.evaluate(()=>{
            const c=window.__counts={render:0,saveCanvas:0,scheduleSave:0,pushUndo:0,nodeRect:0,estimated:0,invalidate:[]};
            for(const [name,key] of [['render','render'],['saveCanvas','saveCanvas'],['scheduleSave','scheduleSave'],['pushUndo','pushUndo'],['nodeRect','nodeRect'],['estimatedNodeRect','estimated']]){
                const original=window[name];
                window[name]=function(...args){c[key]++;return original.apply(this,args);};
            }
            const invalidate=CanvasEngine.invalidate;
            CanvasEngine.invalidate=ids=>{c.invalidate.push([...ids]);return invalidate.call(CanvasEngine,ids);};
            window.__resetCounts=()=>{Object.keys(c).forEach(k=>{c[k]=Array.isArray(c[k])?[]:0;});};
            // 保存请求本身不在本测试范围；只计数，避免后台写入干扰。
            window.__groupState=()=>{
                const g=nodes.find(n=>n.id==='grp');
                const badge=id=>canvasNodeDomIndex.get(id)?.querySelector('.canvas-group-number')?.textContent||'';
                return {items:[...(g.items||[])],count:canvasNodeDomIndex.get('grp')?.querySelector('.group-image-count')?.textContent||'',
                    badges:Object.fromEntries((g.items||[]).map(id=>[id,badge(id)])),freeBadge:badge('free'),
                    pos:Object.fromEntries(nodes.filter(n=>n.type==='image').map(n=>[n.id,[Math.round(n.x),Math.round(n.y)]])),
                    genInputs:[...(nodes.find(n=>n.id==='gen').inputs||[])]};
            };
        });
        const initial=await page.evaluate(()=>__groupState());
        check('初始组成员与序号',initial.items.join()==='m1,m2,m3'&&initial.badges.m1==='1'&&initial.badges.m3==='3',initial);
        const center=id=>page.evaluate(id=>{const r=canvasNodeDomIndex.get(id).querySelector('.node-body').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};},id);
        // 等待此前排队的保存完成，避免计入后续拖动阶段。
const saveIdle=()=>page.waitForFunction(()=>!saveTimer&&!saveIdleHandle&&!savingCanvasNow,null,{timeout:15000});
const worldToScreen=(x,y)=>page.evaluate(([x,y])=>{const r=board.getBoundingClientRect();return {x:r.left+viewport.x+x*viewport.scale,y:r.top+viewport.y+y*viewport.scale};},[x,y]);

        // 1. 单击图片不拍整画布撤销快照。
        await saveIdle();await page.evaluate(()=>__resetCounts());
        let p=await center('free');
        await page.mouse.move(p.x,p.y);await page.mouse.down();await page.mouse.up();
        await frames(page,2);
        const click=await page.evaluate(()=>({...__counts}));
        check('单击不拍撤销快照',click.pushUndo===0,click);

        // 2. 拖入组：拖动中不渲染、不保存、不按每次 mousemove 重算成员；中心进入组后预览成员与序号。
        await saveIdle();await page.evaluate(()=>__resetCounts());
        p=await center('free');
        const slot=await worldToScreen(420+24+268+120,58+268+120);
        await page.mouse.move(p.x,p.y);await page.mouse.down();
        await page.mouse.move(p.x+30,p.y+10,{steps:3});
        const burst=await page.evaluate(([x,y])=>{
            // 同一任务内连续 12 次 mousemove，live() 应合并到一帧计算。
            const before=__counts.estimated+__counts.nodeRect;
            for(let i=0;i<12;i++) window.onmousemove?.(new MouseEvent('mousemove',{clientX:x+i*4,clientY:y+i,bubbles:true}));
            return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(__counts.estimated+__counts.nodeRect-before))));
        },[p.x+40,p.y+12]);
        await page.mouse.move(slot.x,slot.y,{steps:24});
        await frames(page,3);
        const midIn={...await page.evaluate(()=>({...__counts,invalidate:__counts.invalidate.length})),state:await page.evaluate(()=>__groupState())};
        check('一帧内多次 mousemove 只计算一次成员几何',burst<=4,{burst});
        check('拖入中不渲染不保存',midIn.render===0&&midIn.saveCanvas===0&&midIn.scheduleSave===0,midIn);
        check('拖入中预览成员、数量与序号',midIn.state.items.includes('free')&&midIn.state.count.startsWith('4')&&Boolean(midIn.state.badges.free),midIn.state);
        check('越过拖动阈值时拍一次撤销快照',midIn.pushUndo===1,midIn);
        await page.mouse.up();
        await frames(page,4);
        const upIn={counts:await page.evaluate(()=>({...__counts})),state:await page.evaluate(()=>__groupState())};
        const invalidatedIn=new Set(upIn.counts.invalidate.flat());
        check('松手只渲染一次且排队保存',upIn.counts.render===1&&upIn.counts.saveCanvas===0&&upIn.counts.scheduleSave>=1,upIn.counts);
        check('松手只失效变化的组和成员',invalidatedIn.has('grp')&&invalidatedIn.has('free')&&!invalidatedIn.has('far')&&!invalidatedIn.has('gen'),[...invalidatedIn]);
        check('拖入后成员、网格与序号落实',upIn.state.items.length===4&&upIn.state.items.includes('free')&&upIn.state.count.startsWith('4')
            &&Object.values(upIn.state.badges).sort().join()==='1,2,3,4',upIn.state);
        const slots=new Set(['444,58','712,58','444,326','712,326']);
        check('拖入后全部成员位于网格槽位',upIn.state.items.every(id=>slots.has(upIn.state.pos[id].join())),upIn.state.pos);
        check('生成节点输入跟随组成员',upIn.state.genInputs.filter(id=>id.startsWith('grp:')).length===4,upIn.state.genInputs);

        // 3. 撤销回到拖动前位置与成员。
        await page.evaluate(()=>{__resetCounts();performUndo();});
        await frames(page,3);
        const undone=await page.evaluate(()=>__groupState());
        check('撤销恢复拖动前',undone.items.join()==='m1,m2,m3'&&undone.pos.free.join()==='0,0'&&!undone.freeBadge,undone);

        // 4. 组内排序：把 m1 拖到第 3 个槽位。
        await saveIdle();await page.evaluate(()=>__resetCounts());
        p=await center('m1');
        const third=await worldToScreen(444+120,326+120);
        await page.mouse.move(p.x,p.y);await page.mouse.down();
        await page.mouse.move(third.x,third.y,{steps:20});
        await frames(page,3);
        const midSort=await page.evaluate(()=>({counts:{...__counts,invalidate:__counts.invalidate.length},state:__groupState()}));
        check('组内排序拖动中不渲染不保存',midSort.counts.render===0&&midSort.counts.scheduleSave===0,midSort.counts);
        check('组内排序实时让位',midSort.state.items.join()==='m2,m3,m1',midSort.state);
        await page.mouse.up();
        await frames(page,4);
        const sorted=await page.evaluate(()=>__groupState());
        check('组内排序落实到网格与序号',sorted.items.join()==='m2,m3,m1'&&sorted.pos.m2.join()==='444,58'&&sorted.pos.m1.join()==='444,326'&&sorted.badges.m1==='3',sorted);

        // 5. 拖出组：中途预览移除并收缩，松手后序号与生成节点输入同步。
        await saveIdle();await page.evaluate(()=>__resetCounts());
        p=await center('m3');
        const outside=await worldToScreen(120,1200);
        await page.mouse.move(p.x,p.y);await page.mouse.down();
        await page.mouse.move(outside.x,outside.y,{steps:24});
        await frames(page,3);
        const midOut=await page.evaluate(()=>({counts:{...__counts,invalidate:__counts.invalidate.length},state:__groupState(),badge:canvasNodeDomIndex.get('m3')?.querySelector('.canvas-group-number')?.textContent||''}));
        check('拖出中不渲染不保存',midOut.counts.render===0&&midOut.counts.scheduleSave===0,midOut.counts);
        check('拖出中预览移除成员与序号',!midOut.state.items.includes('m3')&&midOut.state.count.startsWith('2')&&!midOut.badge,midOut);
        await page.mouse.up();
        await frames(page,4);
        const out=await page.evaluate(()=>({counts:{...__counts},state:__groupState(),badge:canvasNodeDomIndex.get('m3')?.querySelector('.canvas-group-number')?.textContent||''}));
        check('拖出后成员与序号落实',out.state.items.join()==='m2,m1'&&out.state.badges.m2==='1'&&out.state.badges.m1==='2'&&!out.badge,out);
        check('拖出后生成节点输入同步',out.state.genInputs.filter(id=>id.startsWith('grp:')).length===2,out.state.genInputs);
        check('拖出松手不同步保存',out.counts.saveCanvas===0&&out.counts.render===1,out.counts);

        // 6. 滚轮缩放：同一任务 30 次 wheel 合并为一次提交；连续滚动受范围限制；反向缩放变量只在文字节点上。
        await page.evaluate(()=>{
            nodes.push({id:'txt',type:'text',x:0,y:1300,text:'缩放标签',w:160,h:40});
            selected.clear();selected.add('txt');render();
            const c=window.__wheel={frame:0,publishes:[]};
            const tick=()=>{c.frame++;requestAnimationFrame(tick);};requestAnimationFrame(tick);
            const original=CanvasEngineBridge.onViewportChange;
            CanvasEngineBridge.onViewportChange=function(next){c.publishes.push({frame:c.frame,k:next.k});return original.call(this,next);};
        });
        await frames(page,2);
        // 找一个落在画布空白背景上的点（避开文字面板、工具栏和节点）。
        const {x:wx,y:wy}=await page.evaluate(()=>{
            const r=board.getBoundingClientRect();
            for(let y=r.top+r.height*.75;y>r.top+80;y-=40) for(let x=r.left+r.width*.55;x<r.right-80;x+=40){
                const el=document.elementFromPoint(x,y);
                if(el?.closest('#canvasEngineRoot')&&!el.closest('.node,.link-hit,[data-canvas-no-zoom]')) return {x,y};
            }
            throw new Error('找不到画布空白点');
        });
        const burstWheel=await page.evaluate(async([x,y])=>{
            const target=document.elementFromPoint(x,y);
            const before=__wheel.publishes.length, k0=viewport.scale;
            for(let i=0;i<30;i++) target.dispatchEvent(new WheelEvent('wheel',{deltaY:-4,clientX:x,clientY:y,bubbles:true,cancelable:true}));
            await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
            return {publishes:__wheel.publishes.length-before,k0,k1:viewport.scale,target:target.id||target.className};
        },[wx,wy]);
        check('同一帧 30 次 wheel 只提交一次视口',burstWheel.publishes===1,burstWheel);
        check('缩放因子按 deltaY 连续计算',Math.abs(burstWheel.k1/burstWheel.k0-Math.exp(120*0.0008))<1e-6,burstWheel);
        await page.mouse.move(wx,wy);
        await page.evaluate(()=>{__wheel.publishes=[];});
        for(let i=0;i<30;i++) await page.mouse.wheel(0,100);
        await frames(page,3);
        const zoomOut=await page.evaluate(()=>{
            const perFrame={};__wheel.publishes.forEach(p=>{perFrame[p.frame]=(perFrame[p.frame]||0)+1;});
            return {k:viewport.scale,publishes:__wheel.publishes.length,maxPerFrame:Math.max(0,...Object.values(perFrame))};
        });
        check('连续 30 次缩小每帧最多一次提交',zoomOut.maxPerFrame<=1&&zoomOut.publishes>=1,zoomOut);
        check('缩小不低于下限 0.06',zoomOut.k>=0.06-1e-9,zoomOut);
        await page.evaluate(()=>{__wheel.publishes=[];});
        for(let i=0;i<60;i++) await page.mouse.wheel(0,-200);
        await frames(page,3);
        const zoomIn=await page.evaluate(()=>{
            const perFrame={};__wheel.publishes.forEach(p=>{perFrame[p.frame]=(perFrame[p.frame]||0)+1;});
            return {k:viewport.scale,maxPerFrame:Math.max(0,...Object.values(perFrame))};
        });
        check('放大不超过上限 4',zoomIn.k<=4+1e-9&&zoomIn.maxPerFrame<=1,zoomIn);
        await page.evaluate(()=>{viewport.scale=.5;viewport.x=40;viewport.y=100-1300*.5;applyViewport();});
        await frames(page,2);
        const inverse=await page.evaluate(()=>({world:document.getElementById('world').style.getPropertyValue('--canvas-inverse-scale'),
            text:canvasNodeDomIndex.get('txt')?.style.getPropertyValue('--canvas-inverse-scale'),
            labelScale:getComputedStyle(canvasNodeDomIndex.get('txt').querySelector('.canvas-text-label')).transform}));
        check('反向缩放变量只写在文字节点',!inverse.world&&Number(inverse.text)===2&&inverse.labelScale.startsWith('matrix(2'),inverse);

        assert.deepEqual(errors,[],'页面脚本错误');
        if(failed.length) process.exitCode=1;
        console.log(JSON.stringify({ok:!failed.length,checks:checks.length,failed,burst,burstWheel,zoomOut,zoomIn}));
    } finally {
        if(soft) console.log(JSON.stringify({passed:checks,failed}));
        await browser.close();
    }
})().catch(error=>{console.error(error);process.exit(1);});
