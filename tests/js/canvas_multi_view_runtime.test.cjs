const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {test} = require('node:test');

const classicSource = fs.readFileSync('static/js/canvas.js', 'utf8');
const smartSource = fs.readFileSync('static/js/smart-canvas.js', 'utf8');
const sharedSource = fs.readFileSync('static/js/canvas-building-multi-view.js', 'utf8');
function functionSource(source, name){
    const start = source.search(new RegExp(`(?:async )?function ${name}\\(`));
    assert.ok(start >= 0, name);
    return source.slice(start, source.indexOf('\n}', start) + 2);
}
const plain = value => JSON.parse(JSON.stringify(value));
function harness(kind, extra={}){
    const isClassic = kind === 'classic';
    const node = {id:'multi', type:'multiView', specialType:'multi-view', apiProvider:'test', model:'test-model', ...extra};
    const out = {id:'out', images:[]};
    const requests = [], errors = [], snapshots = [];
    const ref = {url:'reference.png', kind:'image'};
    const refs = {modelAny:ref, modelFront:ref, modelSide:ref, modelBack:ref, modelFrontRole:'model-front', modelSideRole:'model-front', modelBackRole:'model-front', products:{}, frontDetails:[], backDetails:[], accessories:[]};
    let clock = 0, buildings = 0, uidCounter = 0;
    const ctx = {
        window:{}, console, nodes:[node], connections:[], selected:new Set(), nowMs:()=>++clock,
        render:()=>snapshots.push(plain({pending:out._pending || [], indices:node.multiViewRunIndices || []})),
        scheduleSave:()=>{}, refreshRunNodes:()=>{}, normalizedImageQuality:v=>v,
        outputForNode:()=>out, normalizedMultiViewOutputWidth:()=>400, uid:p=>p+(++uidCounter),
        CANVAS_OUTPUT_MEDIA_LIMIT:500, outputGenerationRunMs:()=>0,
        runSnapshot:(target,prompt,refs)=>({node:{id:target.id,type:target.type},prompt,refs}), requestMetaFromResult:()=>({}),
        mergeGeneratedOutputs:(target, items, append)=>{target.generatedOutputs = [...(append ? target.generatedOutputs || [] : []),...items];},
        classicMultiViewInputRefs:()=>refs, multiViewInputRefs:()=>refs,
        classicMultiViewRoleLabel:role=>role, multiViewRoleLabel:role=>role,
        sanitizeClassicMultiViewSettings:n=>ctx.window.CanvasBuildingMultiView.normalizeNode(n),
        smartMultiViewSettingsForNode:()=>({provider_id:'test', model:'test-model'}),
        classicMultiViewMode:n=>ctx.window.CanvasBuildingMultiView.mode(n),
        smartMultiViewMode:n=>ctx.window.CanvasBuildingMultiView.mode(n),
        runClassicBuildingNode:async()=>{buildings++;}, runSmartBuildingNode:async()=>{buildings++;},
        CANVAS_REFERENCE_IMAGE_MAX:20, apiImageSize:(mode,resolution,ratio)=>ratio,
        outputUrlValue:item=>typeof item === 'string' ? item : item?.url || '',
        createCanvasImageTask:async payload=>{requests.push(payload); return {task_id:String(requests.length)};},
        waitCanvasImageTaskResult:async id=>{if(extra.failId === id) throw new Error('模拟失败');return {images:[{url:`result-${id}.png`}]};},
        runApiGeneration:async(prompt, inputs, settings)=>{requests.push({prompt, reference_images:inputs, settings});return {taskIds:[String(requests.length)]};},
        pollSmartCanvasTask:async id=>{if(extra.failId === id) throw new Error('模拟失败');return {images:[{url:`result-${id}.png`}]};},
        resultMediaUrls:()=>[], setStatus:()=>{}, toast:message=>errors.push(message), showErrorModal:message=>errors.push(message),
    };
    vm.createContext(ctx);
    vm.runInContext(sharedSource, ctx);
    const names = isClassic
        ? ['classicMultiViewReferencePlan','classicMultiViewPrompt','classicMultiViewGridForIndex','reserveClassicMultiViewSequence','syncClassicMultiViewRunState','appendOutputImages','runClassicMultiViewNode']
        : ['multiViewReferencePlan','multiViewPromptFor','generateSmartMultiView'];
    for(const name of names) vm.runInContext(functionSource(isClassic ? classicSource : smartSource, name),ctx);
    return {ctx,node,out,requests,errors,snapshots,buildings:()=>buildings,run:()=>isClassic ? ctx.runClassicMultiViewNode(node.id) : ctx.generateSmartMultiView(node)};
}

for(const kind of ['classic','smart']){
    test(`${kind}：16 种勾选组合只请求横板和选中图片，提示词作用于每张`,async()=>{
        const keys = ['detail','front','side','back'];
        for(let mask=0; mask<16; mask++){
            const options = keys.filter((key,index)=>mask & (1 << index));
            const h = harness(kind,{multiViewOptionalOutputs:options, multiViewPrompt:'搭配白色运动鞋与黑色手提包'});
            await h.run();
            assert.equal(h.requests.length,1+options.length);
            assert.equal(h.node.multiViewStatus,'done');
            assert.deepEqual(plain(h.node.multiViewRunIndices),[0,...options.map(key=>keys.indexOf(key)+1)]);
            for(const request of h.requests){
                assert.match(request.prompt,/搭配白色运动鞋与黑色手提包/);
                assert.match(request.prompt,/所有视图保持同一套搭配/);
                assert.equal(request.reference_images.length,1);
            }
            assert.match(h.requests[0].prompt,/正面全身、标准侧面全身、背面全身/);
            if(kind === 'classic'){
                assert.equal(h.snapshots[0].pending.length,h.requests.length);
                assert.deepEqual(h.snapshots[0].pending.map(item=>item.multiViewIndex),plain(h.node.multiViewRunIndices));
                assert.equal(h.out.images.length,h.requests.length);
                assert.equal(h.out._pending.length,0);
                const cols = Math.max(1,options.length);
                assert.equal(h.out.outputLayout.cols,cols);
                assert.equal(h.out.images[0].grid.w,cols);
                assert.deepEqual(plain(h.out.images.slice(1).map(item=>item.grid.col)),options.map((key,index)=>index));
                assert.deepEqual(h.requests.map(item=>item.size),['16:9',...options.map(key=>key==='detail'?'3:4':'9:16')]);
            } else {
                assert.equal(h.node.images.length,h.requests.length);
                assert.deepEqual(h.requests.map(item=>item.settings.customRatio),['16:9',...options.map(key=>key==='detail'?'3:4':'9:16')]);
            }
        }
    });
    test(`${kind}：缺少新字段的历史节点默认只生成一张，未知选项不触发任务`,async()=>{
        for(const extra of [{multiViewOutputs:[{url:'old.png'}]}, {multiViewOptionalOutputs:['unknown','board']}]){
            const h=harness(kind,extra); await h.run();
            assert.equal(h.requests.length,1);
            assert.equal(h.node.multiViewOutputs.filter(Boolean).length,1);
        }
    });
    test(`${kind}：附加图失败仍保留横板和其他成功结果`,async()=>{
        const h=harness(kind,{multiViewOptionalOutputs:['detail','back'],failId:'2'}); await h.run();
        assert.equal(h.requests.length,3);
        assert.equal(h.node.multiViewStatus,'error');
        assert.equal(h.node.multiViewOutputs.filter(Boolean).length,2);
        assert.match(h.node.multiViewError,/已保留 2 张成功图片/);
        if(kind==='classic') assert.equal(h.out.images.length,2);
        else assert.equal(h.node.images.length,2);
    });
    test(`${kind}：建筑流程不变，运行中的人物节点按画布能力决定是否可追加`,async()=>{
        const h=harness(kind,{multiViewMode:'building'}); await h.run();
        assert.equal(h.buildings(),1); assert.equal(h.requests.length,0);
        const busy=harness(kind,{multiViewStatus:'running'}); await busy.run();
        assert.equal(busy.requests.length,kind === 'classic' ? 1 : 0);
    });
}

test('保存恢复保留提示词和选择，控件转义用户内容，建筑切换不清除人物配置',()=>{
    const h=harness('classic',{multiViewOptionalOutputs:['back','detail','detail','invalid'],multiViewPrompt:'搭配 <围巾> & "包"'});
    const api=h.ctx.window.CanvasBuildingMultiView;
    api.normalizeNode(h.node);
    const restored=plain(h.node); api.normalizeNode(restored);
    assert.deepEqual(plain(restored.multiViewOptionalOutputs),['detail','back']);
    assert.equal(restored.multiViewPrompt,h.node.multiViewPrompt);
    const escape=text=>text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
    const html=api.personControlsHtml(restored,escape);
    assert.match(html,/&lt;围巾&gt; &amp;/);
    assert.equal((html.match(/ checked/g)||[]).length,2);
    assert.match(html,/本次 3 张/);
    api.setMode(restored,'building');api.setMode(restored,'person');
    assert.equal(restored.multiViewPrompt,h.node.multiViewPrompt);
    assert.deepEqual(plain(restored.multiViewOptionalOutputs),['detail','back']);
});

test('刷新后恢复选中视图任务沿用紧凑布局，兼容旧版五张任务',()=>{
    for(const indices of [[0],[0,3,4],[0,1,2,3,4]]){
        const h=harness('classic',{multiViewRunIndices:indices,multiViewStatus:'running'});
        h.out._pending=indices.map(index=>({id:`p${index}`,canvasTaskId:`t${index}`,multiViewIndex:index,run:{node:{id:h.node.id}},multiViewLayout:{groupId:'saved-grid',cols:Math.max(1,indices.length-1)},grid:h.ctx.classicMultiViewGridForIndex(index,'saved-grid',indices)}));
        h.ctx.findPendingTask=id=>({out:h.out,pending:h.out._pending.find(item=>item.canvasTaskId===id)});
        h.ctx.requestMetaFromResult=()=>({});h.ctx.orderFilmStoryboardResults=()=>{};h.ctx.addGenerationLog=()=>{};
        vm.runInContext(functionSource(classicSource,'completeCanvasImageTask'),h.ctx);
        for(const index of indices) h.ctx.completeCanvasImageTask(`t${index}`,{images:[{url:`restored-${index}.png`}]});
        assert.equal(h.node.multiViewStatus,'done');
        assert.equal(h.out._pending.length,0);
        assert.equal(h.out.images.length,indices.length);
        assert.equal(h.out.images[0].grid.w,Math.max(1,indices.length-1));
        assert.deepEqual(plain(h.out.images.slice(1).map(item=>item.grid.col)),indices.slice(1).map((value,index)=>index));
        assert.ok(h.out.images.every(item=>item.grid.groupId==='saved-grid'));
    }
});

test('追加批次立即保留旧结果及等待槽，乱序完成与失败不改变序号或相互清空',async()=>{
    const h = harness('classic',{multiViewOptionalOutputs:['detail'],multiViewPrompt:'第一轮'});
    h.out.images = [{url:'old.png'}];
    h.node.generatedOutputs = ['old.png'];
    const waiting = new Map();
    h.ctx.waitCanvasImageTaskResult = id => new Promise((resolve,reject)=>waiting.set(id,{resolve,reject}));
    const first = h.run();
    await new Promise(setImmediate);
    assert.equal(h.out.images[0].url,'old.png');
    assert.deepEqual(plain(h.out._pending.map(p=>p.multiViewSequence)),[2,3]);
    h.node.multiViewOptionalOutputs = ['back'];
    h.node.multiViewPrompt = '第二轮';
    const second = h.run();
    await new Promise(setImmediate);
    assert.deepEqual(plain(h.out._pending.map(p=>p.multiViewSequence)),[2,3,4,5]);
    assert.match(h.requests[0].prompt,/第一轮/);
    assert.doesNotMatch(h.requests[0].prompt,/第二轮/);
    assert.match(h.requests[2].prompt,/第二轮/);
    waiting.get('4').resolve({images:[{url:'back.png'}]});
    waiting.get('3').resolve({images:[{url:'second-board.png'}]});
    await second;
    assert.equal(h.node.multiViewStatus,'running');
    assert.deepEqual(plain(h.out.images.map(p=>p.multiViewSequence)),[1,4,5]);
    assert.deepEqual(plain(h.out._pending.map(p=>p.multiViewSequence)),[2,3]);
    waiting.get('2').reject(new Error('细节失败'));
    waiting.get('1').resolve({images:[{url:'first-board.png'}]});
    await first;
    assert.deepEqual(plain(h.out.images.map(p=>p.multiViewSequence)),[1,2,4,5]);
    assert.equal(h.out._pending.length,1);
    assert.equal(h.out._pending[0].multiViewSequence,3);
    assert.equal(h.out._pending[0].failed,true);
    assert.equal(h.node.multiViewStatus,'error');
    assert.equal(h.node.generatedOutputs.length,4);
    assert.equal(h.node.multiViewOutputs[4].url,'back.png');
    assert.equal(h.node.multiViewOutputs[0].url,'second-board.png');
});

test('删除等待卡片后迟到的结果不会重新插入输出组',async()=>{
    const h=harness('classic');
    let resolve;
    h.ctx.waitCanvasImageTaskResult=()=>new Promise(done=>resolve=done);
    const run=h.run();
    await new Promise(setImmediate);
    h.out._pending=[];
    resolve({images:[{url:'removed.png'}]});
    await run;
    assert.equal(h.out.images.length,0);
    assert.equal(h.node.generatedOutputs.length,0);
});
