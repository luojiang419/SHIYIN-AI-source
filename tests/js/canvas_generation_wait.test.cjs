const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');
const classic = fs.readFileSync('static/js/canvas.js', 'utf8');
const smart = fs.readFileSync('static/js/smart-canvas.js', 'utf8');
const shared = fs.readFileSync('static/js/canvas-generation-wait.js', 'utf8');
const groups = fs.readFileSync('static/js/canvas-platform-groups.js', 'utf8');
function fn(source, name){
    const start = source.search(new RegExp('(?:async )?function ' + name + '\\('));
    assert.ok(start >= 0, name);
    return source.slice(start, source.indexOf('\n}', start) + 2);
}
function environment(values={}){
    const context = vm.createContext({window:{}, CSS:{escape:value=>value}, ...values});
    vm.runInContext(shared, context);
    return context;
}
function animation(kind='image', state='running'){
    const parts = new Map(['stage','elapsed','estimate'].map(name => [`[data-wait-${name}]`,{textContent:'',hidden:false}]));
    return {dataset:{generationKind:kind, generationPhase:state}, innerHTML:'original',
        setAttribute(name,value){this[name]=value;},
        querySelector(selector){return selector === '.generation-wait__progress' ? {} : parts.get(selector);}};
}

test('真实排队、上游运行和保存状态可切换，陈旧队列信息不会盖过运行状态', () => {
    const {phase} = environment().window.CanvasGenerationWait;
    for(const status of ['queued', ' QUEUING ', 'in_queue', 'waiting']) assert.equal(phase({status}), 'queued');
    assert.equal(phase({status:'running', upstream_status:'queued'}), 'queued');
    assert.equal(phase({status:'queued', upstream_status:'processing'}), 'running');
    assert.equal(phase({status:'finalizing', upstream_status:'queued'}), 'running');
    assert.equal(phase({status:'running', generationPhase:'queued'}), 'running');
    assert.equal(phase({status:'jimeng_pending', queue_info:{queue_idx:3, queue_length:8}}), 'queued');
    assert.equal(phase({status:'pending', queueInfo:{queue_idx:0, queue_length:8, queue_status:'running'}}), 'running');
    assert.equal(phase({status:'recovery_pending'}), 'running');
    assert.equal(phase({}), 'running');
});

test('同状态不重建动画，不同媒体的标记稳定且翻译文本经过转义', () => {
    const context=environment();
    const wait=context.window.CanvasGenerationWait;
    assert.equal(wait.markup({kind:'video'}), wait.markup({kind:'video'}));
    assert.match(wait.markup({kind:'video'}), /正在生成视频/);
    assert.match(wait.markup({kind:'image', phase:'queued'}), /generation-wait__waiting-card/);
    const element=animation('video');
    assert.equal(wait.update(element, 'running'), false);
    assert.equal(element.innerHTML, 'original');
    assert.equal(wait.update(element, 'queued'), true);
    assert.equal(element.dataset.generationKind, 'video');
    assert.match(element.innerHTML, /generation-wait__waiting-card/);
    assert.equal(wait.update(element, 'running'), true);
    assert.match(element.innerHTML, /generation-wait__scene/);
    context.window.StudioI18n={t:()=>'<img src=x onerror="bad">'};
    const html=wait.markup({});
    assert.ok(!html.includes('<img'));
    assert.match(html, /&lt;img/);
});

test('经典画布在原始格子内从排队变为生成，取消按钮、耗时和失败查询保留', () => {
    const element=animation('video');
    let lookups=0;
    const context=environment({
        nodesEl:{querySelector(){lookups++;return element;}},
        escapeAttr:String, escapeHtml:String, tr:key=>key,
        pendingOutputStyle:()=> ' style="aspect-ratio:9/16"', pendingOutputTimeLabel:()=> '00:38'
    });
    vm.runInContext(fn(classic,'renderPendingOutput')+'\n'+fn(classic,'syncPendingGenerationWait'),context);
    const pending={id:'pending-video',canvasTaskType:'online-video',canvasTaskId:'task-video'};
    assert.match(context.renderPendingOutput(pending), /data-generation-kind="video"/);
    assert.match(context.renderPendingOutput(pending), /output-cancel-task/);
    assert.match(context.renderPendingOutput(pending), /00:38/);
    assert.match(context.renderPendingOutput(pending), /aspect-ratio:9\/16/);
    context.syncPendingGenerationWait(pending,{status:'running',upstream_status:'queued'});
    assert.equal(pending.generationPhase,'queued');
    assert.equal(element.dataset.generationPhase,'queued');
    context.syncPendingGenerationWait(pending,{status:'running',upstream_status:'queued'});
    assert.equal(lookups,2);
    context.syncPendingGenerationWait(pending,{status:'running',upstream_status:'processing'});
    assert.equal(element.dataset.generationPhase,'running');
    assert.equal(lookups,3);
    assert.match(context.renderPendingOutput({...pending,failed:true,recoverTaskId:'recover'}), /output-recover-query/);
    assert.doesNotMatch(context.renderPendingOutput({...pending,failed:true}), /generation-wait__/);
});

test('经典图片轮询由真实任务状态驱动，完成和失败仍交给原有入口', async () => {
    for(const terminal of ['succeeded','failed']){
        const pending={id:'pending-image'};
        const element=animation();
        const states=[{status:'queued'},{status:'running'},{status:terminal,result:{images:['result.png']},error:'provider error'}];
        let completed=0,failed=0,requests=0;
        const context=environment({
            nodesEl:{querySelector:()=>element},activeCanvasTaskPolls:new Set(),findPendingTask:()=>({pending}),
            cascadeFetch:async()=>({ok:true,json:async()=>{requests++;return states.shift();}}),
            sleep:async()=>{},ensureCascadeActive:()=>{},tr:key=>key,
            completeCanvasImageTask:()=>completed++,failCanvasImageTask:()=>failed++,
            normalizeCanvasTaskError:error=>error.message,isCascadeAbortError:()=>false
        });
        vm.runInContext(fn(classic,'syncPendingGenerationWait')+'\n'+fn(classic,'pollCanvasImageTask'),context);
        assert.equal(await context.pollCanvasImageTask('image-task'),terminal);
        assert.equal(requests,3);
        assert.equal(completed,terminal==='succeeded'?1:0);
        assert.equal(failed,terminal==='failed'?1:0);
        assert.equal(context.activeCanvasTaskPolls.size,0);
    }
});

test('智能画布只更新对应任务的输出槽，不重绘其他格子', () => {
    const first=animation(),second=animation();
    const tasks=[{taskId:'one',slotId:'slot-one',kind:'video'},{taskId:'two',slotId:'slot-two',kind:'image'}];
    const slots=[{id:'slot-one',taskId:'one',status:'loading'},{id:'slot-two',taskId:'two',status:'loading'}];
    const node={id:'output',pendingTasks:tasks,generationSlots:slots,runSettings:{apiKind:'video'}};
    const context=environment({
        nodes:[node],smartPendingTasks:item=>item.pendingTasks||[],smartGenerationSlots:item=>item.generationSlots||[],
        smartNodeDomIndex:new Map([['output',{querySelector:selector=>({querySelectorAll:()=>[selector.includes('slot-one')?first:second]})}]])
    });
    vm.runInContext(fn(smart,'smartGenerationWaitHtml')+'\n'+fn(smart,'syncSmartGenerationWait'),context);
    context.syncSmartGenerationWait('one',{status:'queued'});
    assert.equal(first.dataset.generationPhase,'queued');
    assert.equal(second.innerHTML,'original');
    assert.equal(slots[0].generationPhase,'queued');
    assert.equal(slots[1].generationPhase,undefined);
    assert.match(context.smartGenerationWaitHtml(node,tasks[0]),/data-generation-kind="video"/);
    assert.match(context.smartGenerationWaitHtml(node,tasks[0]),/data-generation-phase="queued"/);
    context.syncSmartGenerationWait('one',{status:'running'});
    assert.equal(first.dataset.generationPhase,'running');
});

test('输出等待数量决定网格宽度，不再将两个标准格子挤进单列宽度', () => {
    const start=groups.indexOf('function grid(');
    const end=groups.indexOf('\n        }',start)+10;
    const columns=groups.match(/const outputColumns =[^\n]+/)[0];
    const context=vm.createContext({mediaMembers:()=>[]});
    vm.runInContext(columns+'\n'+groups.slice(start,end),context);
    for(const count of [0,1,2,3,4,9]){
        const group={w:300,items:[],_pending:Array.from({length:count},()=>({}))};
        context.grid(group);
        const cols=Math.max(1,Math.ceil(Math.sqrt(count)));
        assert.ok(group.w>=Math.max(300,cols*268+20));
        assert.equal(group.h,Math.max(180,82+Math.ceil(count/cols)*268));
        if(count>1) assert.ok((group.w-48-(cols-1)*28)/cols>=240);
    }
    const custom={w:900,items:[],_pending:[{}]};context.grid(custom);
    assert.equal(custom.w,900);
});

test('H3 真实采样快照展示步数、总耗时和动态剩余时间，解码保存不沿用采样步数', () => {
    const wait=environment().window.CanvasGenerationWait;
    const now=Date.now(), start=now-316000;
    const task={status:'running',created_at:start/1000,raw:{status:'running',sampling_timing:{
        stage:'sample',completed_steps:2,total_steps:35,estimated_completion_at:(now+185000)/1000
    }}};
    let data=wait.progress(task,now);
    assert.deepEqual(JSON.parse(JSON.stringify(wait.presentation(data,now))),{
        stage:'当前阶段 2/35',elapsed:'已用 5分16秒',estimate:'预计还需 3分05秒'
    });
    assert.equal(wait.presentation(data,now+1000).elapsed,'已用 5分17秒');
    assert.equal(wait.presentation(data,now+1000).estimate,'预计还需 3分04秒');
    task.raw.sampling_timing.stage='decode';
    assert.equal(wait.presentation(wait.progress(task,start),now).stage,'当前阶段 · 解码音画');
    task.status='finalizing';
    data=wait.progress(task,start);
    assert.equal(wait.presentation(data,now).stage,'当前阶段 · 合成保存');
    assert.equal(data.deadline,null);
    task.status='running';task.upstream_status='queued';task.raw.queue_position=3;
    data=wait.progress(task,start);
    assert.equal(data.deadline,null);
    assert.equal(wait.presentation(data,now).stage,'当前阶段 · 排队中');
});

test('优云嵌套响应自动读取 ETA，0 秒、过期预估和超出预估分别展示', () => {
    const wait=environment().window.CanvasGenerationWait;
    const now=Date.now();
    const task={status:'running',created_at:(now-10000)/1000,updated_at:now/1000,
        raw:{task:{status:'running',estimated_remaining_seconds:120}}};
    let data=wait.progress(task);
    assert.equal(wait.presentation(data,now+30000).estimate,'预计还需 1分30秒');
    assert.equal(wait.presentation(data,now+91000).estimate,'正在同步预计时间');
    task.raw.task.estimated_remaining_seconds=0;
    assert.equal(wait.presentation(wait.progress(task),now).estimate,'正在收尾，等待状态更新');
    task.raw={sampling_timing:{stage:'sample',estimated_completion_at:(now-10000)/1000}};
    data=wait.progress(task);
    assert.equal(wait.presentation(data,now).estimate,'用时超过预估，仍在处理');
});

test('支持通用进度字段；缺少 ETA 时只展示真实状态和已用时间', () => {
    const wait=environment().window.CanvasGenerationWait;
    const now=Date.now();
    const data=wait.progress({raw:{data:{progress:{current:4,total:20},estimated_remaining_seconds:45}},updated_at:now/1000},now-9000);
    assert.equal(wait.presentation(data,now).stage,'当前阶段 4/20');
    assert.equal(wait.presentation(data,now).estimate,'预计还需 45秒');
    const unknown=wait.progress({status:'running'},now-9000);
    assert.equal(wait.presentation(unknown,now).elapsed,'已用 9秒');
    assert.equal(wait.presentation(unknown,now).estimate,'');
    assert.equal(wait.presentation(unknown,now).stage,'当前阶段 · 生成中');
    const percentage=wait.progress({raw:{progress:42}},now);
    assert.equal(wait.presentation(percentage,now).stage,'当前阶段 · 生成中 42%');
});

test('同一阶段更新真实步数时保留 SVG，多个视频任务的计时互不覆盖', () => {
    const wait=environment().window.CanvasGenerationWait;
    const first=animation('video'),second=animation('video');
    const now=Date.now();
    const local=wait.progress({raw:{sampling_timing:{stage:'sample',completed_steps:2,total_steps:35}}},now-316000);
    const cloud=wait.progress({raw:{task:{estimated_remaining_seconds:100}}},now-8000);
    wait.update(first,'running',local);wait.update(second,'running',cloud);
    assert.equal(first.innerHTML,'original');
    assert.equal(second.innerHTML,'original');
    assert.equal(first.querySelector('[data-wait-stage]').textContent,'当前阶段 2/35');
    wait.update(first,'running',{...local,completed:3});
    assert.equal(first.innerHTML,'original');
    assert.equal(first.querySelector('[data-wait-stage]').textContent,'当前阶段 3/35');
    wait.refresh(first,now+1000);wait.refresh(second,now+1000);
    assert.equal(first.querySelector('[data-wait-elapsed]').textContent,'已用 5分17秒');
    assert.equal(second.querySelector('[data-wait-elapsed]').textContent,'已用 9秒');
});

test('智能视频轮询更新指定输出节点，成功或失败后清理临时进度', async () => {
    for(const terminal of ['succeeded','failed']){
        const element=animation('video');
        const output={id:'video-output',pending:1,runStartedAt:Date.now()-1000};
        const source={id:'video-source'};
        const replies=[{status:'running',raw:{sampling_timing:{stage:'sample',completed_steps:2,total_steps:35}}},
            {status:terminal,result:{videos:['result.mp4']},error:'生成失败'}];
        let checked=false;
        const context=environment({nodes:[source,output],canvas:{id:'fixture'},
            smartPendingTasks:()=>[],smartGenerationSlots:()=>[],
            smartNodeDomIndex:new Map([[output.id,{querySelectorAll:()=>[element]}]]),
            fetch:async()=>({ok:true,json:async()=>{
                if(replies.length===1){
                    assert.equal(element.querySelector('[data-wait-stage]').textContent,'当前阶段 2/35');
                    checked=true;
                }
                return replies.shift();
            }}),sleep:async()=>{},tr:key=>key,resultMediaUrls:result=>result.videos,
        });
        context.window.CanvasFilmNodes={setVideoPromptStatus:()=>{},videoGenerationOutputs:urls=>urls};
        vm.runInContext(fn(smart,'syncSmartGenerationWait')+'\n'+fn(smart,'runPersistentSmartVideo'),context);
        if(terminal==='succeeded') assert.equal((await context.runPersistentSmartVideo({},source,output))[0],'result.mp4');
        else await assert.rejects(context.runPersistentSmartVideo({},source,output),/生成失败/);
        assert.equal(checked,true);
        assert.equal(output.generationProgress,undefined);
        assert.equal(source.generationProgress,undefined);
    }
});

test('LinkFox V3 数字状态识别排队，结果条目状态和扣点不被误用为阶段或 ETA', () => {
    const wait=environment().window.CanvasGenerationWait;
    const now=Date.now();
    const task={provider_id:'linkfox',status:'running',upstream_status:'1',created_at:(now-16000)/1000,
        raw:{code:200,data:{id:'2103060316882571264',status:1,count:35,resultList:[{status:0}]}}};
    assert.equal(wait.phase(task),'queued');
    let view=wait.presentation(wait.progress(task),now);
    assert.equal(view.stage,'当前阶段 · 排队中');
    assert.equal(view.elapsed,'已用 16秒');
    assert.equal(view.estimate,'');
    task.upstream_status='2';task.raw.data.status=2;task.raw.data.resultList[0].status=1;
    assert.equal(wait.phase(task),'running');
    assert.equal(wait.phase({...task,status:'queued'}),'running');
    view=wait.presentation(wait.progress(task),now);
    assert.equal(view.stage,'当前阶段 · 生成中');
    assert.equal(view.estimate,'');
    assert.equal(wait.phase({status:'running',raw:{data:{status:1}}}),'running');
    assert.equal(wait.phase({provider_id:'linkfox',status:'finalizing',upstream_status:'1'}),'running');
    assert.equal(wait.phase({provider_id:'linkfox',status:'running',raw:{status:'PROCESSING'}}),'running');
});

test('LinkFox 官方 videoProgress 展示多视频完成数，不伪装为采样步数', () => {
    const wait=environment().window.CanvasGenerationWait;
    const now=Date.now();
    const task={provider_id:'linkfox',status:'running',raw:{data:{status:2,videoProgress:{
        totalCount:3,queuedCount:1,makingCount:1,successCount:1,failCount:0,completedCount:1
    }}}};
    const data=wait.progress(task,now-8000),view=wait.presentation(data,now);
    assert.equal(data.total,null);
    assert.equal(view.stage,'视频进度 1/3');
    assert.equal(view.elapsed,'已用 8秒');
    assert.equal(view.estimate,'');
    task.raw.data.videoProgress.completedCount=2;
    assert.equal(wait.presentation(wait.progress(task),now).stage,'视频进度 2/3');
});

test('可灵 CLI 包装响应识别 QUEUING/RUNNING，起止时间不当作预计完成时间', () => {
    const wait=environment().window.CanvasGenerationWait;
    const now=Date.now();
    const task={provider_id:'kling-cli',status:'running',created_at:(now-30000)/1000,
        raw:{ok:true,status:200,body:{status:'QUEUING',createTime:now-30000,finishTime:0,works:[]}}};
    assert.equal(wait.phase(task),'queued');
    assert.equal(wait.presentation(wait.progress(task),now).stage,'当前阶段 · 排队中');
    task.raw.body.status='RUNNING';
    assert.equal(wait.phase(task),'running');
    const data=wait.progress(task);
    assert.equal(data.deadline,null);
    assert.equal(wait.presentation(data,now).elapsed,'已用 30秒');
    assert.equal(wait.presentation(data,now).estimate,'');
    // 使用现有统一 ETA 字段时仍能透过 CLI body 读取，不增加独立或付费请求。
    task.raw.body.estimated_remaining_seconds=120;
    task.updated_at=now/1000;
    assert.equal(wait.presentation(wait.progress(task),now).estimate,'预计还需 2分00秒');
});
