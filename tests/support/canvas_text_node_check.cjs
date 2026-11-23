// 使用 canvas_startup_fixture.py；运行真实画布页面，所有读写仅针对内存 fixture。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
(async()=>{
    const base=process.argv[2] || 'http://127.0.0.1:3019';
    const output=process.argv[3] || '.codex-tmp/canvas-text-node';
    fs.mkdirSync(output,{recursive:true});
    const browser=await chromium.launch({headless:true});
    try {
        const page=await browser.newPage({viewport:{width:1500,height:1000}});
        if(process.argv[4]){
            const web=path.resolve(process.argv[4]);
            await page.route('**/static/**',route=>{
                const file=path.resolve(web,decodeURIComponent(new URL(route.request().url()).pathname).slice('/static/'.length));
                return file.startsWith(web+path.sep)&&fs.existsSync(file) ? route.fulfill({path:file}) : route.fulfill({status:404});
            });
        }
        const errors=[];page.on('pageerror',e=>errors.push(e.message));
        const id=`text-regression-${Date.now()}`;
        await page.goto(`${base}/static/canvas.html?id=${id}`);
        await page.waitForFunction(()=>window.CanvasEngine?.active && typeof canvas!=='undefined' && canvas);
        await page.waitForFunction(()=>!window.canvasEntryOverlay);
        await page.evaluate(()=>{nodes=[];connections=[];selected.clear();clearClassicHistory();viewport={x:60,y:100,scale:1};render();applyViewport();});
        // 默认工具栏添加后自动聚焦画布文字；侧栏没有内容输入框。
        await page.locator('[data-toolbar-node=text]').click();
        await page.waitForSelector('.text-node .canvas-text-content[contenteditable=true]');
        const textId=await page.locator('.text-node').getAttribute('data-id');
        const node=()=>page.locator(`.text-node[data-id="${textId}"]`);
        const text=()=>node().locator('.canvas-text-content');
        assert.deepEqual(await node().evaluate(el=>({background:getComputedStyle(el).backgroundColor,shadow:getComputedStyle(el).boxShadow})),{background:'rgba(0, 0, 0, 0)',shadow:'none'});
        assert.equal(await page.locator('#canvasTextPanel textarea').count(),0);
        await text().fill('教程标题\n步骤说明');
        await text().press('Escape');
        assert.equal(await page.evaluate(id=>nodes.find(n=>n.id===id).text,textId),'教程标题\n步骤说明');
        await page.evaluate(()=>performUndo());
        assert.equal(await text().textContent(),'双击编辑文字');
        await page.evaluate(()=>performRedo());
        assert.equal(await text().textContent(),'教程标题\n步骤说明');
        // 双击后在原节点内选字、换行；模拟编辑中其他节点刷新不丢失焦点。
        await text().dblclick();
        const original=await text().elementHandle();
        await page.keyboard.press('End');await page.keyboard.press('Enter');await page.keyboard.insertText('中文输入正常');
        await page.evaluate(()=>render());
        assert(await original.evaluate(el=>el.isConnected && document.activeElement===el));
        assert((await text().innerText()).includes('中文输入正常'));
        await text().press('Escape');
        const beforeColor=await page.evaluate(id=>nodes.find(n=>n.id===id).textStyle.color,textId);
        await page.locator('#canvasTextPanel [data-text-style=color]').fill('#bd5e40');
        await page.locator('#canvasTextPanel [data-text-style=color]').dispatchEvent('change');
        assert.equal(await text().evaluate(el=>el.style.color),'rgb(189, 94, 64)');
        await page.evaluate(()=>performUndo());
        assert.equal(await page.evaluate(id=>nodes.find(n=>n.id===id).textStyle.color,textId),beforeColor);
        assert.equal(await page.locator('#canvasTextPanel [data-text-style=color]').inputValue(),'#332d28');
        await page.evaluate(()=>performRedo());
        await page.locator('#canvasTextPanel [data-text-style=background]').check();
        assert.equal(await node().evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(237, 221, 187)');
        await page.locator('#canvasTextPanel [data-text-style=shadow]').check();
        assert((await text().evaluate(el=>el.style.textShadow))!=='none');
        await page.locator('#canvasTextPanel [data-text-align=center]').click();
        assert.equal(await text().evaluate(el=>el.style.textAlign),'center');
        // 调整宽度只改变换行，角点按当前视口缩放字体与宽度。
        const sizeBefore=await page.evaluate(id=>nodes.find(n=>n.id===id).textStyle.size,textId);
        let handle=await node().locator('.text-width-handle').boundingBox();
        await page.mouse.move(handle.x+5,handle.y+5);await page.mouse.down();await page.mouse.move(handle.x+100,handle.y+5,{steps:8});await page.mouse.up();
        assert.equal(await page.evaluate(id=>nodes.find(n=>n.id===id).textStyle.size,textId),sizeBefore);
        handle=await node().locator('.text-scale-handle').boundingBox();
        await page.mouse.move(handle.x+5,handle.y+5);await page.mouse.down();await page.mouse.move(handle.x+70,handle.y+35,{steps:8});await page.mouse.up();
        const enlarged=await page.evaluate(id=>nodes.find(n=>n.id===id).textStyle.size,textId);
        assert(enlarged>sizeBefore);
        await page.evaluate(()=>performUndo());
        assert.equal(await page.evaluate(id=>nodes.find(n=>n.id===id).textStyle.size,textId),sizeBefore);
        await page.evaluate(()=>performRedo());
        const position=await page.evaluate(id=>{const n=nodes.find(n=>n.id===id);return{x:n.x,y:n.y};},textId);
        const rect=await text().boundingBox();
        await page.mouse.move(rect.x+20,rect.y+20);await page.mouse.down();await page.mouse.move(rect.x-60,rect.y-20,{steps:8});await page.mouse.up();
        const moved=await page.evaluate(id=>{const n=nodes.find(n=>n.id===id);return{x:n.x,y:n.y};},textId);
        assert(moved.x<position.x-60);
        await page.evaluate(()=>performUndo());
        assert.equal(await page.evaluate(id=>nodes.find(n=>n.id===id).x,textId),position.x);
        // 复制和删除均可撤销；直接编辑按钮也能进入/完成输入。
        await page.locator('#canvasTextPanel [data-text-action=duplicate]').click();
        await page.waitForFunction(()=>nodes.filter(n=>n.type==='text').length===2);
        await page.locator('#canvasTextPanel [data-text-action=delete]').click();
        await page.waitForFunction(()=>nodes.filter(n=>n.type==='text').length===1);
        await page.evaluate(()=>performUndo());
        await page.waitForSelector('.text-node.selected');
        await page.locator('.text-node.selected [data-text-edit]').click();
        assert.equal(await page.locator('.text-node.selected .canvas-text-content').getAttribute('contenteditable'),'true');
        await page.locator('.text-node.selected [data-text-edit]').click();
        assert.equal(await page.locator('.text-node.selected .canvas-text-content').getAttribute('contenteditable'),'false');
        // 分组与工作流 JSON 序列化保留 text/textStyle，不创建连线端口。
        assert.equal(await page.locator('.text-node .port').count(),0);
        await page.evaluate(()=>{selected.clear();nodes.filter(n=>n.type==='text').forEach(n=>selected.add(n.id));groupSelectedImages();});
        assert.equal(await page.evaluate(()=>nodes.find(n=>n.type==='group').items.length),2);
        await page.evaluate(id=>{selected.clear();selected.add(id);refreshSelectionVisuals();},textId);
        const inside=await text().boundingBox();
        await page.mouse.move(inside.x+20,inside.y+20);await page.mouse.down();await page.mouse.move(inside.x-450,inside.y-280,{steps:10});await page.mouse.up();
        assert.equal(await page.evaluate(id=>nodes.find(n=>n.type==='group').items.includes(id),textId),false);
        await page.evaluate(()=>performUndo());
        assert.equal(await page.evaluate(id=>nodes.find(n=>n.type==='group').items.includes(id),textId),true);
        await page.evaluate(()=>performUndo());
        await page.evaluate(id=>{selected.clear();selected.add(id);refreshSelectionVisuals();},textId);
        const serialized=await page.evaluate(()=>serializableCanvasNodes());
        assert.equal(serialized.filter(n=>n.type==='text').length,2);
        await page.evaluate(()=>saveCanvas());
        await page.reload();
        await page.waitForFunction(()=>typeof canvas!=='undefined' && canvas && nodes.some(n=>n.type==='text'));
        const restored=await page.evaluate(()=>nodes.filter(n=>n.type==='text').map(n=>({id:n.id,text:n.text,textStyle:n.textStyle,w:n.w})));
        assert.deepEqual(restored,serialized.filter(n=>n.type==='text').map(n=>({id:n.id,text:n.text,textStyle:n.textStyle,w:n.w})));
        await page.evaluate(id=>{
            const texts=nodes.filter(n=>n.type==='text');
            Object.assign(texts[0],{x:70,y:110,w:560,text:'把创作步骤\n讲清楚。'});
            Object.assign(texts[0].textStyle,{size:48,weight:700,color:'',background:false,shadow:false,align:'left'});
            Object.assign(texts[1],{x:70,y:340,w:460,text:'01  准备参考素材\n拖入图片，再连接生成节点。'});
            Object.assign(texts[1].textStyle,{size:24,weight:400,color:'#795124',background:true,shadow:false,align:'left'});
            selected.clear();selected.add(texts[1].id);viewport={x:60,y:100,scale:1};applyViewport();render();
        },textId);
        await page.screenshot({path:path.join(output,'text-node-light.png')});
        await page.evaluate(()=>{document.documentElement.classList.add('theme-dark','studio-theme-dark');});
        assert.equal(await node().evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)');
        await page.screenshot({path:path.join(output,'text-node-dark.png')});
        // 右键入口支持精确落点，编辑不把空格/Ctrl当作画布平移。
        await page.mouse.click(200,750,{button:'right'});
        await page.locator('#createMenu [data-category="input"]').click();
        await page.locator('#createMenu button').filter({hasText:/^文字$/}).click();
        await page.waitForSelector('.text-node.selected .canvas-text-content[contenteditable=true]');
        const savedViewport=await page.evaluate(()=>({...viewport}));
        await page.keyboard.insertText('右键文字');await page.keyboard.press('Space');await page.keyboard.insertText('测试');
        assert.deepEqual(await page.evaluate(()=>({...viewport})),savedViewport);
        await page.keyboard.press('Escape');
        // 非 100% 视口下，控制点仍按世界坐标缩放；连续滑杆拖动不替换控件。
        const zoomId=await page.locator('.text-node.selected').getAttribute('data-id');
        await page.evaluate(id=>{const n=nodes.find(n=>n.id===id);n.x=100;n.y=100;viewport={x:40,y:100,scale:.5};applyViewport();render();},zoomId);
        const zoomNode=page.locator(`.text-node[data-id="${zoomId}"]`);
        const zoomSize=await page.evaluate(id=>nodes.find(n=>n.id===id).textStyle.size,zoomId);
        handle=await zoomNode.locator('.text-scale-handle').boundingBox();
        await page.mouse.move(handle.x+5,handle.y+5);await page.mouse.down();await page.mouse.move(handle.x+45,handle.y+25,{steps:7});await page.mouse.up();
        assert((await page.evaluate(id=>nodes.find(n=>n.id===id).textStyle.size,zoomId))>zoomSize);
        const slider=page.locator('#canvasTextPanel [data-text-style=opacity]');
        const sliderHandle=await slider.elementHandle(),track=await slider.boundingBox();
        await page.mouse.move(track.x+track.width*.9,track.y+track.height/2);await page.mouse.down();await page.mouse.move(track.x+track.width*.35,track.y+track.height/2,{steps:12});await page.mouse.up();
        assert(await sliderHandle.evaluate(el=>el.isConnected));
        assert((await page.evaluate(id=>nodes.find(n=>n.id===id).textStyle.opacity,zoomId))<70);
        await page.evaluate(()=>performUndo());
        assert.equal(await page.evaluate(id=>nodes.find(n=>n.id===id).textStyle.opacity,zoomId),100);
        const payload=await page.evaluate(()=>selectedWorkflowPayload());
        assert.equal(payload.nodes.length,1);assert.equal(payload.nodes[0].type,'text');
        const textCount=await page.evaluate(()=>nodes.filter(n=>n.type==='text').length);
        await page.evaluate(payload=>insertWorkflowIntoCanvas(normalizeImportedWorkflow(payload)),payload);
        assert.equal(await page.evaluate(()=>nodes.filter(n=>n.type==='text').length),textCount+1);
        assert.equal(await page.evaluate(()=>[...selected].map(id=>nodes.find(n=>n.id===id))[0].text),payload.nodes[0].text);
        // 旧版大框自动修正；固定编辑器增强不应介入直接排版的文字。
        await page.evaluate(()=>{
            nodes=[{id:'tight-text',type:'text',x:40,y:40,w:600,h:320,text:'拼图节点使用教程',textStyle:{size:32}},
                {id:'nearby',type:'image',x:60,y:150,w:240,h:240,url:'/fixture.png'}];
            connections=[];selected.clear();selected.add('tight-text');viewport={x:60,y:100,scale:1};render();applyViewport();
        });
        const tight=page.locator('[data-id="tight-text"].text-node'),content=tight.locator('.canvas-text-content');
        const bounds=()=>tight.evaluate(el=>{
            const node=nodes.find(n=>n.id===el.dataset.id),text=el.querySelector('.canvas-text-content'),style=getComputedStyle(el);
            return {w:el.offsetWidth,h:el.offsetHeight,textH:text.offsetHeight,padding:parseFloat(style.paddingTop),modelW:node.w,modelH:node.h,wrap:node.textWrapWidth,fixed:text.classList.contains('studio-fixed-editor')};
        });
        let box=await bounds();assert.equal(box.fixed,false);assert.ok(box.w<400);assert.equal(box.h,box.textH+box.padding*2);assert.equal(box.modelH,box.h);assert.equal(box.modelW,box.w);
        // 点击位于旧框空白区域内的图片，应选择图片而不是选中文字或开始编辑。
        for(const scale of [1,.5,1.25]){
            await page.evaluate(scale=>{selected.clear();selected.add('tight-text');viewport={x:60,y:100,scale};render();applyViewport();},scale);
            const point={x:60+100*scale,y:100+200*scale};
            assert.equal(await page.evaluate(p=>document.elementFromPoint(p.x,p.y)?.closest('.node')?.dataset.id,point),'nearby');
            await page.mouse.click(point.x,point.y);
            assert.deepEqual(await page.evaluate(()=>[...selected]),['nearby']);
            assert.notEqual(await content.getAttribute('contenteditable'),'true');
        }
        await page.evaluate(()=>{selected.clear();selected.add('tight-text');viewport={x:60,y:100,scale:1};render();applyViewport();});
        await tight.locator('[data-text-edit]').click();
        const live=await content.elementHandle();
        await content.fill('这是用于测试自动换行宽度的较长文字内容，拖动控制点后继续保持正确边界。');
        await page.evaluate(()=>render());assert.ok(await live.evaluate(el=>el.isConnected&&document.activeElement===el));
        await content.press('Escape');
        const wide=await bounds(),widthHandle=await tight.locator('.text-width-handle').boundingBox();
        await page.mouse.move(widthHandle.x+5,widthHandle.y+5);await page.mouse.down();await page.mouse.move(widthHandle.x-195,widthHandle.y+5,{steps:8});await page.mouse.up();
        const wrapped=await bounds();assert.ok(wrapped.wrap<wide.wrap);assert.ok(wrapped.h>wide.h);assert.equal(wrapped.h,wrapped.modelH);
        await tight.locator('[data-text-edit]').click();await content.fill('短');await content.press('Escape');
        box=await bounds();assert.ok(box.w<wrapped.w);assert.ok(box.h<wrapped.h);assert.equal(box.h,64);assert.equal(box.wrap,wrapped.wrap);
        await page.locator('#canvasTextPanel [data-text-style=background]').check();
        await page.locator('#canvasTextPanel [data-text-style=padding]').evaluate(input=>{input.value='24';input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));});
        box=await bounds();assert.equal(box.padding,24);assert.equal(box.h,box.textH+48);assert.equal(box.fixed,false);
        await page.evaluate(()=>saveCanvas());await page.waitForFunction(()=>!savingCanvasNow&&!saveCanvasAgain);
        await page.reload();await page.waitForFunction(()=>typeof nodes!=='undefined'&&nodes.some(n=>n.id==='tight-text'));
        const restoredBounds=await bounds();assert.deepEqual(restoredBounds,box);
        await page.evaluate(()=>{selected.clear();selected.add('tight-text');render();});
        await page.screenshot({path:path.join(output,'tight-bounds-dark.png')});
        assert.deepEqual(errors,[]);
        const report={passed:25,checks:['创建自动聚焦','画布直接编辑','中文换行','重绘保焦点','文字与样式历史','拖拽历史','宽度换行','角点缩放历史','背景投影对齐','复制删除历史','完成编辑按钮','分组','保存重开','无生成端口','右键创建','编辑不触发平移','非100%缩放','滑杆持续拖动与历史','工作流导出导入','旧大框自动收缩及模型几何一致','三个缩放倍率下真实点击附近节点','排除通用固定编辑器','长文换行及删字收缩','背景内边距随内容变化','换行宽度保存恢复'],errors,output,restoredBounds};
        fs.writeFileSync(path.join(output,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
    } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exit(1);});
