/* 正式批量换装分类输入：布局模式共享素材与连线，全部颜色取软件主题。 */
window.installCanvasBatchOutfitCategories=function(host){
    'use strict';
    const planner=window.BatchOutfitPlanner,escape=escapeHtml,categories=planner.CATEGORIES;
    const pending=new Set();
    const isNode=node=>node?.batchOutfit?.schema==='categories-v2';
    const compact=node=>node.batchOutfitInputMode!=='ports';
    function settings(node,id){
        const config=((host.config(node).inputs||={})[id]||={enabled:true});
        if(!Array.isArray(config.manual))config.manual=[];
        if(!Array.isArray(config.disabled))config.disabled=[];
        return config;
    }
    const categoryFor=role=>categories.find(item=>item.role===role);
    function available(node,category){
        const manual=(settings(node,category.id).manual||[]).filter(ref=>ref?.url).map(ref=>({...ref,manual:true}));
        const wired=host.collectConnections(node,category.role).map(ref=>({...ref,manual:false}));
        // 动作/背景手动图与一键复刻一样优先，移除后恢复原连线。
        const refs=category.single&&manual.length?manual:[...manual,...wired];
        const seen=new Set();
        const letter=String.fromCharCode(65+categories.indexOf(category));
        return refs.filter(ref=>!seen.has(ref.url)&&seen.add(ref.url)).map((ref,index)=>({...ref,displayName:letter+(index+1)}));
    }
    function collect(node,role){
        const category=categoryFor(role);if(!category)return [];
        const config=settings(node,category.id);
        if(config.enabled===false)return [];
        return available(node,category).filter(ref=>!(config.disabled||[]).includes(ref.id));
    }
    function inputGroups(node){return Object.fromEntries(categories.map(c=>[c.id,collect(node,c.role)]));}
    function modeHtml(node){
        return `<div class="node-input-mode-switch bo-input-mode-switch" role="group" aria-label="批量换装输入模式"><button type="button" data-outfit-mode="compact" class="${compact(node)?'active':''}" aria-pressed="${compact(node)}">简洁模式</button><button type="button" data-outfit-mode="ports" class="${!compact(node)?'active':''}" aria-pressed="${!compact(node)}">端口模式</button></div>`;
    }
    function thumb(ref){return `<img src="${escape(canvasDisplayMediaUrl(ref.url))}" alt="${escape(ref.name||'图片')}" draggable="false">`;}
    function card(node,category,ref){
        const disabled=settings(node,category.id).disabled||[];
        const name=ref.displayName;
        return `<span class="bo-category-thumb"><label class="bo-category-pick"><input type="checkbox" data-outfit-pick="${category.id}" data-ref-id="${escape(ref.id)}" aria-label="选择${name}" ${!disabled.includes(ref.id)?'checked':''}></label><button type="button" class="bo-image-preview" data-outfit-image="${escape(ref.url)}" aria-label="放大${name}">${thumb({...ref,name})}</button><small>${name}</small><button type="button" class="bo-category-remove" data-outfit-remove="${category.id}" data-ref-id="${escape(ref.id)}" aria-label="移除${name}">×</button></span>`;
    }
    function renderInputs(node){
        const locked=host.busy(node),uploading=pending.has(node.id);
        return `<div class="bo-category-inputs" data-input-mode="${compact(node)?'compact':'ports'}">${categories.map((category,index)=>{
            const config=settings(node,category.id),refs=available(node,category),active=collect(node,category.role);
            const source=refs.some(ref=>ref.manual)?'手动':'已连接';
            const description=category.single?'可选单张 · 所有组合共用':category.id==='target'?'每张目标执行全部搭配':category.id==='shared'?'全部共用 · 不增加任务数':'每项取一件 · 跨类别全组合';
            return `<section class="bo-category" data-bo-input="${category.role}" data-outfit-drop="${category.id}">
                <div class="bo-row bo-category-header"><label><input class="bo-mini-switch" type="checkbox" role="switch" data-outfit-enabled="${category.id}" aria-label="启用${category.label}" ${config.enabled!==false?'checked':''} ${locked||uploading?'disabled':''}><b>${String.fromCharCode(65+index)} · ${category.label}</b></label><span>${active.length?`${active.length} 张${source}`:category.id==='target'?'等待输入':'可选输入'}</span></div>
                <div class="bo-category-description">${description}</div>
                <div class="bo-category-materials">${refs.map(ref=>card(node,category,ref)).join('')}<button type="button" class="bo-category-upload" data-outfit-upload="${category.id}" ${locked||uploading?'disabled':''}><i data-lucide="${category.icon}"></i><b>${refs.length?(category.single?'替换图片':'添加图片'):'上传'+category.label}</b><small>点击 / 拖入图片</small></button></div>
                <div class="bo-category-caption"><span>${active.length?'已选 '+active.length+' 张':'未添加'}</span><button type="button" data-outfit-clear="${category.id}">${refs.some(ref=>ref.manual)?'移除手动图':config.enabled===false?'启用':'停用'}</button></div>
                <input type="file" accept="image/*" data-outfit-file="${category.id}" ${category.single?'':'multiple'} hidden>
            </section>`;
        }).join('')}</div>${uploading?'<div class="bo-muted" role="status">图片上传中，请等待完成后执行。</div>':''}`;
    }
    async function applyUploads(node,category,load){
        if(host.busy(node)||pending.has(node.id))return;
        pending.add(node.id);host.notify(node);
        try{
            const refs=(await load()).filter(ref=>ref?.url&&(!ref.kind||ref.kind==='image'));
            if(!refs.length)throw new Error('请添加图片文件');
            if(!nodes.includes(node)||host.busy(node))return;
            const config=settings(node,category.id);
            const incoming=refs.map(ref=>({id:'manual-'+uid('outfit-ref'),url:ref.url,name:ref.name||category.label,kind:'image',natural_w:ref.natural_w||ref.width,natural_h:ref.natural_h||ref.height}));
            const unique=new Map();
            for(const ref of category.single?incoming.slice(0,1):[...(config.manual||[]),...incoming])unique.set(ref.url,ref);
            if(unique.size>20)throw new Error('每类最多20张手动图片，请先移除部分素材');
            host.commit(node,()=>{config.manual=[...unique.values()];config.enabled=true;config.disabled=[];});
        }catch(error){showErrorModal(error.message||'图片上传失败','批量换装');}
        finally{pending.delete(node.id);if(nodes.includes(node))host.notify(node);}
    }
    function bind(wrap,node){
        wrap.querySelectorAll('[data-outfit-file]').forEach(input=>input.addEventListener('change',event=>{
            const category=categories.find(c=>c.id===input.dataset.outfitFile),files=[...(input.files||[])];
            event.stopPropagation();if(!files.length)return;
            if(!category.single&&files.length+(settings(node,category.id).manual||[]).length>20)return showErrorModal('每类最多20张手动图片','批量换装');
            void applyUploads(node,category,()=>uploadClassicMultiViewFiles(category.single?files.slice(0,1):files));
        }));
        wrap.querySelectorAll('[data-outfit-drop]').forEach(section=>{
            const category=categories.find(c=>c.id===section.dataset.outfitDrop);
            section.addEventListener('dragover',event=>{event.preventDefault();event.stopPropagation();if(!host.busy(node))section.classList.add('drag-over');});
            section.addEventListener('dragleave',event=>{event.stopPropagation();if(!section.contains(event.relatedTarget))section.classList.remove('drag-over');});
            section.addEventListener('drop',event=>{
                event.preventDefault();event.stopPropagation();section.classList.remove('drag-over');
                if(host.busy(node)||pending.has(node.id))return;
                const refs=resolveClassicMultiViewDrop(event.dataTransfer);
                void applyUploads(node,category,()=>refs);
            });
        });
        wrap.addEventListener('change',event=>{
            const input=event.target;
            if(input.dataset.outfitEnabled)host.commit(node,()=>{settings(node,input.dataset.outfitEnabled).enabled=input.checked;});
            if(input.dataset.outfitPick)host.commit(node,()=>{
                const config=settings(node,input.dataset.outfitPick),disabled=new Set(config.disabled||[]);
                input.checked?disabled.delete(input.dataset.refId):disabled.add(input.dataset.refId);config.disabled=[...disabled];
            });
        });
        // 画布在各按钮上阻止click冒泡，因此此处与旧换装操作区一样在捕获阶段分发。
        wrap.addEventListener('click',event=>{
            const button=event.target.closest('button');if(!button)return;
            if(button.dataset.outfitUpload)wrap.querySelector(`[data-outfit-file="${button.dataset.outfitUpload}"]`)?.click();
            if(button.dataset.outfitRemove)host.commit(node,()=>{
                const config=settings(node,button.dataset.outfitRemove);
                if(config.manual.some(ref=>ref.id===button.dataset.refId))config.manual=config.manual.filter(ref=>ref.id!==button.dataset.refId);
                else config.disabled=[...new Set([...(config.disabled||[]),button.dataset.refId])];
            });
            if(button.dataset.outfitClear)host.commit(node,()=>{
                const config=settings(node,button.dataset.outfitClear);
                if(config.manual.length){config.manual=[];config.disabled=[];}else config.enabled=config.enabled===false;
            });
            if(button.dataset.outfitImage){
                const preview=document.createElement('dialog');preview.className='bo-dialog bo-image-dialog';
                preview.innerHTML=`<button type="button" aria-label="关闭图片预览">关闭</button><img src="${escape(canvasDisplayMediaUrl(button.dataset.outfitImage))}" alt="素材预览">`;
                preview.querySelector('button').onclick=()=>preview.close();preview.onclose=()=>preview.remove();document.body.append(preview);preview.showModal();
            }
        },true);
    }
    function mount(el,node){
        const width=Math.max(820,Number(node.w)||900);node.w=width;el.style.width=width+'px';el.classList.add('bo-categories-node');
        el.dataset.outfitInputMode=compact(node)?'compact':'ports';
        const actions=el.querySelector('.node-head-actions');
        actions?.querySelector('.bo-input-mode-switch')?.remove();
        actions?.insertAdjacentHTML('afterbegin',modeHtml(node));
        actions?.querySelectorAll('[data-outfit-mode]').forEach(button=>{
            ['pointerdown','mousedown'].forEach(type=>button.addEventListener(type,event=>event.stopPropagation()));
            button.onclick=event=>{event.preventDefault();event.stopPropagation();pushUndo();node.batchOutfitInputMode=button.dataset.outfitMode;host.notify(node);};
        });
    }
    function ports(node){return isNode(node)?categories.map((c,index)=>[c.role,String.fromCharCode(65+index)+' · '+c.label,0]):null;}
    return {isNode,collect,inputGroups,renderInputs,bind,mount,ports,uploading:node=>pending.has(node.id)};
};
