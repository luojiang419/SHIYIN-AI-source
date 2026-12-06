(function(global){
    'use strict';

    const ACTIVE_STATUSES = new Set(['queued','running','jimeng_pending','recovery_pending']);
    const PERSON_DEPTH_ACTIVE_STATES = new Set(['checking','downloading','verifying','installing','smoke']);
    const TARGET_IMAGE_MAX = 20;
    const MAX_REFERENCE_UPLOAD_BYTES = 50 * 1024 * 1024;
    const GRID_RATIOS = ['16:9','4:5','1:1','3:4','9:16','4:3','3:2','2:3'];
    const DEFAULT_DEPTH_CONTROLS = {farPoint:0,nearPoint:100,midtone:0,contrast:100,brightness:0,smooth:0,invert:false};
    const INPUTS = [
        {role:'pose_reference', label:'目标图', required:true, hint:'人物、姿势与画幅基准'},
        {role:'target_image', label:'服装参考', required:true, hint:'当前款式或色号'},
        {role:'fabric_detail', label:'面料细节', required:false, hint:'绑定当前服装 · 深度基础换装自动增强'},
        {role:'model_subject', label:'模特主体', required:false, hint:'可选 · 替换人物身份'},
        {role:'scene', label:'场景', required:false, hint:'可选 · 指定生成环境'},
    ];
    const state = {
        groups:[],
        selectedGroupId:'',
        selectedImageIndex:0,
        uploadTarget:null,
        pollers:new Map(),
        controlPromises:new Map(),
        gridRatio:'16:9',
        workStageHovered:false,
        previewScale:1,
        previewPanX:0,
        previewPanY:0,
        previewDivider:50,
        previewDragMode:'',
        previewPointerId:null,
        previewLastPoint:null,
        initialized:false,
        depthDialog:null,
    };
    const el = {};

    const escapeHtml = value => String(value ?? '').replace(/[&<>'"]/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[character]));
    const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
    const api = () => global.EcommerceStudio;
    const isActive = () => api()?.state?.operation === 'batch_outfit';
    const groupById = id => state.groups.find(group => group.id === id) || null;
    const selectedGroup = () => groupById(state.selectedGroupId) || state.groups[0] || null;
    const uniqueId = () => `outfit_${global.crypto?.randomUUID?.().replaceAll('-','') || `${Date.now()}_${Math.random().toString(36).slice(2)}`}`;
    const isLocalPreviewUrl = value => String(value || '').startsWith('blob:');
    const displayImageUrl = image => String(image?.preview_url || image?.url || '');
    const inputImages = (group, role) => {
        if(role === 'fabric_detail') {
            const targets = inputImages(group, 'target_image');
            const image = group?.fabricDetails?.[targets[group.targetImageIndex || 0]?.url];
            return displayImageUrl(image) ? [image] : [];
        }
        const value = group?.inputs?.[role];
        return (Array.isArray(value) ? value : displayImageUrl(value) ? [value] : []).filter(item => displayImageUrl(item));
    };
    const hasRequiredInputs = group => Boolean(group?.inputs?.pose_reference?.url && inputImages(group, 'target_image').some(image => image.url));

    function cleanImage(value){
        if(!value || typeof value !== 'object' || !displayImageUrl(value)) return null;
        return {
            url:String(value.url || ''),
            preview_url:String(value.preview_url || ''),
            uploading:value.uploading === true,
            upload_token:String(value.upload_token || ''),
            upload_error:String(value.upload_error || ''),
            name:String(value.name || ''),
            mime:String(value.mime || ''),
            width:Number(value.width || value.natural_w || 0),
            height:Number(value.height || value.natural_h || 0),
            kind:'image',
        };
    }

    function persistedImage(value){
        const image = cleanImage(value);
        if(!image?.url) return null;
        if(isLocalPreviewUrl(image.preview_url)) delete image.preview_url;
        delete image.uploading;
        delete image.upload_token;
        delete image.upload_error;
        return image;
    }

    function persistedInputs(inputs){
        return Object.fromEntries(Object.entries(inputs || {}).map(([role,value]) => {
            if(Array.isArray(value)) return [role, value.map(persistedImage).filter(Boolean)];
            return [role, persistedImage(value)];
        }).filter(([,value]) => Array.isArray(value) ? value.length : value));
    }

    function cleanWork(value){
        if(!value || typeof value !== 'object' || !String(value.url || '').trim()) return null;
        return {
            url:String(value.url || ''),
            name:String(value.name || ''),
            workId:String(value.workId || value.work_id || ''),
            archivePath:String(value.archivePath || value.archive_path || ''),
            archivedPath:String(value.archivedPath || value.archived_path || ''),
            createdAt:Number(value.createdAt || value.created_at || Date.now()),
        };
    }

    function cleanPendingWork(value, index=0){
        if(!value || typeof value !== 'object') return null;
        return {
            id:String(value.id || `pending_${Date.now()}_${index}`),
            taskId:String(value.taskId || value.task_id || ''),
            targetIndex:Math.max(0, Number(value.targetIndex ?? value.target_index ?? index) || 0),
            status:String(value.status || 'queued'),
        };
    }

    function cleanGroup(value){
        if(!value || typeof value !== 'object') return null;
        const id = /^[A-Za-z0-9_-]{1,96}$/.test(String(value.id || '')) ? String(value.id) : uniqueId();
        const styleName = String(value.styleName || value.style_name || '').trim().slice(0,80);
        if(!styleName) return null;
        const inputs = {};
        INPUTS.forEach(item => {
            if(item.role === 'target_image') {
                const images = (Array.isArray(value.inputs?.[item.role]) ? value.inputs[item.role] : [value.inputs?.[item.role]])
                    .map(cleanImage).filter(Boolean).slice(0, TARGET_IMAGE_MAX);
                if(images.length) inputs[item.role] = images;
                return;
            }
            const image = cleanImage(value.inputs?.[item.role]);
            if(image) inputs[item.role] = image;
        });
        const controlMap = cleanImage(value.controlMap || value.control_map);
        const baseControlMap = cleanImage(value.baseControlMap || value.base_control_map) || controlMap;
        const works = (Array.isArray(value.works) ? value.works : []).map(cleanWork).filter(Boolean);
        const taskIds = (Array.isArray(value.taskIds) ? value.taskIds : value.task_ids || []).map(item => String(item || '')).filter(Boolean).slice(-200);
        const runTaskIds = (Array.isArray(value.runTaskIds) ? value.runTaskIds : value.run_task_ids || []).map(item => String(item || '')).filter(Boolean).slice(-200);
        const taskStatuses = (value.taskStatuses && typeof value.taskStatuses === 'object')
            ? {...value.taskStatuses}
            : (value.task_statuses && typeof value.task_statuses === 'object') ? {...value.task_statuses} : {};
        const pendingWorks = (Array.isArray(value.pendingWorks) ? value.pendingWorks : value.pending_works || [])
            .map(cleanPendingWork).filter(Boolean);
        runTaskIds.forEach((taskId, index) => {
            const taskStatus = String(taskStatuses[taskId] || value.status || 'queued');
            if(ACTIVE_STATUSES.has(taskStatus) && !pendingWorks.some(item => item.taskId === taskId)) {
                pendingWorks.push(cleanPendingWork({id:`pending_${taskId}`, taskId, targetIndex:index, status:taskStatus}, index));
            }
        });
        return {
            id,
            styleName,
            instruction:String(value.instruction || ''),
            instructionMentions:Array.isArray(value.instruction_mentions || value.instructionMentions) ? (value.instruction_mentions || value.instructionMentions) : [],
            inputs,
            fabricDetails:Object.fromEntries(Object.entries(value.fabricDetails || value.fabric_details || {}).map(([key,image]) => [key,cleanImage(image)]).filter(([,image])=>image)),
            controlMap,
            baseControlMap,
            depthControls:normalizeDepthControls(value.depthControls || value.depth_controls),
            controlSourceUrl:String(value.controlSourceUrl || value.control_source_url || ''),
            controlSettingsSignature:String(value.controlSettingsSignature || value.control_settings_signature || ''),
            taskIds,
            currentTaskId:String(value.currentTaskId || value.current_task_id || taskIds[taskIds.length - 1] || ''),
            runTaskIds,
            taskStatuses,
            pendingWorks,
            targetImageIndex:Number.isFinite(Number(value.targetImageIndex ?? value.target_image_index))
                ? Math.max(0, Number(value.targetImageIndex ?? value.target_image_index))
                : 0,
            status:String(value.status || 'draft'),
            error:String(value.error || ''),
            works,
            updatedAt:Number(value.updatedAt || value.updated_at || Date.now()),
        };
    }

    function snapshot(){
        return {
            schema_version:4,
            grid_ratio:state.gridRatio,
            groups:state.groups.map(group => ({
                id:group.id,
                style_name:group.styleName,
                instruction:group.instruction,
                instruction_mentions:group.instructionMentions,
                inputs:persistedInputs(group.inputs),
                fabric_details:Object.fromEntries(Object.entries(group.fabricDetails || {}).map(([key,image]) => [key,persistedImage(image)]).filter(([,image]) => image)),
                control_map:group.controlMap,
                base_control_map:group.baseControlMap,
                depth_controls:group.depthControls,
                control_source_url:group.controlSourceUrl,
                control_settings_signature:group.controlSettingsSignature,
                task_ids:group.taskIds,
                current_task_id:group.currentTaskId,
                run_task_ids:group.runTaskIds,
                task_statuses:group.taskStatuses,
                pending_works:group.pendingWorks,
                target_image_index:group.targetImageIndex,
                status:group.status,
                error:group.error,
                works:group.works,
                updated_at:group.updatedAt,
            })),
            selected_group_id:state.selectedGroupId,
            selected_image_index:state.selectedImageIndex,
        };
    }

    function normalizeDepthControls(value){
        const source = value && typeof value === 'object' ? value : {};
        const clamp = (key,min,max) => Math.max(min,Math.min(max,Number(source[key] ?? DEFAULT_DEPTH_CONTROLS[key]) || 0));
        const controls = {
            farPoint:clamp('farPoint',0,99), nearPoint:clamp('nearPoint',1,100),
            midtone:clamp('midtone',-100,100), contrast:clamp('contrast',0,300),
            brightness:clamp('brightness',-100,100), smooth:clamp('smooth',0,50),
            invert:Boolean(source.invert),
        };
        if(controls.nearPoint <= controls.farPoint) controls.nearPoint = Math.min(100,controls.farPoint + 1);
        if(controls.nearPoint <= controls.farPoint) controls.farPoint = Math.max(0,controls.nearPoint - 1);
        for(const key of Object.keys(controls)) if(key !== 'invert') controls[key] = Math.round(controls[key]);
        return controls;
    }

    function hydrate(value){
        global.PromptReferenceEditor?.detach(el.groups);
        const groups = (Array.isArray(value?.groups) ? value.groups : []).map(cleanGroup).filter(Boolean);
        state.gridRatio = GRID_RATIOS.includes(String(value?.grid_ratio || '')) ? String(value.grid_ratio) : '16:9';
        state.groups = groups;
        state.selectedGroupId = groups.some(group => group.id === value?.selected_group_id)
            ? String(value.selected_group_id)
            : (groups[0]?.id || '');
        state.selectedImageIndex = Math.max(0, Number(value?.selected_image_index || 0));
        if(api()?.state) api().state.batchOutfit = snapshot();
        applyGridRatio();
        render();
        resumePendingTasks();
    }

    function persist(){
        if(api()?.state) api().state.batchOutfit = snapshot();
        api()?.persistSettings?.();
    }

    function showError(message=''){
        if(!el.error) return;
        el.error.textContent = String(message || '');
        el.error.classList.toggle('hidden', !message);
    }

    function showToast(message, isError=false){
        if(api()?.showToast) api().showToast(message, isError);
        else if(isError) console.error(message);
    }

    async function fetchJson(url, init={}){
        const response = await fetch(url, init);
        const data = await response.json().catch(() => ({}));
        if(!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : (data.detail?.message || `HTTP ${response.status}`));
        return data;
    }

    function validateStyleName(value){
        const name = String(value || '').trim().replace(/\s+/g, ' ');
        if(!name) throw new Error('请输入款号名称');
        if(name.length > 80) throw new Error('款号名称不能超过 80 个字符');
        if(/[<>:"/\\|?*\x00-\x1F]/.test(name) || name === '.' || name === '..' || /[. ]$/.test(name)) throw new Error('款号名称包含文件夹非法字符');
        if(/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name)) throw new Error('款号名称不能使用 Windows 保留名');
        if(state.groups.some(group => group.styleName.toLocaleLowerCase() === name.toLocaleLowerCase())) throw new Error('该款号名称已存在');
        return name;
    }

    function openAddDialog(){
        showError('');
        if(!el.dialog) return;
        el.dialogError?.classList.add('hidden');
        if(el.dialogError) el.dialogError.textContent = '';
        el.styleName.value = '';
        window.EcommerceMotion.openDialog(el.dialog);
        requestAnimationFrame(() => el.styleName.focus());
    }

    function addGroup(styleName){
        const group = cleanGroup({id:uniqueId(), styleName, status:'draft', inputs:{}, works:[], taskIds:[]});
        state.groups.push(group);
        state.selectedGroupId = group.id;
        state.selectedImageIndex = 0;
        persist();
        render();
        const card = el.groups?.querySelector(`[data-batch-group="${CSS.escape(group.id)}"]`);
        window.EcommerceMotion.enter(card);
        requestAnimationFrame(() => window.EcommerceMotion.scrollIntoView(card));
    }

    function submitAddDialog(event){
        event.preventDefault();
        try {
            addGroup(validateStyleName(el.styleName.value));
            window.EcommerceMotion.closeDialog(el.dialog);
        } catch(error) {
            el.dialogError.textContent = error.message;
            el.dialogError.classList.remove('hidden');
        }
    }

    function statusText(group){
        if(group.status === 'uploading') return '正在上传';
        if(group.status === 'preparing') return '正在提取深度图';
        if(group.status === 'queued') return '已排队';
        if(group.status === 'running' || group.status === 'jimeng_pending' || group.status === 'recovery_pending') return '正在生成';
        if(group.status === 'succeeded') return group.works.length ? `已生成 ${group.works.length} 张` : '生成完成';
        if(group.status === 'failed' || group.status === 'interrupted') return '生成失败';
        return group.inputs.pose_reference || inputImages(group, 'target_image').length ? '待完善' : '待添加素材';
    }

    function applyGridRatio(){
        const ratio = GRID_RATIOS.includes(state.gridRatio) ? state.gridRatio : '16:9';
        const [width,height] = ratio.split(':').map(Number);
        el.control?.style.setProperty('--ec-batch-card-aspect', `${width} / ${height}`);
        if(el.gridRatio) el.gridRatio.value = ratio;
    }

    function inputCardHtml(group, item){
        const images = inputImages(group, item.role);
        if(item.role === 'target_image') group.targetImageIndex = Math.max(0, Math.min(images.length - 1, Number(group.targetImageIndex || 0)));
        const selectedIndex = item.role === 'target_image' ? group.targetImageIndex : 0;
        const image = images[selectedIndex] || null;
        const imageUrl = displayImageUrl(image);
        const hasStack = images.length > 1;
        const stack = hasStack ? `<span class="ec-batch-card-shadow one" aria-hidden="true"></span><span class="ec-batch-card-shadow two" aria-hidden="true"></span>` : '';
        const controls = hasStack ? `<span class="ec-batch-stack-controls">
            <span data-batch-input-step="-1" data-batch-input-role="${item.role}" role="button" aria-label="上一张服装参考">‹</span>
            <b>${selectedIndex + 1}/${images.length}</b>
            <span data-batch-input-step="1" data-batch-input-role="${item.role}" role="button" aria-label="下一张服装参考">›</span>
        </span>` : '';
        const depthStatus = item.role === 'pose_reference' && image
            ? group.controlMap?.url && group.controlSourceUrl === image.url
                ? `<span class="ec-batch-depth-chip is-ready"><img src="${escapeHtml(group.controlMap.url)}" alt="">深度图 ✓</span>`
                : `<span class="ec-batch-depth-chip ${group.status === 'preparing' ? 'is-loading' : ''}">${group.status === 'preparing' ? '深度提取中' : '等待深度图'}</span>`
            : '';
        const actionText = item.role === 'target_image' && image ? `继续添加 · ${images.length}/${TARGET_IMAGE_MAX}` : '点击替换';
        return `<button type="button" class="ec-batch-input-card ${image ? 'has-image' : ''} ${hasStack ? 'has-stack' : ''} ${image?.uploading ? 'is-uploading' : ''} ${image?.upload_error ? 'has-upload-error' : ''}" data-batch-upload="${item.role}" aria-label="${escapeHtml(item.label)}" title="点击选择或拖入图片">
            <span class="ec-batch-input-label">${escapeHtml(item.label)}${item.required ? '<em>*</em>' : ''}</span>
            ${image ? `<span class="ec-batch-card-stack">${stack}<img src="${escapeHtml(imageUrl)}" decoding="async" alt="${escapeHtml(item.label)}">${controls}</span><small title="${escapeHtml(image.upload_error || image.name || item.hint)}">${escapeHtml(image.uploading ? '正在上传图片' : (image.upload_error || image.name || item.hint))}</small><span class="ec-batch-input-replace">${actionText}</span>${depthStatus}` : `<span class="ec-batch-input-plus">+</span><strong>${escapeHtml(item.label)}</strong><small>${escapeHtml(item.hint)}</small>`}
            ${image && item.role === 'pose_reference' && group.controlMap?.url ? '<span class="ec-batch-depth-action" data-batch-adjust-depth role="button" tabindex="0">调整深度图</span>' : ''}
            ${image ? `<span class="ec-batch-input-remove" data-batch-remove-input="${item.role}" data-batch-remove-index="${selectedIndex}" role="button" aria-label="移除${escapeHtml(item.label)}">×</span>` : ''}
        </button>`;
    }

    function groupHtml(group, index){
        const selected = group.id === state.selectedGroupId;
        const running = ACTIVE_STATUSES.has(group.status) || ['uploading','preparing'].includes(group.status);
        const canGenerate = hasRequiredInputs(group) && !['uploading','preparing'].includes(group.status);
        const preview = group.works[group.works.length - 1];
        return `<article class="ec-batch-group ${selected ? 'is-selected' : ''}" data-batch-group="${escapeHtml(group.id)}" tabindex="0">
            <header class="ec-batch-group-head">
                <span class="ec-batch-group-number">${String(index + 1).padStart(2,'0')}</span>
                <div><strong>${escapeHtml(group.styleName)}</strong><small class="status-${escapeHtml(group.status)}">${escapeHtml(statusText(group))}</small></div>
                <button type="button" class="ec-clear-inputs" data-batch-clear-inputs="${escapeHtml(group.id)}" ${running ? 'disabled' : ''} title="仅清空该款的参考图和提示词">${escapeHtml(api()?.t?.('ecommerce.clearInputs') || '清空输入')}</button>
                <button type="button" data-batch-run="${escapeHtml(group.id)}" ${canGenerate ? '' : 'disabled'}>${running ? '生成中' : '生成'}</button>
                <button type="button" class="danger" data-batch-remove-group="${escapeHtml(group.id)}" ${running ? 'disabled' : ''} aria-label="删除换款任务">×</button>
            </header>
            <div class="ec-batch-group-slots">
                ${INPUTS.map(item => `<div class="ec-batch-asset-slot">
                    ${inputCardHtml(group, item)}
                    <button class="ec-secondary-button" type="button" data-batch-assets="${item.role}" aria-label="从素材库选择${escapeHtml(item.label)}" ${running ? 'disabled' : ''}>素材库</button>
                </div>`).join('')}
                <button type="button" class="ec-batch-view-card ${preview ? 'has-image' : ''}" data-batch-view="${escapeHtml(group.id)}">
                    <span class="ec-batch-input-label">查看</span>
                    ${preview ? `<img src="${escapeHtml(preview.url)}" alt="${escapeHtml(group.styleName)}作品"><strong>${group.works.length} 张作品</strong>` : '<span class="ec-batch-view-icon">↗</span><strong>查看作品</strong><small>生成结果将在右侧显示</small>'}
                </button>
            </div>
            <label class="ec-batch-prompt"><span>补充要求 · 输入 @ 引用素材</span><textarea data-batch-instruction maxlength="2000" placeholder="描述当前款式的补充要求">${escapeHtml(group.instruction || '')}</textarea></label>
            ${group.error ? `<p class="ec-batch-group-error">${escapeHtml(group.error)}</p>` : ''}
        </article>`;
    }

    function renderGroups(){
        if(!el.groups) return;
        const existingEditors=new Map([...el.groups.querySelectorAll('[data-batch-instruction]')].map(input=>{const editor=global.PromptReferenceEditor?.get(input);return [input.closest('[data-batch-group]').dataset.batchGroup,{input,editor,caret:editor?.editor.contains(document.activeElement)?editor.caret():null}];}));
        el.groups.classList.toggle('is-single', state.groups.length === 1);
        el.groups.innerHTML = state.groups.length
            ? state.groups.map(groupHtml).join('')
            : `<div class="ec-batch-empty"><span>＋</span><h3>添加第一个换款任务</h3><p>添加目标图和服装参考，可为每张服装绑定面料细节。清晰有色织纹在基础深度换装后尝试增强，无法可靠识别时保留原图。</p><button type="button" data-batch-empty-add>添加换款</button></div>`;
        el.groups.querySelectorAll('[data-batch-instruction]').forEach(input=>{
            const group=groupById(input.closest('[data-batch-group]').dataset.batchGroup);
            const existing=existingEditors.get(group.id);
            if(existing?.editor){input.replaceWith(existing.input,existing.editor.wrap);if(existing.caret)existing.editor.select(existing.caret.start,existing.caret.end);existingEditors.delete(group.id);return;}
            global.PromptReferenceEditor?.attach(input,{
                references:group.instructionMentions,
                onError:message=>showToast(message,true),
                candidates:()=>api().promptReferenceCandidates(INPUTS.flatMap(item=>inputImages(group,item.role).map(image=>({...image,kind:'image',group:`当前换款 · ${item.label}`})))),
                onChange(value,references){group.instruction=value;group.instructionMentions=references;persist();},
            });
        });
        existingEditors.forEach(({editor})=>editor?.destroy());
        if(el.runAll) {
            const runnable = state.groups.filter(group => hasRequiredInputs(group) && !['uploading','preparing'].includes(group.status));
            el.runAll.disabled = !runnable.length;
            el.runAll.textContent = runnable.length > 1 ? `一键生成全部 · ${runnable.length}` : '一键生成全部';
        }
    }

    function displayWorkCount(group){
        return (group?.works?.length || 0) + (group?.pendingWorks?.length || 0);
    }

    function currentWorkItem(group){
        const count = displayWorkCount(group);
        if(!count) return null;
        state.selectedImageIndex = Math.max(0, Math.min(count - 1, state.selectedImageIndex));
        if(state.selectedImageIndex < group.works.length) return {type:'work', work:group.works[state.selectedImageIndex]};
        return {type:'pending', pending:group.pendingWorks[state.selectedImageIndex - group.works.length]};
    }

    function currentWork(group){
        const item = currentWorkItem(group);
        return item?.type === 'work' ? item.work : null;
    }

    function previewIsOpen(){
        return Boolean(el.preview?.open);
    }

    function clampPreviewPan(){
        if(!el.previewStage || state.previewScale <= 1) {
            state.previewPanX = 0;
            state.previewPanY = 0;
            return;
        }
        const style = getComputedStyle(el.previewStage);
        const width = Math.max(0, el.previewStage.clientWidth - parseFloat(style.paddingLeft || 0) - parseFloat(style.paddingRight || 0));
        const height = Math.max(0, el.previewStage.clientHeight - parseFloat(style.paddingTop || 0) - parseFloat(style.paddingBottom || 0));
        const maxX = width * (state.previewScale - 1) / 2;
        const maxY = height * (state.previewScale - 1) / 2;
        state.previewPanX = Math.max(-maxX, Math.min(maxX, state.previewPanX));
        state.previewPanY = Math.max(-maxY, Math.min(maxY, state.previewPanY));
    }

    function applyPreviewView(){
        if(!el.previewStage) return;
        clampPreviewPan();
        el.previewStage.style.setProperty('--ec-batch-preview-scale', String(state.previewScale));
        el.previewStage.style.setProperty('--ec-batch-preview-pan-x', `${state.previewPanX}px`);
        el.previewStage.style.setProperty('--ec-batch-preview-pan-y', `${state.previewPanY}px`);
        el.previewStage.style.setProperty('--ec-batch-preview-divider', `${state.previewDivider}%`);
        el.previewStage.classList.toggle('is-zoomed', state.previewScale > 1);
        if(el.previewCompareHandle) el.previewCompareHandle.setAttribute('aria-valuenow', String(Math.round(state.previewDivider)));
        el.previewZoomReset.textContent = `${state.previewScale.toFixed(state.previewScale % 1 ? 2 : 0).replace(/0$/,'')}×`;
        el.previewZoomOut.disabled = state.previewScale <= 1;
        el.previewZoomIn.disabled = state.previewScale >= 8;
    }

    function setPreviewZoom(value){
        state.previewScale = Math.round(Math.max(1, Math.min(8, Number(value) || 1)) * 100) / 100;
        if(state.previewScale === 1) {
            state.previewPanX = 0;
            state.previewPanY = 0;
        }
        applyPreviewView();
    }

    function resetPreviewView(){
        state.previewScale = 1;
        state.previewPanX = 0;
        state.previewPanY = 0;
        state.previewDivider = 50;
        applyPreviewView();
    }

    function setPreviewDivider(value){
        state.previewDivider = Math.max(0, Math.min(100, Number(value) || 0));
        applyPreviewView();
    }

    function updatePreviewDividerFromPointer(event){
        const rect = el.previewMedia?.getBoundingClientRect();
        if(!rect?.width) return;
        setPreviewDivider((event.clientX - rect.left) / rect.width * 100);
    }

    function beginPreviewInteraction(event){
        if(event.button !== 0) return;
        const compareHandle = event.target.closest('#batchOutfitPreviewCompareHandle');
        if(compareHandle && !compareHandle.disabled) {
            state.previewDragMode = 'divider';
            updatePreviewDividerFromPointer(event);
        } else {
            if(state.previewScale <= 1 || event.target.closest('button')) return;
            state.previewDragMode = 'pan';
            state.previewLastPoint = {x:event.clientX, y:event.clientY};
            el.previewStage.classList.add('is-panning');
        }
        event.preventDefault();
        state.previewPointerId = event.pointerId;
        try { el.previewStage.setPointerCapture(event.pointerId); } catch(error) {}
    }

    function movePreviewInteraction(event){
        if(event.pointerId !== state.previewPointerId) return;
        if(state.previewDragMode === 'divider') {
            updatePreviewDividerFromPointer(event);
            return;
        }
        if(state.previewDragMode !== 'pan' || !state.previewLastPoint) return;
        state.previewPanX += event.clientX - state.previewLastPoint.x;
        state.previewPanY += event.clientY - state.previewLastPoint.y;
        state.previewLastPoint = {x:event.clientX, y:event.clientY};
        applyPreviewView();
    }

    function endPreviewInteraction(event){
        if(event.pointerId !== state.previewPointerId) return;
        try { el.previewStage.releasePointerCapture(event.pointerId); } catch(error) {}
        state.previewPointerId = null;
        state.previewLastPoint = null;
        state.previewDragMode = '';
        el.previewStage.classList.remove('is-panning');
    }

    function renderWorkPreview(){
        if(!el.preview) return;
        const group = selectedGroup();
        const work = currentWork(group);
        if(!group || !work) {
            if(el.preview.open) window.EcommerceMotion.closeDialog(el.preview);
            return;
        }
        el.previewTitle.textContent = group.styleName;
        el.previewCount.textContent = `${state.selectedImageIndex + 1} / ${group.works.length}`;
        const target = group.inputs?.pose_reference;
        const hasComparison = Boolean(target?.url);
        if(hasComparison) el.previewTargetImage.src = target.url;
        else el.previewTargetImage.removeAttribute('src');
        el.previewMedia.classList.toggle('has-comparison', hasComparison);
        el.previewCompareHandle.disabled = !hasComparison;
        el.previewImage.src = work.url;
        el.previewImage.alt = `${group.styleName} 生成作品 ${state.selectedImageIndex + 1}`;
        el.preview.querySelector('[data-batch-preview-step="-1"]').disabled = state.selectedImageIndex <= 0;
        el.preview.querySelector('[data-batch-preview-step="1"]').disabled = state.selectedImageIndex >= group.works.length - 1;
        applyPreviewView();
    }

    function selectWorkIndex(index){
        const group = selectedGroup();
        const count = previewIsOpen() ? (group?.works?.length || 0) : displayWorkCount(group);
        if(!count) return false;
        const nextIndex = Math.max(0, Math.min(count - 1, Number(index || 0)));
        const changed = nextIndex !== state.selectedImageIndex;
        const direction = nextIndex < state.selectedImageIndex ? -1 : 1;
        state.selectedImageIndex = nextIndex;
        if(changed) resetPreviewView();
        persist();
        if(previewIsOpen()) {
            renderWorkPreview();
            if(changed) window.EcommerceMotion.switchPreview(el.previewMedia, direction);
        } else {
            renderWorks();
            if(changed) window.EcommerceMotion.switchPreview(el.works.querySelector('[data-batch-work-stage]'), direction);
        }
        return true;
    }

    function stepWork(delta){
        return selectWorkIndex(state.selectedImageIndex + Number(delta || 0));
    }

    function openWorkPreview(){
        const group = selectedGroup();
        if(!currentWork(group) || !el.preview) return;
        resetPreviewView();
        renderWorkPreview();
        if(!el.preview.open) window.EcommerceMotion.openDialog(el.preview);
        requestAnimationFrame(() => el.previewStage?.focus());
    }

    function closeWorkPreview(){
        if(el.preview?.open) window.EcommerceMotion.closeDialog(el.preview);
    }

    function renderWorks(){
        if(!el.works) return;
        const group = selectedGroup();
        if(!group) {
            el.works.innerHTML = `<div class="ec-batch-works-empty"><span>WORKS</span><h3>查看作品</h3><p>选择或新建换款任务后，生成图片会按款号集中显示。</p></div>`;
            return;
        }
        const item = currentWorkItem(group);
        if(!item) {
            el.works.innerHTML = `<div class="ec-batch-works-shell"><header><div><span>SELECTED STYLE</span><h2>${escapeHtml(group.styleName)}</h2></div><strong>${escapeHtml(statusText(group))}</strong></header><div class="ec-batch-works-empty"><span>${ACTIVE_STATUSES.has(group.status) ? 'GENERATING' : 'NO WORKS'}</span><h3>${ACTIVE_STATUSES.has(group.status) ? '正在生成作品' : '本组尚无作品'}</h3><p>${escapeHtml(group.error || '补齐目标图与服装参考后即可开始生成。')}</p></div></div>`;
            return;
        }
        const work = item.type === 'work' ? item.work : null;
        const total = displayWorkCount(group);
        const pendingCount = group.pendingWorks.length;
        const previousDisabled = state.selectedImageIndex <= 0;
        const nextDisabled = state.selectedImageIndex >= total - 1;
        const stage = work
            ? `<button class="ec-batch-work-nav previous" type="button" data-batch-work-step="-1" aria-label="上一张作品" ${previousDisabled ? 'disabled' : ''}>‹</button>
                <button class="ec-batch-work-preview" type="button" data-batch-work-preview aria-label="全屏查看作品 ${state.selectedImageIndex + 1}"><img src="${escapeHtml(work.url)}" alt="${escapeHtml(group.styleName)} 生成作品" draggable="false"></button>
                <button class="ec-batch-work-nav next" type="button" data-batch-work-step="1" aria-label="下一张作品" ${nextDisabled ? 'disabled' : ''}>›</button>`
            : `<button class="ec-batch-work-nav previous" type="button" data-batch-work-step="-1" aria-label="上一张作品" ${previousDisabled ? 'disabled' : ''}>‹</button>
                <div class="ec-batch-work-pending" role="status" aria-live="polite">
                    <div class="ec-batch-work-pending-card"><span class="ec-spinner" aria-hidden="true"></span><strong>正在生成作品</strong><small>第 ${item.pending.targetIndex + 1} 张 · 完成后将自动回填</small></div>
                </div>
                <button class="ec-batch-work-nav next" type="button" data-batch-work-step="1" aria-label="下一张作品" ${nextDisabled ? 'disabled' : ''}>›</button>`;
        const thumbs = [
            ...group.pendingWorks.map((pending,index) => {
                const displayIndex = group.works.length + index;
                return `<button type="button" class="ec-batch-work-thumb-pending ${displayIndex === state.selectedImageIndex ? 'active' : ''}" data-batch-work-index="${displayIndex}" aria-label="作品 ${pending.targetIndex + 1} 生成中"><span class="ec-spinner" aria-hidden="true"></span><small>生成中</small></button>`;
            }).reverse(),
            ...group.works.map((entry,index) => ({entry,index})).reverse().map(({entry,index}) => `<button type="button" class="${index === state.selectedImageIndex ? 'active' : ''}" data-batch-work-index="${index}" aria-label="查看作品 ${index + 1}"><img src="${escapeHtml(entry.url)}" alt="作品 ${index + 1}"><span>${index + 1}</span></button>`),
        ].join('');
        el.works.innerHTML = `<div class="ec-batch-works-shell">
            <header><div><span>SELECTED STYLE</span><h2>${escapeHtml(group.styleName)}</h2></div><strong>${pendingCount ? `生成中 ${pendingCount} · ` : ''}${state.selectedImageIndex + 1} / ${total}</strong></header>
            <div class="ec-batch-work-stage" data-batch-work-stage tabindex="0">
                ${stage}
            </div>
            <div class="ec-batch-work-toolbar">
                <button type="button" data-batch-download-selected ${work ? '' : 'disabled'}>下载当前</button>
                <button type="button" data-batch-download-all ${group.works.length ? '' : 'disabled'}>下载本组</button>
                <button type="button" class="danger" data-batch-delete-selected ${work ? '' : 'disabled'}>删除当前</button>
                <button type="button" class="danger" data-batch-delete-all ${group.works.length ? '' : 'disabled'}>删除本组全部</button>
            </div>
            <div class="ec-batch-work-thumbs">${thumbs}</div>
            ${work?.archivedPath ? `<p class="ec-batch-archive-path" title="${escapeHtml(work.archivedPath)}">已归档：${escapeHtml(work.archivedPath)}</p>` : ''}
        </div>`;
    }

    function renderPromptStatus(){
        if(!el.promptStatus) return;
        const count = Object.keys(global.PoseReplicateSettings?.sharedOverrides?.() || {}).length;
        el.promptStatus.textContent = count ? `已同步 ${count} 个自定义组合` : '使用一键复刻内置提示词';
    }

    function render(){
        if(!state.initialized || !isActive()) return;
        if(el.clearInputs) el.clearInputs.disabled = inputsBusy();
        renderGroups();
        renderWorks();
        renderPromptStatus();
    }

    function inputsBusy(){
        return state.groups.some(group => ACTIVE_STATUSES.has(group.status) || ['uploading','preparing'].includes(group.status));
    }

    function resetGroupInputs(group){
        for(const value of Object.values(group.inputs)) (Array.isArray(value) ? value : [value]).forEach(revokePreview);
        Object.values(group.fabricDetails || {}).forEach(revokePreview);
        group.inputs = {};
        group.fabricDetails = {};
        group.instruction = '';
        group.instructionMentions = [];
        group.controlMap = null;
        group.baseControlMap = null;
        group.controlSourceUrl = '';
        group.controlSettingsSignature = '';
        group.targetImageIndex = 0;
        group.error = '';
        group.status = group.works.length ? 'succeeded' : 'draft';
        group.updatedAt = Date.now();
    }

    function clearGroupInputs(identifier){
        const group = groupById(identifier);
        if(!isActive() || !group || ACTIVE_STATUSES.has(group.status) || ['uploading','preparing'].includes(group.status)) return;
        resetGroupInputs(group);
        const article = [...(el.groups?.querySelectorAll('[data-batch-group]') || [])].find(node => node.dataset.batchGroup === identifier);
        if(article) global.PromptReferenceEditor?.detach(article);
        if(state.uploadTarget?.groupId === identifier) {
            state.uploadTarget = null;
            if(el.fileInput) el.fileInput.value = '';
        }
        persist();
        render();
        showToast(`已清空「${group.styleName}」的参考图和提示词`);
    }

    function clearInputs(){
        if(!isActive() || inputsBusy()) return;
        state.groups.forEach(resetGroupInputs);
        state.uploadTarget = null;
        global.PromptReferenceEditor?.detach(el.groups);
        if(el.fileInput) el.fileInput.value = '';
        if(el.error) {el.error.textContent = '';el.error.classList.add('hidden');}
        persist();
        render();
        showToast(api()?.t?.('ecommerce.inputsCleared') || '已清空当前页面的参考图和提示词');
    }

    function selectGroup(id){
        if(!groupById(id)) return;
        state.selectedGroupId = id;
        state.selectedImageIndex = 0;
        persist();
        render();
        window.EcommerceMotion.switchPreview(el.works.querySelector('[data-batch-work-stage]'));
    }

    function removeGroup(id){
        const group = groupById(id);
        if(!group || ACTIVE_STATUSES.has(group.status) || ['uploading','preparing'].includes(group.status)) return;
        const copy = group.works.length ? `任务内仍有 ${group.works.length} 张作品，移除任务不会删除图片。` : '';
        if(!confirm(`确认移除款号“${group.styleName}”的任务卡？${copy}`)) return;
        state.groups = state.groups.filter(item => item.id !== id);
        if(state.selectedGroupId === id) state.selectedGroupId = state.groups[0]?.id || '';
        state.selectedImageIndex = 0;
        persist();
        render();
    }

    function chooseUpload(groupId, role){
        if(!groupById(groupId) || !INPUTS.some(item => item.role === role)) return;
        const group = groupById(groupId);
        const garmentUrl = inputImages(group, 'target_image')[group.targetImageIndex || 0]?.url;
        if(role === 'fabric_detail' && !garmentUrl) return showToast('请先添加并选中服装参考', true);
        state.uploadTarget = {groupId, role, garmentUrl};
        el.fileInput.multiple = role === 'target_image';
        el.fileInput.click();
    }

    function chooseLibraryAsset(groupId, role){
        const group = groupById(groupId);
        const garmentUrl = inputImages(group, 'target_image')[group.targetImageIndex || 0]?.url;
        if(role === 'fabric_detail' && !garmentUrl) return showToast('请先添加并选中服装参考', true);
        api().openAssetLibrary(item => {
            if(!groupById(groupId) || ACTIVE_STATUSES.has(group.status) || ['uploading','preparing'].includes(group.status)) {
                throw new Error('当前换款任务不可修改');
            }
            const image = cleanImage(item);
            if(role === 'target_image') {
                const images = inputImages(group, role);
                if(images.length >= TARGET_IMAGE_MAX) throw new Error(`服装参考最多添加 ${TARGET_IMAGE_MAX} 张`);
                group.targetImageIndex = images.length;
                group.inputs[role] = [...images,image];
            } else if(role === 'fabric_detail') {
                (group.fabricDetails ||= {})[garmentUrl] = image;
            } else group.inputs[role] = image;
            return finishInputUpdate(group, role);
        });
    }

    async function uploadFile(file){
        if(!file || !file.type.startsWith('image/')) throw new Error('请选择 PNG、JPG 或 WEBP 图片');
        if(file.size > MAX_REFERENCE_UPLOAD_BYTES) throw new Error('单张图片不能超过 50MB');
        const form = new FormData();
        form.append('files', file, file.name || 'batch-outfit.png');
        const result = await fetchJson('/api/ai/upload', {method:'POST', body:form});
        const uploaded = result.files?.[0];
        if(!uploaded?.url) throw new Error('图片上传没有返回可用地址');
        return cleanImage({...uploaded, name:uploaded.name || file.name});
    }

    function pendingImage(file){
        return cleanImage({
            url:'', preview_url:URL.createObjectURL(file), uploading:true,
            upload_token:uniqueId(), name:file.name || '未命名图片', mime:file.type || 'image/png', kind:'image',
        });
    }

    function revokePreview(image){
        if(isLocalPreviewUrl(image?.preview_url)) URL.revokeObjectURL(image.preview_url);
    }

    function waitForImage(url){
        if(!url) return Promise.resolve(false);
        return new Promise(resolve => {
            const image = new Image();
            image.onload = () => resolve(true);
            image.onerror = () => resolve(false);
            image.src = url;
        });
    }

    async function handleFileSelection(files, target=state.uploadTarget){
        if(target === state.uploadTarget) state.uploadTarget = null;
        const group = groupById(target?.groupId);
        const selected = Array.from(files || []).filter(Boolean);
        if(!group || !target?.role || !selected.length) return;
        if(ACTIVE_STATUSES.has(group.status) || ['uploading','preparing'].includes(group.status)) {
            showToast('请等待当前任务完成后再上传图片', true);
            return;
        }
        const currentTargets = inputImages(group, 'target_image');
        const detailGarmentUrl = target.garmentUrl || currentTargets[group.targetImageIndex || 0]?.url;
        const accepted = target.role === 'target_image'
            ? selected.slice(0, Math.max(0, TARGET_IMAGE_MAX - currentTargets.length))
            : selected.slice(0, 1);
        if(!accepted.length) {
            showToast(`服装参考最多添加 ${TARGET_IMAGE_MAX} 张`, true);
            return;
        }
        const pendingImages = accepted.map(pendingImage);
        if(target.role === 'target_image') {
            group.inputs.target_image = [...currentTargets, ...pendingImages].slice(0, TARGET_IMAGE_MAX);
            group.targetImageIndex = currentTargets.length;
        } else if(target.role === 'fabric_detail') {
            if(!detailGarmentUrl) return showToast('请先选择对应的服装参考', true);
            (group.fabricDetails ||= {})[detailGarmentUrl] = pendingImages[0];
        } else group.inputs[target.role] = pendingImages[0];
        group.status = 'uploading';
        group.error = '';
        render();
        const results = await Promise.allSettled(accepted.map(uploadFile));
        // 多张图并行等待服务端缩略图，避免逐张串行解码拉长“上传中”。
        const previewsReady = await Promise.all(results.map(result => result.status === 'fulfilled' ? waitForImage(result.value.preview_url) : false));
        const failures = [];
        for(let index = 0; index < pendingImages.length; index += 1) {
            const pending = pendingImages[index];
            const result = results[index];
            if(result.status === 'fulfilled') {
                const uploaded = result.value;
                if(!previewsReady[index]) delete uploaded.preview_url;
                revokePreview(pending);
                if(target.role === 'target_image') {
                    const images = group.inputs.target_image || [];
                    const currentIndex = images.findIndex(image => image?.upload_token === pending.upload_token);
                    if(currentIndex >= 0) images[currentIndex] = uploaded;
                } else if(target.role === 'fabric_detail') {
                    if(group.fabricDetails?.[detailGarmentUrl]?.upload_token === pending.upload_token) group.fabricDetails[detailGarmentUrl] = uploaded;
                } else if(group.inputs[target.role]?.upload_token === pending.upload_token) group.inputs[target.role] = uploaded;
            } else {
                const message = String(result.reason?.message || '图片上传失败');
                failures.push(message);
                pending.uploading = false;
                pending.upload_error = message;
            }
        }
        const depth = finishInputUpdate(group, target.role, failures.length ? `图片上传失败（${failures.length}/${accepted.length}）：${failures[0]}` : '');
        if(accepted.length < selected.length) showToast(`已达到 ${TARGET_IMAGE_MAX} 张服装参考上限`, true);
        await depth;
    }

    function finishInputUpdate(group, role, error=''){
        const prepareDepth = role === 'pose_reference' && group.inputs.pose_reference?.url;
        if(prepareDepth) {
            group.controlMap = null;
            group.baseControlMap = null;
            group.depthControls = normalizeDepthControls(null);
            group.controlSourceUrl = '';
            group.controlSettingsSignature = '';
        }
        group.status = 'draft';
        group.error = error;
        group.updatedAt = Date.now();
        persist();
        render();
        if(prepareDepth) return ensureControlMap(group);
    }

    function removeInput(groupId, role, index=-1){
        const group = groupById(groupId);
        if(!group) return;
        if(role === 'fabric_detail') {
            const target = inputImages(group, 'target_image')[group.targetImageIndex || 0];
            if(target && group.fabricDetails) delete group.fabricDetails[target.url];
            persist(); render(); return;
        }
        if(!group.inputs[role]) return;
        if(role === 'target_image') {
            const images = inputImages(group, role);
            const removeIndex = Math.max(0, Math.min(images.length - 1, Number(index >= 0 ? index : group.targetImageIndex || 0)));
            const removed = images.splice(removeIndex, 1)[0];
            if(removed && group.fabricDetails) delete group.fabricDetails[removed.url];
            if(images.length) group.inputs[role] = images;
            else delete group.inputs[role];
            group.targetImageIndex = Math.max(0, Math.min(removeIndex, images.length - 1));
        } else delete group.inputs[role];
        if(role === 'pose_reference') {
            group.controlMap = null;
            group.baseControlMap = null;
            group.depthControls = normalizeDepthControls(null);
            group.controlSourceUrl = '';
            group.controlSettingsSignature = '';
        }
        group.status = 'draft';
        group.error = '';
        persist();
        render();
    }

    function stepInput(groupId, role, step){
        const group = groupById(groupId);
        const images = inputImages(group, role);
        if(!group || images.length < 2 || role !== 'target_image') return;
        group.targetImageIndex = (Number(group.targetImageIndex || 0) + Number(step || 0) + images.length) % images.length;
        persist();
        renderGroups();
    }

    async function waitForPersonDepth(){
        const deadline = Date.now() + 60 * 60 * 1000;
        while(Date.now() < deadline) {
            const status = await fetchJson('/api/person-depth/component/status', {cache:'no-store'});
            if(status.ready) return;
            if(status.state === 'failed') throw new Error(status.message || '高精度人物深度组件准备失败');
            await sleep(1500);
        }
        throw new Error('高精度人物深度组件准备超时');
    }

    async function ensurePersonDepthReady(){
        const status = await fetchJson('/api/person-depth/component/status', {cache:'no-store'});
        if(status.ready) return;
        if(['idle','missing'].includes(String(status.state || '')) && status.install_available) {
            await fetchJson('/api/person-depth/component/install', {method:'POST'});
        } else if(!PERSON_DEPTH_ACTIVE_STATES.has(String(status.state || ''))) {
            throw new Error(status.message || '高精度人物深度组件尚未就绪');
        }
        await waitForPersonDepth();
    }

    async function currentDepthSettings(){
        const settings = await window.ShiyinAppSettings.get().then(async response => { const data=await response.json(); if(!response.ok) throw new Error(data.detail || '设置读取失败'); return data; });
        const mode = settings.depth_map_mode === 'person' ? 'person' : 'professional';
        const controls = normalizeDepthControls(settings.depth_map_controls || DEFAULT_DEPTH_CONTROLS);
        const preference = ['quality','lite'].includes(settings.depth_model_preference) ? settings.depth_model_preference : 'auto';
        return {mode, controls, signature:`${mode}|${preference}|${Object.values(controls).join('|')}`};
    }

    async function ensureProfessionalDepthReady(){
        const deadline = Date.now() + 60 * 60 * 1000;
        while(Date.now() < deadline) {
            const status = await fetchJson('/api/depth/status', {cache:'no-store'});
            if(status.ready) return;
            if(!['checking','downloading','installing'].includes(String(status.state || ''))) {
                throw new Error(status.message || '专业深度模型尚未就绪');
            }
            await sleep(1500);
        }
        throw new Error('专业深度模型准备超时');
    }

    async function uploadBlob(blob, name){
        const file = new File([blob], name, {type:blob.type || 'image/png'});
        return uploadFile(file);
    }

    async function ensureControlMap(group){
        const source = group.inputs.pose_reference;
        if(!source?.url) throw new Error('请先添加目标图');
        const settings = await currentDepthSettings();
        if(group.inputs.pose_reference?.url !== source.url) return null;
        if(group.controlMap?.url && group.controlSourceUrl === source.url && group.controlSettingsSignature === settings.signature) return group.controlMap;
        const existing = state.controlPromises.get(group.id);
        if(existing?.sourceUrl === source.url && existing.settingsSignature === settings.signature) return existing.promise;
        const promise = (async () => {
            group.status = 'preparing';
            group.error = '';
            persist();
            render();
            if(settings.mode === 'professional') await ensureProfessionalDepthReady();
            else await ensurePersonDepthReady();
            const sourceResponse = await fetch(source.url);
            if(!sourceResponse.ok) throw new Error('目标图读取失败');
            const form = new FormData();
            form.append('file', await sourceResponse.blob(), source.name || 'target.png');
            if(settings.mode === 'person') form.append('bit_depth', '8');
            const response = await fetch(settings.mode === 'professional' ? '/api/depth/estimate' : '/api/person-depth/estimate', {method:'POST', body:form});
            if(!response.ok) {
                const data = await response.json().catch(() => ({}));
                throw new Error(data.detail || '深度图生成失败');
            }
            const baseControlMap = await uploadBlob(await response.blob(), `batch-outfit-${settings.mode}-depth-${Date.now()}.png`);
            if(group.inputs.pose_reference?.url !== source.url) return null;
            let controlMap = baseControlMap;
            if(!depthControlsAreDefault(settings.controls)) {
                const image = await loadImage(baseControlMap.url);
                const canvas = document.createElement('canvas');
                renderAdjustedDepth(image, settings.controls, canvas, Number.POSITIVE_INFINITY);
                controlMap = await uploadBlob(await canvasBlob(canvas), `batch-outfit-depth-adjusted-${Date.now()}.png`);
            }
            if(group.inputs.pose_reference?.url !== source.url) return null;
            group.controlMap = controlMap;
            group.baseControlMap = baseControlMap;
            group.depthControls = settings.controls;
            group.controlSourceUrl = source.url;
            group.controlSettingsSignature = settings.signature;
            group.status = 'draft';
            group.error = '';
            group.updatedAt = Date.now();
            persist();
            render();
            return controlMap;
        })().catch(error => {
            if(group.inputs.pose_reference?.url === source.url) {
                group.status = 'failed';
                group.error = error.message || '高精度人物深度图生成失败';
                persist();
                render();
            }
            throw error;
        }).finally(() => {
            if(state.controlPromises.get(group.id)?.promise === promise) state.controlPromises.delete(group.id);
        });
        state.controlPromises.set(group.id, {sourceUrl:source.url, settingsSignature:settings.signature, promise});
        return promise;
    }

    function loadImage(url){
        return new Promise((resolve,reject) => {
            const image = new Image();
            image.onload = () => resolve(image);
            image.onerror = () => reject(new Error('深度图预览载入失败'));
            image.src = url;
        });
    }

    async function targetCompositionContract(group){
        // 人物深度图的非黑区域与目标图逐像素配准，可作为最终景别的可审计主体框。
        const depth = group?.baseControlMap || group?.controlMap;
        if(!depth?.url) return {};
        const image = await loadImage(depth.url);
        const scale = Math.min(1, 640 / Math.max(image.naturalWidth || image.width, image.naturalHeight || image.height));
        const width = Math.max(1, Math.round((image.naturalWidth || image.width) * scale));
        const height = Math.max(1, Math.round((image.naturalHeight || image.height) * scale));
        const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
        const context = canvas.getContext('2d', {willReadFrequently:true}); context.drawImage(image, 0, 0, width, height);
        const data = context.getImageData(0, 0, width, height).data;
        let left = width, top = height, right = -1, bottom = -1, active = 0;
        for(let y = 0; y < height; y++) for(let x = 0; x < width; x++) {
            const offset = (y * width + x) * 4;
            if(data[offset + 3] < 16 || Math.max(data[offset], data[offset + 1], data[offset + 2]) < 16) continue;
            active++; left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y);
        }
        if(!active || right < left || bottom < top) return {};
        const subjectWidth = (right - left + 1) / width;
        const subjectHeight = (bottom - top + 1) / height;
        // 专业全图深度没有独立人物蒙版，不能把整张图误报为人物框。
        if(subjectWidth > .96 && subjectHeight > .96) return {};
        return {
            target_subject_box:{
                left:Number((left / width).toFixed(4)),
                top:Number((top / height).toFixed(4)),
                width:Number(subjectWidth.toFixed(4)),
                height:Number(subjectHeight.toFixed(4)),
            },
        };
    }

    function renderAdjustedDepth(image, controls, canvas, maxSize=1200){
        const scale = Math.min(1,maxSize / Math.max(image.naturalWidth || image.width,image.naturalHeight || image.height));
        const width = Math.max(1,Math.round((image.naturalWidth || image.width) * scale));
        const height = Math.max(1,Math.round((image.naturalHeight || image.height) * scale));
        const work = document.createElement('canvas'); work.width=width; work.height=height;
        const context=work.getContext('2d',{willReadFrequently:true}); context.drawImage(image,0,0,width,height);
        const pixels=context.getImageData(0,0,width,height); const data=pixels.data;
        const lut=new Uint8ClampedArray(256);
        const far=controls.farPoint/100, near=controls.nearPoint/100, gamma=Math.pow(2,-controls.midtone/50);
        for(let index=0;index<256;index++){
            let value=(index/255-far)/Math.max(.05,near-far);
            value=Math.max(0,Math.min(1,value)); value=Math.pow(value,gamma);
            value=(value-.5)*(controls.contrast/100)+.5+controls.brightness/100;
            value=Math.max(0,Math.min(1,value)); if(controls.invert) value=1-value;
            lut[index]=Math.round(value*255);
        }
        for(let index=0;index<data.length;index+=4){
            const gray=Math.round((data[index]+data[index+1]+data[index+2])/3);
            data[index]=data[index+1]=data[index+2]=lut[gray];
        }
        context.putImageData(pixels,0,0); canvas.width=width; canvas.height=height;
        const output=canvas.getContext('2d'); output.save();
        output.fillStyle=controls.invert?'#fff':'#000'; output.fillRect(0,0,width,height);
        if(controls.smooth>0) output.filter=`blur(${Math.max(.2,controls.smooth*width/1000).toFixed(2)}px)`;
        output.drawImage(work,0,0); output.restore();
    }

    function canvasBlob(canvas){ return new Promise((resolve,reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('深度图参数合成失败')),'image/png')); }
    function depthControlsAreDefault(controls){ return Object.keys(DEFAULT_DEPTH_CONTROLS).every(key => controls[key] === DEFAULT_DEPTH_CONTROLS[key]); }

    async function openDepthAdjuster(group, trigger){
        if(!group?.baseControlMap?.url || !group.inputs.pose_reference?.url) return showToast('深度图尚未准备完成',true);
        state.depthDialog?.remove();
        const overlay=document.createElement('div'); overlay.className='ec-depth-adjust-overlay';
        overlay.innerHTML=`<section class="ec-depth-adjust-dialog" role="dialog" aria-modal="true" aria-labelledby="ecDepthAdjustTitle">
            <header><div><span>DEPTH MAP</span><h2 id="ecDepthAdjustTitle">调整深度图</h2><p>调整只处理已提取的深度图，不会重新运行模型。</p></div><button type="button" data-depth-close aria-label="关闭">×</button></header>
            <div class="ec-depth-adjust-body"><div class="ec-depth-adjust-previews"><figure><figcaption>目标图片</figcaption><img src="${escapeHtml(group.inputs.pose_reference.url)}" alt="目标图片"></figure><figure><figcaption>实时深度图</figcaption><canvas data-depth-preview></canvas></figure></div>
            <aside><label>远景 <output data-depth-value="farPoint"></output><input type="range" min="0" max="99" data-depth-field="farPoint"></label><label>近景 <output data-depth-value="nearPoint"></output><input type="range" min="1" max="100" data-depth-field="nearPoint"></label><label>中间层次 <output data-depth-value="midtone"></output><input type="range" min="-100" max="100" data-depth-field="midtone"></label><label>对比度 <output data-depth-value="contrast"></output><input type="range" min="0" max="300" data-depth-field="contrast"></label><label>亮度 <output data-depth-value="brightness"></output><input type="range" min="-100" max="100" data-depth-field="brightness"></label><label>平滑 <output data-depth-value="smooth"></output><input type="range" min="0" max="50" data-depth-field="smooth"></label><label class="ec-depth-invert"><input type="checkbox" data-depth-field="invert">反转深度</label></aside></div>
            <footer><span data-depth-status>实时预览已就绪</span><div><button type="button" data-depth-reset>恢复默认</button><button type="button" class="primary" data-depth-save>应用并完成</button></div></footer></section>`;
        document.body.appendChild(overlay); state.depthDialog=overlay;
        const controls=normalizeDepthControls(group.depthControls); const canvas=overlay.querySelector('[data-depth-preview]');
        let image;
        const sync=()=>{ overlay.querySelectorAll('[data-depth-field]').forEach(input=>{const key=input.dataset.depthField; input.type==='checkbox' ? input.checked=controls[key] : input.value=controls[key];}); overlay.querySelectorAll('[data-depth-value]').forEach(output=>output.textContent=controls[output.dataset.depthValue]); if(image) renderAdjustedDepth(image,controls,canvas); };
        const close=()=>{
            if(state.depthDialog !== overlay) return;
            state.depthDialog=null;
            const animation=window.EcommerceMotion.animate(overlay,[{opacity:1},{opacity:0}],{duration:160});
            if(animation) animation.finished.then(()=>overlay.remove()).catch(()=>overlay.remove());
            else overlay.remove();
            trigger?.focus?.();
        };
        overlay.querySelectorAll('[data-depth-field]').forEach(input=>input.addEventListener(input.type==='checkbox'?'change':'input',()=>{const key=input.dataset.depthField; controls[key]=input.type==='checkbox'?input.checked:Number(input.value); Object.assign(controls,normalizeDepthControls(controls)); sync();}));
        overlay.querySelector('[data-depth-reset]').addEventListener('click',()=>{Object.assign(controls,DEFAULT_DEPTH_CONTROLS); sync();});
        overlay.querySelector('[data-depth-save]').addEventListener('click',async()=>{const button=overlay.querySelector('[data-depth-save]'); const status=overlay.querySelector('[data-depth-status]'); button.disabled=true; status.textContent='正在保存深度图…'; try { let adjusted=group.baseControlMap; if(!depthControlsAreDefault(controls)){const fullCanvas=document.createElement('canvas'); renderAdjustedDepth(image,controls,fullCanvas,Number.POSITIVE_INFINITY); adjusted=await uploadBlob(await canvasBlob(fullCanvas),`batch-outfit-depth-adjusted-${Date.now()}.png`);} group.controlMap=adjusted; group.depthControls=normalizeDepthControls(controls); group.updatedAt=Date.now(); persist(); render(); close(); showToast('深度图参数已应用'); } catch(error){status.textContent=error.message||'深度图保存失败'; button.disabled=false;} });
        overlay.querySelectorAll('[data-depth-close]').forEach(button=>button.addEventListener('click',close)); overlay.addEventListener('click',event=>{if(event.target===overlay) close();});
        try { image=await loadImage(group.baseControlMap.url); sync(); overlay.querySelector('[data-depth-close]').focus(); }
        catch(error) { close(); throw error; }
    }

    function resolveGenerationRoute(group){
        const studio = api();
        const models = studio?.state?.capabilities?.models || [];
        const referenceCount = 3 + (group.inputs.model_subject?.url ? 1 : 0) + (group.inputs.scene?.url ? 1 : 0)
            + (inputImages(group, 'target_image').some(image => group.fabricDetails?.[image.url]?.url) ? 1 : 0);
        const supports = item => Number(item.max_reference_images || 0) >= referenceCount;
        let route = studio.state.model
            ? models.find(item => item.provider_id === studio.state.providerId && item.model === studio.state.model && supports(item))
            : null;
        const preferred = studio.state.capabilities?.routes?.standard;
        if(!route && preferred && (!studio.state.providerId || preferred.provider_id === studio.state.providerId)) {
            route = models.find(item => item.provider_id === preferred.provider_id && item.model === preferred.model && supports(item));
        }
        if(!route && studio.state.providerId) route = models.find(item => item.provider_id === studio.state.providerId && supports(item));
        if(!route) route = models.find(supports);
        if(!route) throw new Error(`当前没有支持 ${referenceCount} 张参考图的已配置模型`);
        return route;
    }

    function appendTaskResult(group, task){
        const result = task?.result || {};
        const images = Array.isArray(result.images) ? result.images : [];
        const workIds = Array.isArray(result.work_ids) ? result.work_ids : [];
        const archives = Array.isArray(result.batch_outfit_archive) ? result.batch_outfit_archive : [];
        const existing = new Set(group.works.map(work => work.url));
        images.forEach((url, index) => {
            if(!url || existing.has(url)) return;
            const archive = archives.find(item => item.source_url === url) || archives[index] || {};
            group.works.push(cleanWork({
                url,
                name:archive.name || `batch-outfit-${group.works.length + 1}.png`,
                workId:workIds[index] || '',
                archivePath:archive.relative_path || '',
                archivedPath:archive.path || '',
                createdAt:Date.now(),
            }));
            existing.add(url);
        });
        if(result.batch_outfit_save_error) group.error = `图片已生成，但按款号归档失败：${result.batch_outfit_save_error}`;
        if(result.fabric_enhancement?.some(item=>item.status === 'skipped')) group.error = [group.error,'部分图片未能可靠增强面料，已保留原生成图。'].filter(Boolean).join('；');
    }

    function refreshRunStatus(group){
        const ids = Array.isArray(group.runTaskIds) ? group.runTaskIds : [];
        const statuses = ids.map(id => String(group.taskStatuses?.[id] || 'queued'));
        if(!statuses.length) return;
        if(statuses.some(status => ACTIVE_STATUSES.has(status))) group.status = 'running';
        else if(statuses.some(status => status === 'succeeded')) group.status = 'succeeded';
        else if(statuses.every(status => ['failed','interrupted','cancelled'].includes(status))) group.status = 'failed';
        else group.status = statuses[statuses.length - 1] || group.status;
    }

    function removePendingWork(group, pendingId){
        group.pendingWorks = group.pendingWorks.filter(item => item.id !== pendingId);
        if(group.id === state.selectedGroupId) {
            const count = displayWorkCount(group);
            state.selectedImageIndex = count ? Math.min(state.selectedImageIndex, count - 1) : 0;
        }
    }

    async function pollTask(group, taskId, pendingId=''){
        if(state.pollers.has(taskId)) return state.pollers.get(taskId);
        const promise = (async () => {
            try {
                while(true) {
                    const task = await fetchJson(`/api/canvas-image-tasks/${encodeURIComponent(taskId)}`, {cache:'no-store'});
                    const taskStatus = String(task.status || 'running');
                    group.taskStatuses[taskId] = taskStatus;
                    refreshRunStatus(group);
                    group.updatedAt = Date.now();
                    const pending = group.pendingWorks.find(item => item.id === pendingId || item.taskId === taskId);
                    if(pending) pending.status = taskStatus;
                    if(!ACTIVE_STATUSES.has(taskStatus)) {
                        if(taskStatus === 'succeeded') appendTaskResult(group, task);
                        else group.error = [group.error, String(task.error || '批量换款生成失败')].filter(Boolean).join('；');
                        if(pending) removePendingWork(group, pending.id);
                        refreshRunStatus(group);
                        persist();
                        render();
                        return task;
                    }
                    render();
                    await sleep(1500);
                }
            } catch(error) {
                group.taskStatuses[taskId] = 'interrupted';
                group.error = [group.error, error.message || '任务状态读取失败'].filter(Boolean).join('；');
                const pending = group.pendingWorks.find(item => item.id === pendingId || item.taskId === taskId);
                if(pending) removePendingWork(group, pending.id);
                refreshRunStatus(group);
                persist();
                render();
                throw error;
            } finally {
                state.pollers.delete(taskId);
            }
        })();
        state.pollers.set(taskId, promise);
        return promise;
    }

    async function runGroup(groupId){
        const group = groupById(groupId);
        if(!group || ['uploading','preparing'].includes(group.status)) return;
        const targetImages = inputImages(group, 'target_image');
        if(!group.inputs.pose_reference?.url || !targetImages.length) {
            group.error = '目标图和服装参考为必填项';
            render();
            return;
        }
        showError('');
        group.error = '';
        const pendingWorks = targetImages.map((_, index) => cleanPendingWork({
            id:`pending_${Date.now()}_${index}_${Math.random().toString(36).slice(2,8)}`,
            targetIndex:index,
            status:'queued',
        }, index));
        group.pendingWorks.push(...pendingWorks);
        if(group.id === state.selectedGroupId) state.selectedImageIndex = displayWorkCount(group) - 1;
        group.status = 'queued';
        group.updatedAt = Date.now();
        persist();
        render();
        try {
            const controlMap = await ensureControlMap(group);
            let compositionContract = {};
            try {
                compositionContract = await targetCompositionContract(group);
            } catch(error) {
                console.warn('无法从目标深度图读取构图主体框，将使用目标图的视觉构图约束。', error);
            }
            const route = resolveGenerationRoute(group);
            const studioState = api().state;
            const ratio = ['source','1:1','16:9','9:16','4:3','3:4','4:5'].includes(studioState.aspectRatio) ? studioState.aspectRatio : 'source';
            const resolution = ['1k','2k','4k'].includes(studioState.resolution) ? studioState.resolution : '2k';
            const quality = ['low','medium','high'].includes(studioState.quality) ? studioState.quality : 'high';
            const policyInputs = {mode:'depth', modelSubject:group.inputs.model_subject || null, scene:group.inputs.scene || null};
            group.updatedAt = Date.now();
            persist();
            render();
            const submissions = targetImages.map(async (targetImage, index) => {
                const pending = pendingWorks[index];
                const payload = {
                    mode:'depth',
                    inputs:{
                        pose_reference:group.inputs.pose_reference,
                        control_map:controlMap,
                        target_image:targetImage,
                        fabric_detail:group.fabricDetails?.[targetImage.url] || null,
                        model_subject:group.inputs.model_subject || null,
                        scene:group.inputs.scene || null,
                    },
                    user_instruction:group.instruction || '',
                    instruction_mentions:group.instructionMentions || [],
                    generation:{provider_id:route.provider_id, model:route.model, resolution, aspect_ratio:ratio, quality, count:1},
                    prompt_policy:global.PoseReplicateSettings.sharedPromptPolicy(policyInputs),
                    control_signature:`batch-outfit-depth|${group.controlSettingsSignature}|${group.inputs.pose_reference.url}`,
                    composition_contract:compositionContract,
                    batch_outfit:{group_id:group.id, style_name:group.styleName},
                };
                try {
                    const task = await fetchJson('/api/canvas/pose-replicate-tasks', {
                        method:'POST',
                        headers:{'Content-Type':'application/json'},
                        body:JSON.stringify(payload),
                    });
                    const taskId = String(task.task_id || '');
                    if(!taskId) throw new Error('一键复刻任务没有返回任务 ID');
                    group.currentTaskId = taskId;
                    group.taskIds.push(taskId);
                    group.taskIds = group.taskIds.slice(-200);
                    group.runTaskIds.push(taskId);
                    group.runTaskIds = group.runTaskIds.slice(-200);
                    group.taskStatuses[taskId] = String(task.status || 'queued');
                    if(pending) {
                        pending.taskId = taskId;
                        pending.status = group.taskStatuses[taskId];
                    }
                    refreshRunStatus(group);
                    persist();
                    render();
                    return pollTask(group, taskId, pending?.id || '');
                } catch(error) {
                    group.error = [group.error, `服装参考 ${index + 1}：${error.message || '任务创建失败'}`].filter(Boolean).join('；');
                    if(pending) removePendingWork(group, pending.id);
                    persist();
                    render();
                    throw error;
                }
            });
            const results = await Promise.allSettled(submissions);
            group.pendingWorks = group.pendingWorks.filter(item => item.taskId && ACTIVE_STATUSES.has(String(group.taskStatuses[item.taskId] || item.status)));
            refreshRunStatus(group);
            if(!group.runTaskIds.length) group.status = 'failed';
            else if(results.some(result => result.status === 'rejected') && group.status === 'succeeded') {
                group.error = group.error || '部分服装参考生成失败';
            }
            persist();
            render();
        } catch(error) {
            pendingWorks.forEach(pending => removePendingWork(group, pending.id));
            refreshRunStatus(group);
            if(!group.runTaskIds.length) group.status = 'failed';
            group.error = error.message || '批量换款生成失败';
            persist();
            render();
        }
    }

    async function runAll(){
        const runnable = state.groups.filter(group => hasRequiredInputs(group) && !['uploading','preparing'].includes(group.status));
        if(!runnable.length) {
            showError('请先为至少一组补齐目标图和服装参考');
            return;
        }
        showError('');
        await Promise.allSettled(runnable.map(group => runGroup(group.id)));
    }

    function resumePendingTasks(){
        state.groups.forEach(group => {
            const ids = group.runTaskIds?.length ? group.runTaskIds : [group.currentTaskId].filter(Boolean);
            ids.filter(id => ACTIVE_STATUSES.has(String(group.taskStatuses?.[id] || group.status))).forEach(id => pollTask(group, id).catch(() => {}));
        });
    }

    function resumeDepthMaps(){
        if(!isActive()) return;
        state.groups.filter(group => group.inputs.pose_reference?.url && (!group.controlMap?.url || group.controlSourceUrl !== group.inputs.pose_reference.url))
            .forEach(group => ensureControlMap(group).catch(() => {}));
    }

    async function downloadWorks(works){
        const items = works.map((work,index) => ({url:work.url, name:work.name || `batch-outfit-${index + 1}.png`}));
        if(!items.length) return;
        try {
            const result = items.length === 1
                ? await global.ShiyinQuickSave?.save?.(items[0])
                : await global.ShiyinQuickSave?.saveAll?.(items);
            if(result?.handled || result?.cancelled) return;
            for(const item of items){
                const link = document.createElement('a');
                link.href = `/api/download-output?url=${encodeURIComponent(item.url)}&name=${encodeURIComponent(item.name)}`;
                link.download = item.name;
                link.dataset.quickSaveBypass = '1';
                document.body.appendChild(link);
                link.click();
                link.remove();
            }
        } catch(error) {
            showToast(`下载失败：${error.message}`, true);
        }
    }

    async function deleteWorks(group, indexes){
        const selected = indexes.map(index => group.works[index]).filter(Boolean);
        if(!selected.length) return;
        if(!confirm(`确认永久删除“${group.styleName}”选中的 ${selected.length} 张图片？此操作会同时删除作品文件和款号归档副本。`)) return;
        try {
            await fetchJson('/api/ecommerce/batch-outfit/images', {
                method:'DELETE',
                headers:{'Content-Type':'application/json'},
                body:JSON.stringify({
                    work_ids:selected.map(work => work.workId).filter(Boolean),
                    archive_paths:selected.map(work => work.archivePath).filter(Boolean),
                }),
            });
            const remove = new Set(selected);
            group.works = group.works.filter(work => !remove.has(work));
            state.selectedImageIndex = Math.max(0, Math.min(state.selectedImageIndex, group.works.length - 1));
            group.updatedAt = Date.now();
            persist();
            render();
            showToast(`已删除 ${selected.length} 张批量换款图片`);
        } catch(error) {
            showToast(`删除失败：${error.message}`, true);
        }
    }

    function bindEvents(){
        const clearDropHighlight = () => el.groups?.querySelectorAll('.is-file-dragover').forEach(card => card.classList.remove('is-file-dragover'));
        const isFileDrag = event => Array.from(event.dataTransfer?.types || []).includes('Files')
            || Array.from(event.dataTransfer?.items || []).some(item => item.kind === 'file');
        const highlightDrop = event => {
            if(!isFileDrag(event)) return;
            const card = event.target.closest('[data-batch-upload]');
            if(!card) return;
            event.preventDefault();
            event.stopPropagation();
            clearDropHighlight();
            const group = groupById(card.closest('[data-batch-group]')?.dataset.batchGroup);
            const busy = !group || ACTIVE_STATUSES.has(group.status) || ['uploading','preparing'].includes(group.status);
            event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
            if(!busy) card.classList.add('is-file-dragover');
        };
        el.groups?.addEventListener('dragenter', highlightDrop);
        el.groups?.addEventListener('dragover', highlightDrop);
        el.groups?.addEventListener('dragleave', event => {
            const card = event.target.closest('[data-batch-upload]');
            if(card && !card.contains(event.relatedTarget)) card.classList.remove('is-file-dragover');
        });
        el.groups?.addEventListener('drop', event => {
            clearDropHighlight();
            const card = event.target.closest('[data-batch-upload]');
            if(!card || !isFileDrag(event)) return;
            event.preventDefault();
            event.stopPropagation();
            let files = Array.from(event.dataTransfer.files || []);
            if(!files.length) files = Array.from(event.dataTransfer.items || []).filter(item => item.kind === 'file').map(item => item.getAsFile()).filter(Boolean);
            const images = files.filter(file => file.type.startsWith('image/'));
            if(!images.length) { showToast('请拖入图片文件', true); return; }
            handleFileSelection(images, {groupId:card.closest('[data-batch-group]')?.dataset.batchGroup, role:card.dataset.batchUpload});
        });
        window.addEventListener('dragend', clearDropHighlight, true);
        window.addEventListener('drop', clearDropHighlight, true);
        el.add?.addEventListener('click', openAddDialog);
        el.runAll?.addEventListener('click', runAll);
        el.clearInputs?.addEventListener('click', clearInputs);
        el.form?.addEventListener('submit', submitAddDialog);
        el.dialog?.querySelectorAll('[value="cancel"]').forEach(button => button.addEventListener('click', event => {
            event.preventDefault();
            window.EcommerceMotion.closeDialog(el.dialog);
        }));
        el.fileInput?.addEventListener('change', event => {
            const files = Array.from(event.target.files || []);
            event.target.value = '';
            if(files.length) handleFileSelection(files);
        });
        el.gridRatio?.addEventListener('change', () => {
            state.gridRatio = GRID_RATIOS.includes(el.gridRatio.value) ? el.gridRatio.value : '16:9';
            applyGridRatio();
            persist();
        });
        el.groups?.addEventListener('click', event => {
            if(event.target.closest('.pre-wrap,.ec-batch-prompt')) return;
            if(event.target.closest('[data-batch-empty-add]')) { openAddDialog(); return; }
            const article = event.target.closest('[data-batch-group]');
            if(!article) return;
            const groupId = article.dataset.batchGroup;
            const assets = event.target.closest('[data-batch-assets]');
            if(assets) { chooseLibraryAsset(groupId, assets.dataset.batchAssets); return; }
            const adjustDepth = event.target.closest('[data-batch-adjust-depth]');
            if(adjustDepth) { event.preventDefault(); event.stopPropagation(); openDepthAdjuster(groupById(groupId),adjustDepth).catch(error=>showToast(error.message||'深度图调整失败',true)); return; }
            const removeInputButton = event.target.closest('[data-batch-remove-input]');
            if(removeInputButton) { event.preventDefault(); event.stopPropagation(); removeInput(groupId, removeInputButton.dataset.batchRemoveInput, Number(removeInputButton.dataset.batchRemoveIndex || 0)); return; }
            const stepButton = event.target.closest('[data-batch-input-step]');
            if(stepButton) { event.preventDefault(); event.stopPropagation(); stepInput(groupId, stepButton.dataset.batchInputRole, Number(stepButton.dataset.batchInputStep || 0)); return; }
            const upload = event.target.closest('[data-batch-upload]');
            if(upload) { event.preventDefault(); event.stopPropagation(); chooseUpload(groupId, upload.dataset.batchUpload); return; }
            const clear = event.target.closest('[data-batch-clear-inputs]');
            if(clear) { event.preventDefault(); event.stopPropagation(); clearGroupInputs(clear.dataset.batchClearInputs); return; }
            const run = event.target.closest('[data-batch-run]');
            if(run) { event.preventDefault(); event.stopPropagation(); runGroup(run.dataset.batchRun); return; }
            const remove = event.target.closest('[data-batch-remove-group]');
            if(remove) { event.preventDefault(); event.stopPropagation(); removeGroup(remove.dataset.batchRemoveGroup); return; }
            selectGroup(groupId);
        });
        el.groups?.addEventListener('focusin',event=>{
            if(!event.target.closest('.pre-wrap')) return;
            const groupId=event.target.closest('[data-batch-group]')?.dataset.batchGroup;
            if(groupId && groupId!==state.selectedGroupId){state.selectedGroupId=groupId;persist();renderWorks();el.groups.querySelectorAll('[data-batch-group]').forEach(article=>article.classList.toggle('is-selected',article.dataset.batchGroup===groupId));}
        });
        el.groups?.addEventListener('keydown', event => {
            const article = event.target.closest('[data-batch-group]');
            if(article && event.target === article && (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault();
                selectGroup(article.dataset.batchGroup);
            }
        });
        el.works?.addEventListener('click', event => {
            const group = selectedGroup();
            if(!group) return;
            const thumb = event.target.closest('[data-batch-work-index]');
            if(thumb) { selectWorkIndex(Number(thumb.dataset.batchWorkIndex || 0)); return; }
            const step = event.target.closest('[data-batch-work-step]');
            if(step) { stepWork(Number(step.dataset.batchWorkStep || 0)); return; }
            if(event.target.closest('[data-batch-work-preview]')) { openWorkPreview(); return; }
            if(event.target.closest('[data-batch-download-selected]')) { const work = currentWork(group); if(work) downloadWorks([work]); return; }
            if(event.target.closest('[data-batch-download-all]')) { downloadWorks(group.works); return; }
            if(event.target.closest('[data-batch-delete-selected]')) { deleteWorks(group, [state.selectedImageIndex]); return; }
            if(event.target.closest('[data-batch-delete-all]')) { deleteWorks(group, group.works.map((_,index) => index)); }
        });
        el.works?.addEventListener('pointerover', event => {
            if(event.target.closest('[data-batch-work-stage]')) state.workStageHovered = true;
        });
        el.works?.addEventListener('pointerout', event => {
            const stage = event.target.closest('[data-batch-work-stage]');
            if(stage && !stage.contains(event.relatedTarget)) state.workStageHovered = false;
        });
        el.preview?.addEventListener('click', event => {
            if(event.target === el.preview) { closeWorkPreview(); return; }
            const step = event.target.closest('[data-batch-preview-step]');
            if(step) stepWork(Number(step.dataset.batchPreviewStep || 0));
        });
        el.preview?.addEventListener('close', () => {
            resetPreviewView();
            if(state.initialized && isActive()) renderWorks();
        });
        el.previewStage?.addEventListener('pointerdown', beginPreviewInteraction);
        el.previewStage?.addEventListener('pointermove', movePreviewInteraction);
        el.previewStage?.addEventListener('pointerup', endPreviewInteraction);
        el.previewStage?.addEventListener('pointercancel', endPreviewInteraction);
        el.previewStage?.addEventListener('wheel', event => {
            if(!previewIsOpen() || event.target.closest('button')) return;
            event.preventDefault();
            setPreviewZoom(state.previewScale + (event.deltaY < 0 ? .25 : -.25));
        }, {passive:false});
        el.previewStage?.addEventListener('dblclick', event => {
            if(!event.target.closest('button')) resetPreviewView();
        });
        el.previewImage?.addEventListener('load', applyPreviewView);
        el.previewTargetImage?.addEventListener('load', applyPreviewView);
        el.previewCompareHandle?.addEventListener('keydown', event => {
            const steps = {ArrowLeft:-2, ArrowDown:-2, ArrowRight:2, ArrowUp:2};
            if(event.key in steps) { event.preventDefault(); setPreviewDivider(state.previewDivider + steps[event.key]); }
            if(event.key === 'Home') { event.preventDefault(); setPreviewDivider(0); }
            if(event.key === 'End') { event.preventDefault(); setPreviewDivider(100); }
        });
        el.previewZoomOut?.addEventListener('click', () => setPreviewZoom(state.previewScale - .25));
        el.previewZoomIn?.addEventListener('click', () => setPreviewZoom(state.previewScale + .25));
        el.previewZoomReset?.addEventListener('click', resetPreviewView);
        el.closePreview?.addEventListener('click', closeWorkPreview);
        document.addEventListener('keydown', event => {
            if(!isActive()) return;
            if(event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            if(!['ArrowLeft','ArrowRight'].includes(event.key)) return;
            if(event.target?.matches?.('input,textarea,select,[contenteditable="true"]')) return;
            const workStage = el.works?.querySelector('[data-batch-work-stage]');
            if(!previewIsOpen() && !state.workStageHovered && !workStage?.matches?.(':hover') && document.activeElement !== workStage) return;
            const group = selectedGroup();
            if(!group?.works.length) return;
            event.preventDefault();
            stepWork(event.key === 'ArrowLeft' ? -1 : 1);
        });
        global.addEventListener('pose-replicate-templates-changed', renderPromptStatus);
    }

    function init(){
        Object.assign(el, {
            control:document.getElementById('batchOutfitControl'),
            groups:document.getElementById('batchOutfitGroups'),
            works:document.getElementById('batchOutfitWorks'),
            error:document.getElementById('batchOutfitError'),
            promptStatus:document.getElementById('batchOutfitPromptStatus'),
            clearInputs:document.getElementById('clearBatchOutfitInputs'),
            add:document.getElementById('addBatchOutfit'),
            runAll:document.getElementById('runAllBatchOutfit'),
            dialog:document.getElementById('batchOutfitDialog'),
            form:document.getElementById('batchOutfitForm'),
            styleName:document.getElementById('batchOutfitStyleName'),
            dialogError:document.getElementById('batchOutfitDialogError'),
            fileInput:document.getElementById('batchOutfitFileInput'),
            gridRatio:document.getElementById('batchOutfitGridRatio'),
            preview:document.getElementById('batchOutfitPreview'),
            previewStage:document.getElementById('batchOutfitPreviewStage'),
            previewMedia:document.getElementById('batchOutfitPreviewMedia'),
            previewTargetImage:document.getElementById('batchOutfitPreviewTargetImage'),
            previewCompareHandle:document.getElementById('batchOutfitPreviewCompareHandle'),
            previewImage:document.getElementById('batchOutfitPreviewImage'),
            previewTitle:document.getElementById('batchOutfitPreviewTitle'),
            previewCount:document.getElementById('batchOutfitPreviewCount'),
            previewZoomOut:document.getElementById('batchOutfitPreviewZoomOut'),
            previewZoomReset:document.getElementById('batchOutfitPreviewZoomReset'),
            previewZoomIn:document.getElementById('batchOutfitPreviewZoomIn'),
            closePreview:document.getElementById('closeBatchOutfitPreview'),
        });
        state.initialized = true;
        bindEvents();
        hydrate(api()?.state?.batchOutfit || {});
        render();
        resumeDepthMaps();
    }

    function activate(){
        applyGridRatio();
        render();
        resumeDepthMaps();
    }

    global.EcommerceBatchOutfit = {init, activate, render, hydrate, snapshot, runGroup, clearInputs, clearGroupInputs};
    document.addEventListener('DOMContentLoaded', init, {once:true});
})(window);
