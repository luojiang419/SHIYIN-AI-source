/* 仅隔离演示页面加载；复用正式画布节点、连线、编组、撤销和持久化。 */
(function(){
    'use strict';
    const planner=window.BatchOutfitPlanner;
    const isNode=node=>node?.type==='batchGenerator'&&node.batchMode==='shared-outfit';
    const escape=escapeHtml;
    const polls=new Set();
    const previewScrolls=new Map();
    let dialog=null,activeDialogNode='',selectedTask=0;
    const labels=planner.ROLE_NAMES;
    const statusText={planned:'待执行',queued:'排队中',running:'处理中',succeeded:'完成 · 模拟',failed:'失败 · 模拟'};
    function collect(node,role){
        const result=[],seen=new Set();
        for(const connection of connections.filter(c=>c.to===node.id&&(c.inputRole||'batch-targets')===role)){
            const source=nodes.find(n=>n.id===connection.from);
            for(const [i,ref] of mediaRefsFromNode(source).entries()){
                if(!ref.url||mediaKindForRef(ref)!=='image'||seen.has(ref.url))continue;
                seen.add(ref.url);result.push({id:ref.nodeId||(source?.type==='image'?source.id:source.id+':'+i),url:ref.url,name:ref.name||source.title||'图片',kind:'image'});
            }
        }
        return result;
    }
    function config(node){return node.batchOutfit||=( {roles:{},overrides:{},preserve:{identity:true,pose:true,scene:true,frame:true},simulateFailure:true});}
    function plan(node){return planner.build({targets:collect(node,'batch-targets'),shared:collect(node,'batch-shared'),config:config(node),settings:{provider:node.apiProvider,model:node.model,ratio:node.ratio,resolution:node.resolution}});}
    function busy(node){return node.batchDemoRun?.status==='running';}
    async function payloadFor(node,task){
        return {prompt:task.prompt,provider_id:resolveImageProviderId(node.apiProvider||'shiying'),model:resolveImageModel(node.model),
            size:await batchGeneratorSizeForRef(node,task.target),quality:normalizedImageQuality(node.quality||'high')||'high',
            reference_images:task.reference_images,auto_optimize_prompt:false,
            prompt_context:{node_type:'batchGenerator',batch_mode:'shared-outfit',batch_index:task.index}};
    }
    function notify(node){refreshNodes([node.id,...nodes.filter(n=>n.batchDemoOwner===node.id).map(n=>n.id)]);scheduleSave();}
    function commit(node,fn){if(busy(node))return;pushUndo();fn(config(node));notify(node);}
    function thumb(ref){return `<img src="${escape(ref.url)}" alt="${escape(ref.name)}">`;}
    function roleOptions(role){return Object.entries(labels).map(([key,value])=>`<option value="${key}" ${key===role?'selected':''}>${value}</option>`).join('');}
    function taskCard(task,index,c){
        const inputs=task.reference_images.map((ref,i)=>{
            const role=i===0?'人物':labels[c.roles?.[task.shared[i-1]?.id]||'reference'];
            return `<span class="bo-task-input" title="图${i+1} · ${escape(role)} · ${escape(ref.name)}">${thumb(ref)}<small>图${i+1} · ${escape(role)}</small></span>`;
        }).join('<span class="bo-task-plus" aria-hidden="true">+</span>');
        return `<button type="button" data-detail="${index}" aria-label="查看任务${index+1}：${escape(task.target.name)}，${task.reference_images.length}张输入"><span class="bo-task-head"><span>${escape(task.target.name)}<small>${task.reference_images.length} 张输入${task.framing==='close'?' · 局部近景':''}${task.excluded.length?' · 已排除单品':''}</small></span><span class="bo-task-action">查看 / 例外 →</span></span><span class="bo-task-inputs">${inputs}</span></button>`;
    }
    function layoutTaskPreview(el,node){
        const section=el.querySelector('.bo-task-preview'),list=section?.querySelector('.bo-task-list');
        if(!list)return;
        const cards=[...list.children],rows=[...new Set(cards.map(card=>card.offsetTop))].sort((a,b)=>a-b);
        if(rows.length){
            const lastTop=rows[Math.min(2,rows.length-1)];
            const bottom=Math.max(...cards.filter(card=>card.offsetTop===lastTop).map(card=>card.offsetTop+card.offsetHeight));
            list.style.maxHeight=(bottom-rows[0])+'px';
        }
        list.scrollTop=previewScrolls.get(node.id+':'+section.dataset.taskView)||0;
        section.querySelector('.bo-preview-hint').textContent=rows.length>3?'最多显示 3 行 · 向下滚动查看更多':'已显示全部 '+cards.length+' 项';
    }
    function renderBody(node){
        const p=plan(node),c=config(node),locked=busy(node),wrap=document.createElement('div');
        const taskView=node.batchTaskView==='thumbnails'?'thumbnails':'list';
        wrap.className='bo-body';
        const selected=p.tasks.filter(t=>t.excluded.length||t.framing==='close').length;
        wrap.innerHTML=`<div class="bo-badge">设计演示 · 无模型费用</div>
            <fieldset ${locked?'disabled':''}>
            <div class="bo-section" data-bo-input="batch-targets"><div class="bo-row"><b>A · 目标图片</b><span>${p.targets.length} 张</span></div>
            <div class="bo-thumbs">${p.targets.map(ref=>`<span>${thumb(ref)}<small>${escape(ref.name)}</small></span>`).join('')||'<span class="bo-muted">从图片组右侧端口拖线到 A</span>'}</div></div>
            <div class="bo-section" data-bo-input="batch-shared"><div class="bo-row"><b>B · 共享参考</b><span>${p.shared.length} 件 · 不增加任务数</span></div>
            <div class="bo-shared">${p.shared.map(ref=>`<label class="bo-garment">${thumb(ref)}<span>${escape(ref.name)}<select data-role="${escape(ref.id)}" aria-label="${escape(ref.name)}角色">${roleOptions(c.roles?.[ref.id]||'reference')}</select></span><input type="checkbox" data-shared="${escape(ref.id)}" aria-label="启用${escape(ref.name)}" ${!(c.disabled||[]).includes(ref.id)?'checked':''}></label>`).join('')||'<span class="bo-muted">把衣物组或多个单图连接到 B</span>'}</div></div>
            <div class="bo-options">${Object.entries({identity:'人物身份',pose:'姿态',scene:'原背景',frame:'原构图'}).map(([key,label])=>`<label><input type="checkbox" role="switch" class="bo-mini-switch" data-preserve="${key}" ${c.preserve?.[key]!==false?'checked':''}><span>${label}</span></label>`).join('')}</div>
            <label class="bo-field">共同补充要求<textarea data-instruction placeholder="补充所有任务共同遵守的要求" rows="2">${escape(c.instruction||'')}</textarea></label>
            <div class="bo-settings"><label>模型<select data-setting="model" aria-label="模型"><option value="gemini-3-pro-image-preview">gemini-3-pro-image-preview</option></select></label><label>画幅<select data-setting="ratio" aria-label="画幅"><option value="portrait43">3:4</option><option value="source">原图比例</option></select></label><label>分辨率<select data-setting="resolution" aria-label="分辨率"><option value="2k">2K</option><option value="4k">4K</option></select></label></div>
            </fieldset>
            <div class="bo-section bo-task-preview" data-task-view="${taskView}"><div class="bo-row"><b>任务预览 · ${p.taskCount} 项</b><div class="bo-view-switch" role="group" aria-label="任务预览视图">${[['list','列表'],['thumbnails','缩略图']].map(([view,label])=>`<button type="button" data-task-view="${view}" aria-pressed="${taskView===view}">${label}</button>`).join('')}</div></div><div class="bo-row"><span>${selected} 项有例外</span><span class="bo-preview-hint">最多显示 3 行</span></div><div class="bo-task-list" role="region" aria-label="任务预览列表" tabindex="0">${p.tasks.map((t,i)=>taskCard(t,i,c)).join('')}</div></div>
            ${p.errors.length?`<div class="bo-error" role="alert">${p.errors.map(escape).join('<br>')}</div>`:''}
            <div class="bo-row bo-total"><b>${p.taskCount} 张目标 × 1 套 = ${p.taskCount} 项</b><button type="button" data-preview>查看最终请求</button></div>
            <label class="bo-small"><input type="checkbox" data-failure ${c.simulateFailure?'checked':''} ${locked?'disabled':''}>模拟第3项失败，验证单项重试</label>
            <button type="button" class="bo-primary" data-run ${!p.valid||locked?'disabled':''}>${locked?'模拟执行中 · 本轮参数已冻结':'模拟执行 '+p.taskCount+' 项'}</button>
            <div class="bo-small" aria-live="polite">${runSummary(node)}</div>
            ${node.batchDemoRun?.tasks?.some(t=>t.status==='failed')?`<button type="button" data-retry ${locked?'disabled':''}>仅重试失败项 · 成功项不重复执行</button>`:''}`;
        for(const key of ['ratio','resolution'])wrap.querySelector(`[data-setting="${key}"]`).value=node[key]||({ratio:'portrait43',resolution:'2k'})[key];
        const taskList=wrap.querySelector('.bo-task-list');
        taskList.addEventListener('wheel',e=>e.stopPropagation(),{passive:true});
        taskList.addEventListener('scroll',()=>previewScrolls.set(node.id+':'+taskView,taskList.scrollTop),{passive:true});
        wrap.addEventListener('mousedown',e=>e.stopPropagation());wrap.addEventListener('click',e=>e.stopPropagation());
        wrap.addEventListener('change',e=>{
            const el=e.target;
            if(el.dataset.role)commit(node,c=>{c.roles||={};c.roles[el.dataset.role]=el.value;});
            else if(el.dataset.shared)commit(node,c=>{const set=new Set(c.disabled||[]);el.checked?set.delete(el.dataset.shared):set.add(el.dataset.shared);c.disabled=[...set];});
            else if(el.dataset.preserve)commit(node,c=>{c.preserve||={};c.preserve[el.dataset.preserve]=el.checked;});
            else if(el.hasAttribute('data-instruction'))commit(node,c=>c.instruction=el.value);
            else if(el.dataset.setting)commit(node,()=>node[el.dataset.setting]=el.value);
            else if(el.hasAttribute('data-failure'))commit(node,c=>c.simulateFailure=el.checked);
        });
        wrap.addEventListener('click',e=>{
            const b=e.target.closest('button');if(!b)return;
            if(b.hasAttribute('data-task-view')){node.batchTaskView=b.dataset.taskView;refreshNodes([node.id]);scheduleSave();}
            if(b.hasAttribute('data-detail'))openPreview(node,Number(b.dataset.detail));
            if(b.hasAttribute('data-preview'))openPreview(node,0);
            if(b.hasAttribute('data-run'))void run(node);
            if(b.hasAttribute('data-retry'))void retry(node);
        },true);
        if(locked&&!polls.has(node.id))queueMicrotask(()=>poll(node));
        return wrap;
    }
    function runSummary(node){
        const run=node.batchDemoRun;if(!run)return '尚未执行；结果仅模拟任务状态，不生成图片。';
        const success=run.tasks.filter(t=>t.status==='succeeded').length,failed=run.tasks.filter(t=>t.status==='failed').length;
        return `本轮 ${run.tasks.length} 项：${success} 完成 / ${failed} 失败 / ${run.tasks.length-success-failed} 待完成 · 模拟`;
    }
    async function request(url,data){const response=await fetch(url,{method:data?'POST':'GET',headers:{'Content-Type':'application/json'},...(data?{body:JSON.stringify(data)}:{})});const value=await response.json();if(!response.ok)throw Error(value.detail||'请求失败');return value;}
    async function run(node){
        if(busy(node)||node._batchDemoSubmitting)return;
        const p=plan(node);if(!p.valid)return openPreview(node,0);
        node._batchDemoSubmitting=true;
        try{const tasks=await Promise.all(p.tasks.map(async task=>({...task,payload:await payloadFor(node,task)})));node.batchDemoRun=await request('/api/batch-outfit-lab/runs',{tasks,settings:p.settings,simulateFailure:!!config(node).simulateFailure});notify(node);void poll(node);}
        catch(e){showErrorModal(e.message,'演示任务');}finally{delete node._batchDemoSubmitting;}
    }
    async function retry(node){
        if(busy(node)||node._batchDemoSubmitting||!node.batchDemoRun)return;
        node._batchDemoSubmitting=true;
        try{node.batchDemoRun=await request('/api/batch-outfit-lab/runs/'+node.batchDemoRun.id+'/retry',{});notify(node);void poll(node);}
        catch(e){showErrorModal(e.message,'演示重试');}finally{delete node._batchDemoSubmitting;}
    }
    async function poll(node){
        if(polls.has(node.id)||!node.batchDemoRun)return;
        polls.add(node.id);const runId=node.batchDemoRun.id;
        try{do{
            const value=await request('/api/batch-outfit-lab/runs/'+runId);
            if(!nodes.includes(node)||node.batchDemoRun?.id!==runId)return;
            node.batchDemoRun=value;notify(node);
            if(value.status!=='running')break;
            await new Promise(resolve=>setTimeout(resolve,350));
        }while(true);}catch(e){toast('演示查询中断，可刷新恢复：'+e.message);}finally{polls.delete(node.id);}
    }
    function openPreview(node,index){
        if(!dialog){dialog=document.createElement('dialog');dialog.className='bo-dialog';dialog.setAttribute('aria-label','批量任务预览与逐项例外');document.body.appendChild(dialog);dialog.addEventListener('click',e=>{if(e.target===dialog)dialog.close();});}
        activeDialogNode=node.id;selectedTask=index;paintDialog();if(!dialog.open)dialog.showModal();
    }
    function paintDialog(){
        const node=nodes.find(n=>n.id===activeDialogNode);if(!node)return dialog.close();
        const p=plan(node),c=config(node),task=p.tasks[Math.min(selectedTask,p.tasks.length-1)];
        dialog.innerHTML=`<header><div><b>执行前核对</b><small>${p.taskCount} 项 · 每项输出 1 张 · 本页只演示参数</small></div><button type="button" data-close aria-label="关闭任务预览">关闭</button></header>
            ${p.errors.length?`<div class="bo-error" role="alert">${p.errors.map(escape).join('<br>')}</div>`:''}
            <nav>${p.tasks.map((t,i)=>`<button type="button" data-task="${i}" aria-pressed="${task?.id===t.id}">${i+1} · ${escape(t.target.name)}</button>`).join('')}</nav>
            ${task?`<div class="bo-detail-grid"><section><h3>本项参考范围</h3><div class="bo-detail-target">${thumb(task.target)}<span>${escape(task.target.name)} · 图1</span></div>
            <fieldset ${busy(node)?'disabled':''}><div class="bo-detail-garments">${p.shared.filter(r=>!(c.disabled||[]).includes(r.id)).map(ref=>`<label>${thumb(ref)}<span>${escape(labels[c.roles?.[ref.id]||'reference'])}</span><input type="checkbox" data-task-ref="${escape(ref.id)}" aria-label="本项使用${escape(labels[c.roles?.[ref.id]||'reference'])}" ${!task.excluded.includes(ref.id)?'checked':''}></label>`).join('')}</div>
            <label class="bo-field">本项构图<select data-framing aria-label="本项构图"><option value="original" ${task.framing!=='close'?'selected':''}>保留原构图</option><option value="close" ${task.framing==='close'?'selected':''}>局部近景 · 不补画外身体</option></select></label>
            <label class="bo-field">仅本项补充<textarea data-task-note rows="2" placeholder="只应用到这张目标图">${escape(c.overrides?.[task.target.id]?.note||'')}</textarea></label></fieldset></section>
            <section><h3>最终发送 ${task.reference_images.length} 张图片</h3><div class="bo-attachments">${task.reference_images.map((ref,i)=>`<span>${thumb(ref)}<small>图${i+1} · ${escape(i===0?'目标':ref.name)}</small></span>`).join('')}</div><h3>本项最终提示词</h3><pre data-final-prompt>${escape(task.prompt)}</pre><details><summary>查看接口请求结构</summary><pre data-payload>${escape(JSON.stringify({provider_id:node.apiProvider,model:node.model,aspect_ratio:node.ratio==='source'?'source':'3:4',resolution:node.resolution,reference_images:task.reference_images,prompt:task.prompt},null,2))}</pre></details></section></div>`:''}
            <footer><span>修改仅影响下次执行；运行中的任务使用提交时快照。</span><button type="button" class="bo-primary" data-confirm ${!p.valid||busy(node)?'disabled':''}>${busy(node)?'本轮执行中':'按此计划模拟执行 '+p.taskCount+' 项'}</button></footer>`;
        dialog.onclick=e=>{const b=e.target.closest('button');if(!b)return;if(b.hasAttribute('data-close'))dialog.close();if(b.hasAttribute('data-task')){selectedTask=Number(b.dataset.task);paintDialog();}if(b.hasAttribute('data-confirm')){dialog.close();void run(node);}};
        dialog.onchange=e=>{
            if(!task||busy(node))return;
            const el=e.target;
            commit(node,c=>{
                c.overrides||={};const o=c.overrides[task.target.id]||=( {});
                if(el.dataset.taskRef){const ids=new Set(o.excluded||[]);el.checked?ids.delete(el.dataset.taskRef):ids.add(el.dataset.taskRef);o.excluded=[...ids];}
                if(el.hasAttribute('data-framing'))o.framing=el.value;
                if(el.hasAttribute('data-task-note'))o.note=el.value;
            });paintDialog();
        };
        if(task){
            dialog.dataset.previewTask=task.id;
            void payloadFor(node,task).then(payload=>{
                if(dialog.open&&dialog.dataset.previewTask===task.id&&activeDialogNode===node.id){const output=dialog.querySelector('[data-payload]');if(output)output.textContent=JSON.stringify(payload,null,2);}
            }).catch(error=>{const output=dialog.querySelector('[data-payload]');if(output)output.textContent='请求尺寸尚未就绪：'+error.message;});
        }
    }
    function renderResult(node){
        const owner=nodes.find(n=>n.id===node.batchDemoOwner),run=owner?.batchDemoRun;
        const el=document.createElement('div');el.className='node group-node bo-result-node';el.dataset.id=node.id;
        el.style.cssText=`left:${node.x}px;top:${node.y}px;width:600px;`;
        el.innerHTML=`<div class="node-head"><span class="node-title">任务结果 · 模拟占位</span></div><div class="bo-result-content"><span class="bo-small">固定顺序回填；下方缩略图仅定位原图，不是换装成片</span>${run?`<div class="bo-result-slots">${run.tasks.map((t,i)=>`<div class="bo-result-slot" data-result-id="${escape(t.id)}">${thumb(t.target)}<span>${i+1} · ${escape(t.target.name)}<small>${escape(statusText[t.status])} · 第${t.attempt}次</small>${t.error?`<small class="bo-error">${escape(t.error)}</small>`:''}</span></div>`).join('')}</div>`:'<div class="bo-empty">尚未执行<br>点击批量节点中的“模拟执行”查看占位与回填</div>'}<b>${owner?runSummary(owner):'源节点已移除'}</b></div><div class="port in" title="连接批量处理输出"></div>`;
        el.querySelector('.node-head').onmousedown=e=>{if(e.button===0)startNodeDrag(e,node);};
        el.querySelector('.port.in').onmousedown=e=>{if(e.button===0)startLink(e,node.id,'in');};
        return el;
    }
    // Install only in this lab origin. Unmarked batch nodes retain the original implementation.
    const baseRenderBody=renderGeneratorBody;
    renderGeneratorBody=function(node){return isNode(node)?renderBody(node):baseRenderBody(node);};
    const baseRenderNode=renderNode;
    renderNode=function(node){
        if(node.batchDemoOwner)return renderResult(node);
        const el=baseRenderNode(node);
        if(isNode(node)){
            node.w=660;el.style.width='660px';el.classList.add('bo-node');
            el.querySelectorAll('.port.in').forEach(p=>p.remove());
            for(const [role,label,top] of [['batch-targets','A 目标图片',155],['batch-shared','B 共享参考',310]]){
                const port=document.createElement('div');port.className='port in bo-role-port';port.dataset.inputRole=role;port.dataset.roleLabel=label;
                port.style.top=top+'px';port.setAttribute('aria-label','输入端口：'+label);port.title='连接'+label;
                const caption=document.createElement('span');caption.className='bo-port-label';caption.textContent=label;caption.setAttribute('aria-hidden','true');port.appendChild(caption);
                port.onmousedown=e=>{if(e.button===0)startLink(e,node.id,'in',role);};el.appendChild(port);
            }
            requestAnimationFrame(()=>{
                if(!el.isConnected)return;
                layoutTaskPreview(el,node);
                const bounds=el.getBoundingClientRect(),scale=bounds.width/el.offsetWidth;
                if(!scale)return;
                el.querySelectorAll('.bo-role-port').forEach(port=>{
                    const row=el.querySelector(`[data-bo-input="${port.dataset.inputRole}"] > .bo-row`);
                    if(!row)return;
                    const r=row.getBoundingClientRect();port.style.top=((r.top+r.height/2-bounds.top)/scale)+'px';
                });
                invalidateCanvasGeometry([node.id]);markClassicConnectionsDirtyForNodes([node.id]);scheduleLinksRender();
            });
        }
        return el;
    };
    const baseSources=generatorSources;
    generatorSources=function(node){if(!isNode(node))return baseSources(node);return collect(node,'batch-targets').map(ref=>({id:ref.id,type:'image',label:ref.name,preview:ref.url,refs:[ref],prompt:''}));};
    const baseCanConnect=canConnect;
    canConnect=function(fromId,toId,role=''){
        const to=nodes.find(n=>n.id===toId),from=nodes.find(n=>n.id===fromId);
        if(!isNode(to))return baseCanConnect(fromId,toId,role);
        return fromId!==toId&&['batch-targets','batch-shared',''].includes(role)&&!wouldCreateGeneratorCycle(fromId,toId)&&mediaRefsFromNode(from).some(r=>r.url&&mediaKindForRef(r)==='image');
    };
    const baseMultiple=classicFilmInputAllowsMultiple;
    classicFilmInputAllowsMultiple=function(id,role){return isNode(nodes.find(n=>n.id===id))&&['batch-targets','batch-shared'].includes(role)||baseMultiple(id,role);};
    const baseRun=runBatchGenerator;
    runBatchGenerator=function(id,opts={}){const node=nodes.find(n=>n.id===id);return isNode(node)?run(node):baseRun(id,opts);};
    const baseRefreshInputs=refreshGeneratorInputViews;
    refreshGeneratorInputViews=function(){baseRefreshInputs();for(const node of nodes.filter(isNode))notifyChanged(node);};
    const baseInputList=renderImageInputList;
    renderImageInputList=function(container,node,inputs){if(isNode(node))return;return baseInputList(container,node,inputs);};
    const signatures=new Map();let pendingRefresh=new Set(),refreshFrame=0;
    function notifyChanged(node){
        const signature=JSON.stringify([collect(node,'batch-targets'),collect(node,'batch-shared')]);
        if(signatures.get(node.id)===signature)return;signatures.set(node.id,signature);pendingRefresh.add(node.id);
        if(!refreshFrame)refreshFrame=requestAnimationFrame(()=>{refreshFrame=0;const ids=[...pendingRefresh];pendingRefresh.clear();refreshNodes(ids);});
    }
    const baseSync=syncGeneratorInputs;
    syncGeneratorInputs=function(...args){const result=baseSync(...args);nodes.filter(isNode).forEach(notifyChanged);return result;};
    window.BatchOutfitDemo={isNode,collect,plan,run,retry,openPreview};
    document.addEventListener('DOMContentLoaded',()=>{
        const badge=document.createElement('div');badge.className='bo-lab-banner';badge.textContent='批量节点开发演示 · 独立数据 · 仅模拟任务';document.body.appendChild(badge);
        // 已缓存的数据可能先于演示脚本完成首帧，安装适配后刷新已挂载的节点。
        refreshNodes(nodes.filter(n=>isNode(n)||n.batchDemoOwner).map(n=>n.id));
    });
})();
