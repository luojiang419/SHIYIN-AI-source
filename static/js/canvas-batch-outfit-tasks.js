/* 批量换装：冻结单项请求，复用画布图片任务接口；结果未知时只续查，不重发。 */
window.installCanvasBatchOutfitTasks = function(){
    const active=new WeakSet(), submitting=new WeakSet();
    const copy=value=>JSON.parse(JSON.stringify(value));
    const terminal=task=>['succeeded','failed','unknown'].includes(task.status);
    function alive(node,run){return nodes.includes(node)&&String(canvas?.id||'')===run.canvasId&&node.batchOutfitRun===run;}
    function output(node,run){return nodes.find(n=>n.id===run.outputId&&n.type==='output')||outputForNode(node,760,true);}
    function update(node,run){
        if(!alive(node,run))return;
        node.running=run.tasks.some(t=>!terminal(t));
        run.status=node.running?'running':run.tasks.some(t=>t.status==='unknown')?'attention':'complete';
        node.runStatus=node.running?'running':run.tasks.some(t=>t.status!=='succeeded')?'failed':'done';
        node.runError=run.tasks.filter(t=>t.status==='failed'||t.status==='unknown').map(t=>`${t.index+1}：${t.error||'失败'}`).join('；');
        refreshRunNodes(node,output(node,run));scheduleSave();
    }
    function summary(node){
        const run=node.batchOutfitRun;if(!run)return node.batchOutfit?.schema==='categories-v2'?'每张目标执行全部服装组合；动作与背景由所有任务共用。':'每张目标独立换装，共用同一套衣物。';
        const count=status=>run.tasks.filter(t=>t.status===status).length;
        return `本轮 ${run.tasks.length} 项 · ${count('succeeded')} 完成 / ${count('failed')} 失败 / ${count('unknown')} 待确认${node.running?' · 执行中':''}`;
    }
    function snapshotPending(node,run,task){
        const out=output(node,run);run.outputId=out.id;
        const source={...run.node};delete source.batchOutfitRun;delete source.batchDemoRun;
        const snapshot=runSnapshot(source,task.payload.prompt,task.payload.reference_images);
        snapshot.taskLabel=`批量换装 ${task.index+1}/${run.tasks.length} · ${task.target.name}`;
        const pending=makePendingForRun(uid('p'),snapshot,node,{refs:task.payload.reference_images,requestSize:task.payload.size},{
            canvasTaskType:'batch-outfit-image',canvasTaskId:task.taskId,outfitRunId:run.id,outfitTaskId:task.id,
            batchIndex:task.index,batchTotal:run.tasks.length,providerId:task.payload.provider_id,model:task.payload.model,
            sourceRef:task.target,
        });
        task.pendingId=pending.id;out._pending=[...(out._pending||[]),pending];return pending;
    }
    function mark(node,run,task,status,error=''){
        if(!alive(node,run))return;
        task.status=status;task.error=error;
        const pending=pendingById(output(node,run),task.pendingId);
        if(pending){pending.failed=status==='failed'||status==='unknown';pending.error=error;pending.canvasTaskStatus=status;}
        update(node,run);
    }
    function complete(node,run,task,result){
        if(!alive(node,run))return;
        const images=(result.images||result.image_items||[]).filter(outputUrlValue);
        if(!images.length)return mark(node,run,task,'failed','模型未返回图片');
        const out=output(node,run),pending=pendingById(out,task.pendingId);
        const snapshot=pending?.run||runSnapshot(run.node,task.payload.prompt,task.payload.reference_images);
        const runMs=Date.now()-Number(task.startedAt||Date.now());snapshot.request=requestMetaFromResult(result);
        const tagged=images.map((item,i)=>({...((typeof item==='object')?item:{url:item}),outfitBatchId:run.id,outfitIndex:task.index,outfitVariant:i}));
        // 仅回填本轮结果，保留其他轮次及用户已有图片。
        const existing=(out.images||[]).filter(item=>item?.outfitBatchId===run.id&&item.outfitIndex===task.index);
        if(!existing.length)appendOutputImages(out,tagged,task.target,[{run:snapshot,runMs}]);
        const ordered=(out.images||[]).filter(item=>item?.outfitBatchId===run.id).sort((a,b)=>a.outfitIndex-b.outfitIndex||a.outfitVariant-b.outfitVariant);
        let i=0;out.images=(out.images||[]).map(item=>item?.outfitBatchId===run.id?ordered[i++]:item);
        task.outputs=tagged.map(outputUrlValue);task.status='succeeded';task.error='';
        out._pending=(out._pending||[]).filter(p=>p.id!==task.pendingId);
        const current=new Set(run.tasks.flatMap(t=>t.outputs||[]));
        node.generatedOutputs=[...(node.generatedOutputs||[]).filter(item=>!current.has(outputUrlValue(item))),...run.tasks.flatMap(t=>t.outputs||[])].slice(-CANVAS_OUTPUT_MEDIA_LIMIT);
        syncConnectedOutputsFromGenerated(node,tagged);
        addGenerationLog({run:snapshot,outputs:images,runMs});update(node,run);
    }
    async function poll(node,run,task,once=false){
        if(active.has(task))return;active.add(task);
        try{
            while(alive(node,run)){
                const res=await cascadeFetch(`/api/canvas-image-tasks/${encodeURIComponent(task.taskId)}`,{}, {cascadeTargetId:run.cascadeTargetId});
                if(!alive(node,run))return;
                if(!res.ok){mark(node,run,task,'unknown',res.status===404?'原任务已过期或服务已重启，未重新提交':'查询中断，请查询原任务');return;}
                const data=await res.json();
                if(data.status==='succeeded'){complete(node,run,task,data.result||{});return;}
                if(data.status==='failed'){
                    task.upstreamTaskId=data.upstream_task_id||'';
                    mark(node,run,task,task.upstreamTaskId?'unknown':'failed',data.error||'换装失败');return;
                }
                mark(node,run,task,'running');
                if(once)return;
                await sleep(1800);
            }
        }catch(error){if(alive(node,run))mark(node,run,task,'unknown',error.message||'查询中断，请查询原任务');}
        finally{active.delete(task);}
    }
    function requestId(task){
        const key=crypto.randomUUID().replaceAll('-','');
        task.taskId='canvas_img_'+key;
        task.payload.prompt_context={...task.payload.prompt_context,batch_outfit_request_id:key};
    }
    async function checkpoint(node,run){
        // saveCanvas 会吞掉保存异常，且并发保存时仅排队。必须核对服务端
        // 已经存有本轮所有ID，才能开始可能计费的提交。
        const deadline=Date.now()+15000;
        do{
            if(!alive(node,run))throw new Error('画布已切换，尚未提交换装任务');
            if(savingCanvasNow){await sleep(60);continue;}
            await saveCanvas();
            const response=await fetch(`/api/canvases/${encodeURIComponent(run.canvasId)}`);
            if(!response.ok)throw new Error('画布保存未确认，尚未提交换装任务');
            const saved=await response.json();
            const snapshot=saved.canvas?.nodes?.find(item=>item.id===node.id)?.batchOutfitRun;
            if(snapshot?.id===run.id&&run.tasks.every(task=>snapshot.tasks.some(item=>item.id===task.id&&item.taskId===task.taskId)))return;
            if(!savingCanvasNow&&!saveCanvasAgain)break;
            await sleep(60);
        }while(Date.now()<deadline);
        throw new Error('画布保存未确认，尚未提交换装任务；请检查保存状态后重试');
    }
    async function submit(node,run,task){
        if(!alive(node,run))return;
        mark(node,run,task,'queued');
        try{
            const accepted=await createCanvasImageTask(task.payload,{cascadeTargetId:run.cascadeTargetId});
            if(!alive(node,run))return;
            if(!accepted.task_id)throw new Error('提交结果未返回任务 ID，请查询原任务');
            task.taskId=accepted.task_id;
            const pending=pendingById(output(node,run),task.pendingId);if(pending)pending.canvasTaskId=task.taskId;
            update(node,run);await saveCanvas();await poll(node,run,task);
        }catch(error){
            const definitive=[400,401,403,409,422].includes(error.status);
            mark(node,run,task,definitive?'failed':'unknown',error.message||'提交结果待确认，请查询原任务');
        }
    }
    async function run(node,options={}){
        if(submitting.has(node)||node.running){
            if(options.cascade){
                const canvasId=String(canvas?.id||'');
                while(nodes.includes(node)&&String(canvas?.id||'')===canvasId&&node.running){
                    const targetId=cascadeTargetIdFromOptions(options);if(targetId)ensureCascadeActive(targetId);
                    await sleep(200);
                }
                if(node.runStatus==='failed')throw new Error(node.runError||'批量换装未完成');
            }
            return;
        }
        if(node.batchOutfitRun?.tasks.some(t=>t.status==='unknown'))return showErrorModal('请先查询待确认的原任务，避免重复提交。','批量换装');
        let plan=CanvasBatchOutfit.plan(node);
        if(!plan.valid){if(options.cascade)throw new Error(plan.errors.join('；'));return CanvasBatchOutfit.openPreview(node,0);}
        if(options.taskIds){
            const ids=new Set(options.taskIds),selected=plan.tasks.filter(task=>ids.has(task.id));
            if(!selected.length||selected.length!==ids.size)return showErrorModal('所选搭配已变化，请重新查看任务计划。','批量换装');
            plan={...plan,tasks:selected.map((task,index)=>({...task,index})),taskCount:selected.length,selectedOnly:true};
        }
        if(plan.taskCount>CANVAS_OUTPUT_MEDIA_LIMIT)return showErrorModal(`单轮最多 ${CANVAS_OUTPUT_MEDIA_LIMIT} 项，请分批连接目标。`,'批量换装');
        submitting.add(node);node.running=true;refreshNodes([node.id]);
        const canvasId=String(canvas?.id||'');
        try{
            const frozen=copy(node);delete frozen.batchOutfitRun;delete frozen.batchDemoRun;
            const tasks=await Promise.all(plan.tasks.map(async task=>({...task,payload:await CanvasBatchOutfit.payloadFor(frozen,task),attempt:1,startedAt:Date.now(),status:'queued'})));
            if(!nodes.includes(node)||String(canvas?.id||'')!==canvasId)return;
            const state={id:uid('outfit-run'),canvasId,node:frozen,plan:copy(plan),tasks,status:'running',cascadeTargetId:cascadeTargetIdFromOptions(options)};
            node.batchOutfitRun=state;
            for(const task of tasks){task.payload.prompt_context={...task.payload.prompt_context,batch_outfit_run_id:state.id,batch_outfit_canvas_id:canvasId};requestId(task);snapshotPending(node,state,task);}
            update(node,state);await checkpoint(node,state);
            await Promise.all(tasks.map(task=>submit(node,state,task)));
            update(node,state);
            if(options.cascade&&tasks.some(t=>t.status!=='succeeded'))throw new Error(node.runError||'批量换装未全部完成');
        }catch(error){
            if(nodes.includes(node)&&String(canvas?.id||'')===canvasId){
                const state=node.batchOutfitRun;
                if(state&&state.tasks.every(t=>t.status==='queued'))state.tasks.forEach(t=>mark(node,state,t,'failed',error.message));
                node.running=false;node.runStatus='failed';node.runError=error.message;refreshNodes([node.id]);scheduleSave();
            }
            if(options.cascade)throw error;
            showErrorModal(error.message,'批量换装');
        }finally{submitting.delete(node);}
    }
    async function retry(node){
        const state=node.batchOutfitRun;if(!state||node.running||submitting.has(node))return;
        const failed=state.tasks.filter(t=>t.status==='failed');if(!failed.length)return;
        submitting.add(node);
        try{
            const out=output(node,state);
            for(const task of failed){
                out._pending=(out._pending||[]).filter(p=>p.id!==task.pendingId);
                task.attempt++;task.startedAt=Date.now();task.status='queued';task.error='';requestId(task);snapshotPending(node,state,task);
            }
            update(node,state);await checkpoint(node,state);await Promise.all(failed.map(task=>submit(node,state,task)));
        }catch(error){
            failed.filter(t=>t.status==='queued').forEach(t=>mark(node,state,t,'failed',error.message));
            showErrorModal(error.message,'批量换装');
        }finally{submitting.delete(node);}
    }
    async function recheck(node){
        const state=node.batchOutfitRun;if(!state||node.running)return;
        await Promise.all(state.tasks.filter(t=>t.status==='unknown').map(async task=>{
            if(task.upstreamTaskId){
                try{
                    const res=await fetch('/api/image-task-query',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({provider_id:task.payload.provider_id,task_id:task.upstreamTaskId})});
                    if(!res.ok)return;
                    const result=await res.json();
                    if(result.status==='succeeded')complete(node,state,task,result);
                    else if(result.status==='failed')mark(node,state,task,'failed',result.error||'原任务失败');
                }catch(error){mark(node,state,task,'unknown',error.message);}
            }else await poll(node,state,task);
        }));
    }
    function resume(){
        for(const node of nodes.filter(n=>CanvasBatchOutfit.isNode(n)&&n.batchOutfitRun)){
            const state=node.batchOutfitRun;
            if(state.canvasId!==String(canvas?.id||'')){
                state.canvasId=String(canvas?.id||'');
                state.tasks.filter(t=>!terminal(t)).forEach(t=>{t.status='unknown';t.error='从其他画布导入，请查询原任务';});
                update(node,state);continue;
            }
            // 新打开画布只查询已保存的 ID，不重新 POST。
            for(const task of state.tasks.filter(t=>!terminal(t))){if(task.taskId)void poll(node,state,task);else mark(node,state,task,'unknown','提交结果待确认，未重新提交');}
            update(node,state);
        }
    }
    return {run,retry,recheck,resume,summary};
};
