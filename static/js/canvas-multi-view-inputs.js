(function(){
    'use strict';
    const MULTI_ROLES = new Set(['front-detail','side-detail','back-detail','accessory']);
    const GROUPS = [
        {id:'model',label:'模特主体',icon:'user-round',roles:['model-front','model-side','model-back']},
        {id:'upper',label:'上装',icon:'shirt',roles:['product-upper-front','product-upper-side','product-upper-back']},
        {id:'lower',label:'下装',icon:'panels-top-left',roles:['product-lower-front','product-lower-side','product-lower-back']},
        {id:'detail',label:'细节',icon:'scan-search',roles:['front-detail','side-detail','back-detail']},
        {id:'accessory',label:'配饰',icon:'shopping-bag',roles:['accessory']}
    ];
    const building = node => node?.multiViewMode === 'building';
    const compact = node => node?.multiViewInputMode !== 'ports';
    const sizeKey = node => `${compact(node) ? 'compact' : 'ports'}-${building(node) ? 'building' : 'person'}`;
    const minHeight = node => compact(node) ? (building(node) ? 620 : 720) : (building(node) ? 780 : 1144);
    function normalize(node){
        if(!['compact','ports'].includes(node.multiViewInputMode)){
            node.multiViewInputSizes = {...node.multiViewInputSizes, ['ports-'+(building(node) ? 'building' : 'person')]:Number(node.h) || minHeight({...node,multiViewInputMode:'ports'})};
            node.multiViewInputMode = 'compact';
            node.h = minHeight(node);
        }
        if(!node.multiViewManualInputs || typeof node.multiViewManualInputs !== 'object' || Array.isArray(node.multiViewManualInputs)) node.multiViewManualInputs = {};
        if(!node.multiViewInputTabs || typeof node.multiViewInputTabs !== 'object' || Array.isArray(node.multiViewInputTabs)) node.multiViewInputTabs = {};
        return node;
    }
    function setMode(node, mode){
        if(!['compact','ports'].includes(mode) || node.multiViewInputMode === mode) return false;
        node.multiViewInputSizes = {...node.multiViewInputSizes, [sizeKey(node)]:Number(node.h) || minHeight(node)};
        node.multiViewInputMode = mode;
        node.h = Math.max(minHeight(node), Number(node.multiViewInputSizes[sizeKey(node)]) || 0);
        return true;
    }
    function manualRefs(node, role){
        const value = node.multiViewManualInputs?.[role];
        return (Array.isArray(value) ? value : []).filter(ref => ref?.url).map(ref => ({...ref,kind:'image'}));
    }
    function mergeInputs(node, grouped){
        grouped.forEach((linked, role) => {
            const manual = manualRefs(node, role);
            if(!manual.length) return;
            const refs = MULTI_ROLES.has(role) ? [...manual,...linked] : manual.slice(0,1);
            grouped.set(role, refs.filter((ref,index,list) => list.findIndex(item => item.url === ref.url) === index));
        });
        return grouped;
    }
    function cardsHtml(node, slots, inputs, {escape:esc,preview,disabled=false}){
        const imageSlots = slots.filter(([, ,kind]) => kind !== 'prompt');
        const groups = building(node) ? imageSlots.map(([role,label]) => ({id:role,label,icon:'building-2',roles:[role]})) : GROUPS;
        const cards = groups.map(group => {
            const roles = group.roles.filter(role => imageSlots.some(slot => slot[0] === role));
            const active = roles.includes(node.multiViewInputTabs[group.id]) ? node.multiViewInputTabs[group.id] : roles[0];
            const refs = inputs.get(active) || [],manual = manualRefs(node,active);
            const label = slots.find(([role]) => role === active)?.[1] || group.label;
            const thumb = refs[0];
            const tabs = roles.map((role,index) => {
                const count = inputs.get(role)?.length || 0;
                return `<button type="button" data-multi-view-tab="${esc(role)}" data-multi-view-tab-group="${esc(group.id)}" data-multi-view-role-anchor="${esc(role)}" class="${active === role ? 'active' : ''}" aria-pressed="${active === role}" ${disabled ? 'disabled' : ''}>${roles.length === 1 ? '参考图' : ['正面','侧面','背面'][index]}${count ? '<i class="multi-view-input-dot"></i>' : ''}</button>`;
            }).join('');
            return `<section class="multi-view-compact-card" data-multi-view-card="${esc(group.id)}">
                <h4>${esc(group.label)}<small>${refs.length ? `${refs.length} 张` : '可选'}</small></h4>
                <div class="multi-view-angle-tabs" role="group" aria-label="${esc(group.label)}参考角度">${tabs}</div>
                <div class="multi-view-upload-slot ${refs.length ? 'has-image' : ''}" data-multi-view-upload-role="${esc(active)}" role="button" tabindex="${disabled ? '-1' : '0'}" aria-disabled="${disabled}" title="${esc(`点击或拖入${label}${MULTI_ROLES.has(active) ? '，支持多张图片' : ''}`)}" aria-label="${esc(`上传${label}`)}">
                    ${thumb ? preview(thumb, `alt="${esc(label)}" draggable="false"`) : `<i data-lucide="${group.icon}"></i><strong>上传${esc(label)}</strong><span>点击 / 拖入图片</span>`}
                    ${refs.length > 1 ? `<span class="multi-view-ref-count">${refs.length} 张</span>` : ''}
                ${manual.length ? `<div class="multi-view-manual-list">${manual.map((ref,index) => `<button type="button" data-multi-view-remove="${esc(active)}" data-multi-view-remove-index="${index}" title="${esc(`移除${ref.name || label}`)}" aria-label="${esc(`移除${label}第 ${index+1} 张手动参考`)}" ${disabled ? 'disabled' : ''}>${preview(ref,'alt="" draggable="false"')}<span>×</span></button>`).join('')}</div>` : ''}
                    <input type="file" accept="image/*" data-multi-view-file="${esc(active)}" ${MULTI_ROLES.has(active) ? 'multiple' : ''} ${disabled ? 'disabled' : ''} hidden>
                </div>
                <div class="multi-view-input-caption"><span>${esc(label)}</span><small>${manual.length ? '手动' : refs.length ? '已连接' : '未添加'}</small></div>

            </section>`;
        }).join('');
        const promptSlot = slots.find(([, ,kind]) => kind === 'prompt');
        return `<div class="multi-view-compact-grid">${cards}</div>${promptSlot ? '<div class="multi-view-compact-hint">建筑文字需求可在下方填写；已有提示词连线继续生效。</div>' : '<div class="multi-view-compact-hint">在格子内切换正 / 侧 / 背后添加对应图片；细节与配饰支持多张。需要连线时切换端口模式。</div>'}`;
    }
    function bind(root,node,context){
        const {beforeChange,onChange,uploadFiles,resolveDrop,notify,isAlive,isBusy} = context;
        root.querySelectorAll('[data-multi-view-tab]').forEach(button => {
            button.addEventListener('mousedown',event => event.stopPropagation());
            button.addEventListener('click',event => {
                event.preventDefault();event.stopPropagation();
                node.multiViewInputTabs[button.dataset.multiViewTabGroup] = button.dataset.multiViewTab;
                onChange(false);
            });
        });
        const changeManual = (role,refs) => {
            beforeChange();
            node.multiViewManualInputs = {...node.multiViewManualInputs,[role]:refs};
            onChange(true);
        };
        root.querySelectorAll('[data-multi-view-upload-role]').forEach(card => {
            const role = card.dataset.multiViewUploadRole;
            const input = card.querySelector('input[type="file"]');
            let uploading = false;
            const assign = async load => {
                if(uploading || input.disabled || isBusy()) return;
                uploading = true;card.classList.add('is-uploading');card.setAttribute('aria-busy','true');
                try {
                    const refs = (await load()).filter(ref => ref?.url && (!ref.kind || ref.kind === 'image'));
                    if(!refs.length) throw new Error('请选择或拖入图片');
                    if(!isAlive() || isBusy()) return;
                    const manual = manualRefs(node,role);
                    const combined = MULTI_ROLES.has(role) ? [...manual,...refs] : refs.slice(0,1);
                    const unique = combined.filter((ref,index,list) => list.findIndex(item => item.url === ref.url) === index);
                    if(unique.length > 20) throw new Error('每类参考最多添加 20 张，请先移除部分图片');
                    changeManual(role,unique);
                } catch(error){notify(error.message || '图片上传失败');}
                finally {uploading = false;input.value='';card.classList.remove('is-uploading');card.removeAttribute('aria-busy');}
            };
            ['pointerdown','mousedown','dblclick'].forEach(type => card.addEventListener(type,event => event.stopPropagation()));
            card.addEventListener('click',event => {event.preventDefault();event.stopPropagation();if(!uploading && !input.disabled && event.target !== input) input.click();});
            card.addEventListener('keydown',event => {
                if(event.target.closest('[data-multi-view-remove]')) return;
                if(!['Enter',' '].includes(event.key)) return;
                event.preventDefault();event.stopPropagation();if(!uploading && !input.disabled) input.click();
            });
            input.addEventListener('click',event => event.stopPropagation());
            input.addEventListener('change',event => {
                event.stopPropagation();const files=[...(input.files || [])];
                if(files.length) assign(() => uploadFiles(MULTI_ROLES.has(role) ? files : files.slice(0,1)));
            });
            card.addEventListener('dragover',event => {event.preventDefault();event.stopPropagation();event.dataTransfer.dropEffect='copy';if(!input.disabled)card.classList.add('drag-over');});
            card.addEventListener('dragleave',event => {event.stopPropagation();if(!card.contains(event.relatedTarget))card.classList.remove('drag-over');});
            card.addEventListener('drop',event => {
                event.preventDefault();event.stopPropagation();card.classList.remove('drag-over');
                if(uploading || input.disabled || isBusy()) return;
                const transfer=event.dataTransfer;
                // DataTransfer 的文本与文件必须在 drop 事件存续期间读取。
                const pending=resolveDrop(transfer);
                assign(() => pending);
            });
        });
        root.querySelectorAll('[data-multi-view-remove]').forEach(button => {
            button.addEventListener('mousedown',event => event.stopPropagation());
            button.addEventListener('click',event => {
                event.preventDefault();event.stopPropagation();if(isBusy())return;
                const role=button.dataset.multiViewRemove,index=Number(button.dataset.multiViewRemoveIndex);
                changeManual(role,manualRefs(node,role).filter((_,i) => i !== index));
            });
        });
    }
    window.CanvasMultiViewInputs = {compact,minHeight,normalize,setMode,manualRefs,mergeInputs,cardsHtml,bind};
})();
