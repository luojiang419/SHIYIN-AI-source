/* 批量换装原生节点：双输入、角色绑定、单项例外和三行任务预览。 */
window.installCanvasBatchOutfit = function(){
    'use strict';
    const planner=window.BatchOutfitPlanner;
    const isNode=node=>node?.type==='batchGenerator'&&node.batchMode==='shared-outfit';
    const escape=escapeHtml;

    const previewScrolls=new Map();
    let dialog=null,activeDialogNode='',selectedTask=0,dialogRevision=0;
    const labels=planner.ROLE_NAMES;
    function collectConnections(node,role){
        const result=[],seen=new Set();
        for(const connection of connections.filter(c=>c.to===node.id&&(c.inputRole||'batch-targets')===role)){
            const source=nodes.find(n=>n.id===connection.from);
            for(const [i,ref] of mediaRefsFromNode(source).entries()){
                if(!ref.url||mediaKindForRef(ref)!=='image'||seen.has(ref.url))continue;
                seen.add(ref.url);result.push({id:ref.nodeId||(source?.type==='image'?source.id:source.id+':'+encodeURIComponent(ref.url)),url:ref.url,name:ref.name||source.title||'图片',kind:'image'});
            }
        }
        return result;
    }
    function collect(node,role){return categoryApi.isNode(node)?categoryApi.collect(node,role):collectConnections(node,role).map((ref,index)=>({...ref,displayName:(role==='batch-targets'?'A':'B')+(index+1)}));}
    function config(node){return node.batchOutfit||=( {roles:{},overrides:{},preserve:{identity:true,pose:true,scene:true,frame:true}});}
    function plan(node){
        const result=planner.build({targets:collect(node,'batch-targets'),shared:collect(node,'batch-shared'),groups:categoryApi.isNode(node)?categoryApi.inputGroups(node):undefined,config:config(node),settings:{provider:node.apiProvider,model:node.model,ratio:node.ratio,resolution:node.resolution,quality:node.quality}});
        if(categoryApi.uploading(node)){result.errors.push('图片上传中，请等待完成后执行。');result.valid=false;}
        if(!imageApiProviders().some(provider=>provider.id===node.apiProvider)||!node.model){result.errors.push('请先配置图片平台与模型。');result.valid=false;}
        return result;
    }
    function busy(node){return Boolean(node.running||node.batchOutfitRun?.status==='running');}
    function displayedPlan(node){return busy(node)&&node.batchOutfitRun?.plan?node.batchOutfitRun.plan:plan(node);}
    async function payloadFor(node,task){
        const frozen=busy(node)&&node.batchOutfitRun?.tasks.find(t=>t.id===task.id);
        if(frozen?.payload)return JSON.parse(JSON.stringify(frozen.payload));
        return {prompt:task.prompt,provider_id:resolveImageProviderId(node.apiProvider||defaultImageGenerationSelection().providerId),model:resolveImageModel(node.model),
            size:await batchGeneratorSizeForRef(node,task.target),quality:normalizedImageQuality(node.quality||'auto')||'auto',
            reference_images:task.reference_images,auto_optimize_prompt:false,n:1,
            prompt_context:{node_type:'batchGenerator',batch_mode:'shared-outfit',batch_index:task.index}};
    }
    function notify(node){refreshNodes([node.id]);scheduleSave();}
    function commit(node,fn){if(busy(node))return;pushUndo();fn(config(node));notify(node);}
    function previewNames(p){
        const groups=p.groups?planner.CATEGORIES.map(category=>p.groups[category.id]||[]):[p.targets,p.shared];
        const names=new Map();
        groups.forEach((refs,port)=>refs.forEach((ref,index)=>names.set(ref.url,ref.displayName||String.fromCharCode(65+port)+(index+1))));
        return names;
    }
    const refName=(ref,names)=>ref.displayName||names.get(ref.url)||'图片';
    const taskName=(task,names)=>task.reference_images.map(ref=>refName(ref,names)).join(' + ');
    function thumb(ref){return `<img src="${escape(canvasDisplayMediaUrl(ref.url))}" alt="${escape(ref.displayName||ref.name)}">`;}
    function roleOptions(role){return `<option value="" disabled ${!role?'selected':''}>选择类别</option>`+Object.entries(labels).map(([key,value])=>`<option value="${key}" ${key===role?'selected':''}>${value}</option>`).join('');}
    function taskCard(task,index,c,node,names){
        const previous=node.batchOutfitRun?.tasks.find(item=>item.id===task.id);
        const stateNames={queued:'排队中',running:'换装中',succeeded:'已完成',failed:'失败',unknown:'待确认'};
        const status=previous?`<small class="bo-task-status" data-status="${escape(previous.status)}">${busy(node)?'':'上一轮 · '}${stateNames[previous.status]||'待执行'}</small>`:'';
        const inputs=task.reference_images.map((ref,i)=>{
            const role=task.reference_roles?.[i]||(i===0?'人物':labels[c.roles?.[task.shared[i-1]?.id]||'reference']);
            return `<span class="bo-task-input" title="图${i+1} · ${escape(role)} · ${escape(refName(ref,names))}">${thumb({...ref,name:refName(ref,names)})}<small>${escape(refName(ref,names))} · ${escape(role)}</small></span>`;
        }).join('<span class="bo-task-plus" aria-hidden="true">+</span>');
        return `<button type="button" data-detail="${index}" aria-label="查看任务${index+1}：${escape(taskName(task,names))}，${task.reference_images.length}张输入"><span class="bo-task-head"><span>${escape(taskName(task,names))}<small>${task.reference_images.length} 张输入${task.framing==='close'?' · 局部近景':''}${task.excluded.length?' · 已排除单品':''}</small>${status}</span><span class="bo-task-action">查看 / 例外 →</span></span><span class="bo-task-inputs">${inputs}</span></button>`;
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
        sanitizeImageNodeProviderModel(node);normalizeApiNodeSizeChoice(node);
        const p=displayedPlan(node),c=busy(node)&&node.batchOutfitRun?.node.batchOutfit||config(node),locked=busy(node),wrap=document.createElement('div');
        const names=previewNames(p);
        const taskView=node.batchTaskView==='thumbnails'?'thumbnails':'list';
        wrap.className='bo-body';
        const selected=p.tasks.filter(t=>t.excluded.length||t.framing==='close').length;
        const categorized=categoryApi.isNode(node);
        wrap.innerHTML=`
            <fieldset ${locked?'disabled':''}>
            ${categorized?categoryApi.renderInputs(node):`<div class="bo-section" data-bo-input="batch-targets"><div class="bo-row"><b>A · 目标图片</b><span>${p.targets.length} 张</span></div>
            <div class="bo-thumbs">${p.targets.map(ref=>`<span>${thumb(ref)}<small>${escape(ref.displayName||ref.name)}</small></span>`).join('')||'<span class="bo-muted">从图片组右侧端口拖线到 A</span>'}</div></div>
            <div class="bo-section" data-bo-input="batch-shared"><div class="bo-row"><b>B · 共享参考</b><span>${p.shared.length} 件 · 不增加任务数</span></div>
            <div class="bo-shared">${p.shared.map(ref=>`<label class="bo-garment">${thumb(ref)}<span>${escape(ref.displayName||ref.name)}<select data-role="${escape(ref.id)}" aria-label="${escape(ref.displayName||ref.name)}角色">${roleOptions(c.roles?.[ref.id]||'')}</select></span><input type="checkbox" data-shared="${escape(ref.id)}" aria-label="启用${escape(ref.displayName||ref.name)}" ${!(c.disabled||[]).includes(ref.id)?'checked':''}></label>`).join('')||'<span class="bo-muted">把衣物组或多个单图连接到 B</span>'}</div></div>`}
            <div class="bo-options">${Object.entries({identity:'人物身份',pose:'姿态',scene:'原背景',frame:'原构图'}).map(([key,label])=>{
                const replaced=categorized&&((key==='pose'&&p.groups?.pose?.length)||(['scene','frame'].includes(key)&&p.groups?.background?.length));
                return `<label><input type="checkbox" role="switch" class="bo-mini-switch" data-preserve="${key}" ${!replaced&&c.preserve?.[key]!==false?'checked':''} ${replaced?'disabled':''}><span>${replaced?({pose:'使用参考动作',scene:'使用参考背景',frame:'自动景别'}[key]):label}</span></label>`;
            }).join('')}</div>
            <label class="bo-field">共同补充要求<textarea data-instruction placeholder="补充所有任务共同遵守的要求" rows="2">${escape(c.instruction||'')}</textarea></label>
            <div class="bo-settings bo-settings-production"><label>平台<select data-setting="apiProvider" aria-label="平台">${providerOptions(node.apiProvider)}</select></label><label>模型<select data-setting="model" aria-label="模型">${imageModelOptions(node.model,node.apiProvider)}</select></label><label>画幅<select data-setting="ratio" aria-label="画幅">${[['source','原图比例'],['square','1:1'],['portrait','2:3'],['landscape','3:2'],['portrait43','3:4'],['portrait45','4:5'],['landscape43','4:3'],['story','9:16'],['wide','16:9'],['ultrawide','21:9'],['ultratall','9:21']].map(([value,label])=>`<option value="${value}">${label}</option>`).join('')}${node.ratio==='custom'?`<option value="custom">自定义 · ${escape(node.customRatio||'原设置')}</option>`:''}</select></label><label>分辨率<select data-setting="resolution" aria-label="分辨率"><option value="auto" ${isGptImageAutoSizeModel(node.model)?'':'disabled'}>自动</option><option value="1k">1K</option><option value="2k">2K</option><option value="4k">4K</option>${node.resolution==='custom'?`<option value="custom">自定义 · ${escape(node.customSize||'原设置')}</option>`:''}</select></label><label>质量<select data-setting="quality" aria-label="质量"><option value="auto">自动</option><option value="low">低</option><option value="medium">中</option><option value="high">高</option></select></label></div>
            </fieldset>
            <div class="bo-section bo-task-preview" data-task-view="${taskView}"><div class="bo-row"><b>任务预览 · ${p.taskCount} 项</b><div class="bo-view-switch" role="group" aria-label="任务预览视图">${[['list','列表'],['thumbnails','缩略图']].map(([view,label])=>`<button type="button" data-task-view="${view}" aria-pressed="${taskView===view}">${label}</button>`).join('')}</div></div><div class="bo-row"><span>${selected} 项有例外</span><span class="bo-preview-hint">最多显示 3 行</span></div><div class="bo-task-list" role="region" aria-label="任务预览列表" tabindex="0">${p.tasks.map((t,i)=>taskCard(t,i,c,node,names)).join('')}</div></div>
            ${p.errors.length?`<div class="bo-error" role="alert">${p.errors.map(escape).join('<br>')}</div>`:''}
            <div class="bo-row bo-total"><b>${p.selectedOnly?`本次仅执行 ${p.taskCount} 项搭配`:categorized?(p.dimensions||[]).map(d=>`${d.count} ${escape(d.label)}`).join(' × ')+` = ${p.taskCount} 项`:`${p.taskCount} 张目标 × 1 套 = ${p.taskCount} 项`}</b><button type="button" data-preview>查看最终请求</button></div>
            <button type="button" class="bo-primary" data-run ${!p.valid||locked||node.batchOutfitRun?.tasks?.some(t=>t.status==='unknown')?'disabled':''}>${locked?'换装中 · 本轮参数已冻结':'开始换装 · '+p.taskCount+' 项'}</button>
            <div class="bo-small" aria-live="polite">${runSummary(node)}</div>
            ${node.batchOutfitRun?.tasks?.some(t=>t.status==='unknown')?'<button type="button" data-recheck>查询原任务 · 不重新提交</button>':''}
            ${node.batchOutfitRun?.tasks?.some(t=>t.status==='failed')?`<button type="button" data-retry ${locked?'disabled':''}>仅重试失败项 · 成功项不重复执行</button>`:''}`;
        for(const key of ['apiProvider','model','ratio','resolution','quality'])wrap.querySelector(`[data-setting="${key}"]`).value=node[key]||({ratio:'source',resolution:'2k',quality:'auto'})[key];
        const taskList=wrap.querySelector('.bo-task-list');
        taskList.addEventListener('wheel',e=>e.stopPropagation(),{passive:true});
        taskList.addEventListener('scroll',()=>previewScrolls.set(node.id+':'+taskView,taskList.scrollTop),{passive:true});
        wrap.addEventListener('mousedown',e=>e.stopPropagation());wrap.addEventListener('click',e=>e.stopPropagation());
        if(categorized)categoryApi.bind(wrap,node);
        wrap.addEventListener('change',e=>{
            const el=e.target;
            if(el.dataset.role)commit(node,c=>{c.roles||={};c.roles[el.dataset.role]=el.value;});
            else if(el.dataset.shared)commit(node,c=>{const set=new Set(c.disabled||[]);el.checked?set.delete(el.dataset.shared):set.add(el.dataset.shared);c.disabled=[...set];});
            else if(el.dataset.preserve)commit(node,c=>{c.preserve||={};c.preserve[el.dataset.preserve]=el.checked;});
            else if(el.hasAttribute('data-instruction'))commit(node,c=>c.instruction=el.value);
            else if(el.dataset.setting)commit(node,()=>{node[el.dataset.setting]=el.value;if(el.dataset.setting==='resolution')node._apiResolutionUserSet=true;if(el.dataset.setting==='apiProvider'){node.model=providerImageModels(node.apiProvider)[0]||'';}sanitizeImageNodeProviderModel(node);});
            else if(el.hasAttribute('data-failure'))commit(node,c=>c.simulateFailure=el.checked);
        });
        wrap.addEventListener('click',e=>{
            const b=e.target.closest('button');if(!b)return;
            if(b.hasAttribute('data-task-view')){node.batchTaskView=b.dataset.taskView;refreshNodes([node.id]);scheduleSave();}
            if(b.hasAttribute('data-detail'))openPreview(node,Number(b.dataset.detail));
            if(b.hasAttribute('data-preview'))openPreview(node,0);
            if(b.hasAttribute('data-run'))void run(node);
            if(b.hasAttribute('data-retry'))void retry(node);
            if(b.hasAttribute('data-recheck'))void CanvasBatchOutfitTasks.recheck(node);
        },true);
        return wrap;
    }
    function runSummary(node){return CanvasBatchOutfitTasks.summary(node);}
    function run(node){return CanvasBatchOutfitTasks.run(node);}
    function retry(node){return CanvasBatchOutfitTasks.retry(node);}
    function openPreview(node,index){
        if(!dialog){dialog=document.createElement('dialog');dialog.className='bo-dialog';dialog.setAttribute('aria-label','批量任务预览与逐项例外');document.body.appendChild(dialog);dialog.addEventListener('click',e=>{if(e.target===dialog)dialog.close();});}
        activeDialogNode=node.id;selectedTask=index;paintDialog();if(!dialog.open)dialog.showModal();
    }
    function paintDialog(){
        const revision=++dialogRevision;
        const node=nodes.find(n=>n.id===activeDialogNode);if(!node)return dialog.close();
        const p=displayedPlan(node),c=busy(node)&&node.batchOutfitRun?.node.batchOutfit||config(node),task=p.tasks[Math.min(selectedTask,p.tasks.length-1)],categorized=categoryApi.isNode(node);
        const names=previewNames(p);
        dialog.innerHTML=`<header><div><b>执行前核对</b><small>${p.taskCount} 项 · 每项输出 1 张 · 核对本项的衣物与景别</small></div><button type="button" data-close aria-label="关闭任务预览">关闭</button></header>
            ${p.errors.length?`<div class="bo-error" role="alert">${p.errors.map(escape).join('<br>')}</div>`:''}
            <nav>${p.tasks.map((t,i)=>`<button type="button" data-task="${i}" aria-pressed="${task?.id===t.id}">${i+1} · ${escape(taskName(t,names))}</button>`).join('')}</nav>
            ${task?`<div class="bo-detail-grid"><section><h3>本项参考范围</h3><div class="bo-detail-target">${thumb(task.target)}<span>${escape(refName(task.target,names))} · 图1</span></div>
            <fieldset ${busy(node)?'disabled':''}><div class="bo-detail-garments">${(categorized?task.candidates:p.shared.filter(r=>!(c.disabled||[]).includes(r.id))).map(ref=>{
                const label=categorized?planner.CATEGORY_LABELS[ref.role]:labels[c.roles?.[ref.id]||'reference'];
                return `<label>${thumb(ref)}<span>${escape(refName(ref,names))} · ${escape(label)}</span><input type="checkbox" data-task-ref="${escape(ref.id)}" aria-label="本项使用${escape(label)}" ${!task.excluded.includes(ref.id)?'checked':''}></label>`;
            }).join('')}</div>
            <label class="bo-field">本项构图<select data-framing aria-label="本项构图"><option value="original" ${task.framing!=='close'?'selected':''}>${categorized&&task.shared.some(ref=>ref.role==='background')?'自动景别 · 匹配参考背景':'保留原构图'}</option><option value="close" ${task.framing==='close'?'selected':''}>局部近景 · 不补画外身体</option></select></label>
            <label class="bo-field">仅本项补充<textarea data-task-note rows="2" placeholder="只应用到本项搭配">${escape((categorized?c.taskOverrides?.[task.id]:c.overrides?.[task.target.id])?.note||'')}</textarea></label></fieldset></section>
            <section><h3>最终发送 ${task.reference_images.length} 张图片</h3><div class="bo-attachments">${task.reference_images.map((ref,i)=>`<span>${thumb(ref)}<small>图${i+1} · ${escape(refName(ref,names))}</small></span>`).join('')}</div><h3>本项最终提示词</h3><pre data-final-prompt>${escape(task.prompt)}</pre><details><summary>查看接口请求结构</summary><pre data-payload>${escape(JSON.stringify({provider_id:node.apiProvider,model:node.model,aspect_ratio:node.ratio==='source'?'source':'3:4',resolution:node.resolution,reference_images:task.reference_images,prompt:task.prompt},null,2))}</pre></details></section></div>`:''}
            <footer><span>修改仅影响下次执行；运行中的任务使用提交时快照。</span>${categorized&&task?`<button type="button" data-confirm-task ${!p.valid||busy(node)?'disabled':''}>仅生成本项</button>`:''}<button type="button" class="bo-primary" data-confirm ${!p.valid||busy(node)?'disabled':''}>${busy(node)?'本轮执行中':'开始换装 · '+p.taskCount+' 项'}</button></footer>`;
        dialog.onclick=e=>{const b=e.target.closest('button');if(!b)return;if(b.hasAttribute('data-close'))dialog.close();if(b.hasAttribute('data-task')){selectedTask=Number(b.dataset.task);paintDialog();}if(b.hasAttribute('data-confirm')){dialog.close();void run(node);}if(b.hasAttribute('data-confirm-task')){dialog.close();void CanvasBatchOutfitTasks.run(node,{taskIds:[task.id]});}};
        dialog.onchange=e=>{
            if(!task||busy(node))return;
            const el=e.target;
            commit(node,c=>{
                const container=categorized?(c.taskOverrides||={}):(c.overrides||={}),o=container[categorized?task.id:task.target.id]||=( {});
                if(el.dataset.taskRef){const ids=new Set(o.excluded||[]);el.checked?ids.delete(el.dataset.taskRef):ids.add(el.dataset.taskRef);o.excluded=[...ids];}
                if(el.hasAttribute('data-framing'))o.framing=el.value;
                if(el.hasAttribute('data-task-note'))o.note=el.value;
            });paintDialog();
        };
        if(task){
            dialog.dataset.previewTask=task.id;
            void payloadFor(node,task).then(payload=>{
                if(dialog.open&&dialogRevision===revision&&dialog.dataset.previewTask===task.id&&activeDialogNode===node.id){const output=dialog.querySelector('[data-payload]');if(output)output.textContent=JSON.stringify(payload,null,2);}
            }).catch(error=>{const output=dialog.querySelector('[data-payload]');if(output)output.textContent='请求尺寸尚未就绪：'+error.message;});
        }
    }
    function mount(el,node){
        if(!isNode(node))return;
        el.classList.add('bo-node');
        if(categoryApi.isNode(node))categoryApi.mount(el,node);else{node.w=660;el.style.width='660px';}
        el.querySelectorAll('.port.in').forEach(port=>port.remove());
        for(const [role,label,top] of categoryApi.ports(node)||[['batch-targets','A 目标图片',155],['batch-shared','B 共享参考',310]]){
            const port=document.createElement('div');port.className='port in bo-role-port';port.dataset.inputRole=role;
            port.style.top=top+'px';port.setAttribute('aria-label','输入端口：'+label);port.title='连接'+label;
            const caption=document.createElement('span');caption.className='bo-port-label';caption.textContent=label;port.appendChild(caption);
            port.onmousedown=e=>{if(e.button===0&&!e.shiftKey)startLink(e,node.id,'in',role);};el.appendChild(port);
        }
        requestAnimationFrame(()=>{
            if(!el.isConnected)return;
            layoutTaskPreview(el,node);
            const bounds=el.getBoundingClientRect(),scale=bounds.width/el.offsetWidth;
            if(!scale)return;
            el.querySelectorAll('.bo-role-port').forEach(port=>{
                const row=el.querySelector(`[data-bo-input="${port.dataset.inputRole}"] > .bo-row`);
                if(row){const r=row.getBoundingClientRect();port.style.top=((r.top+r.height/2-bounds.top)/scale-(el.clientTop||0))+'px';}
            });
            invalidateCanvasGeometry([node.id]);markClassicConnectionsDirtyForNodes([node.id]);scheduleLinksRender();
        });
    }
    const signatures=new Map();
    function inputsChanged(node){
        let normalized=false;
        connections.filter(c=>c.to===node.id&&!c.inputRole).forEach(c=>{c.inputRole='batch-targets';normalized=true;});
        if(normalized){markClassicConnectionStructureDirty();scheduleSave();}
        const signature=JSON.stringify(categoryApi.isNode(node)?categoryApi.inputGroups(node):[collect(node,'batch-targets'),collect(node,'batch-shared')]);
        if(signatures.get(node.id)===signature)return;
        signatures.set(node.id,signature);
        queueMicrotask(()=>{if(nodes.includes(node))refreshNodes([node.id]);});
    }
    const categoryApi=window.installCanvasBatchOutfitCategories({collectConnections,config,commit,busy,notify});
    const inputRoles=node=>categoryApi.isNode(node)?planner.CATEGORIES.map(c=>c.role):['batch-targets','batch-shared'];
    return {isNode,config,collect,plan,payloadFor,renderBody,mount,inputsChanged,openPreview,inputRoles};
};
