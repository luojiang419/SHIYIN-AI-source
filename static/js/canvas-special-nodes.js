(function(){
    'use strict';

    const DEFAULT_PANORAMA_PROMPT = '生成一个完整球面 720° 全景 VR 场景，使用标准 2:1 等距柱状投影，水平左右边缘像素级无缝衔接，上下极点自然连续，无接缝、无重复主体、无文字水印；空间结构真实、尺度统一、光照方向一致，封闭场景保留合理出入口。';
    const DEFAULT_RELIGHT_PROMPT = '只重塑原图的光照、阴影、色温和氛围，严格保持主体身份、五官、姿势、服装、材质、构图、机位、背景结构、文字与标志不变，不新增或删除任何物体。';
    const DEFAULT_ANGLE_PROMPT = 'Image 1 is one frozen physical 3D scene. Re-render that same world from the requested camera; change camera extrinsics only.';
    const DEFAULT_POSE_REPLICATE_PROMPT = [
        'POSE REPLICATION TASK: Transfer the exact body pose from the action reference to the person in the target image.',
        '',
        'REFERENCE ORDER:',
        '- Image 1: DWPose skeleton extracted from the action reference. Use it as the precise joint-position constraint.',
        '- Image 2: Original action reference. Use it to understand body orientation, hand gestures and occlusion.',
        '- Image 3: Target image. Preserve this person and this scene.',
        '',
        'REQUIREMENTS:',
        '1. Rebuild the target person with the exact pose from Images 1 and 2: head angle, gaze, shoulders, elbows, wrists, fingers, torso, hips, knees and feet.',
        '2. Preserve the target identity, face, hairstyle, body type, clothing, accessories, shoes, background, camera, lighting and image style.',
        '3. Do not copy the source person identity, clothing or background.',
        '4. Keep anatomical left/right semantics; never mirror the pose.',
        '5. Produce a photorealistic result with natural anatomy, correct limb connections and no extra fingers or limbs.'
    ].join('\n');
    const DWPOSE_MODEL_WAIT_TIMEOUT_MS = 15 * 60 * 1000;
    const PERSON_DEPTH_ACTIVE_STATES = new Set(['checking','downloading','verifying','installing','smoke']);
    const POSE_REPLICATE_INPUT_ROLES = ['pose-reference','target-image','model-subject','scene','fabric-detail','pattern-detail'];
    const POSE_REPLICATE_TARGET_MAX = 20;
    const POSE_REPLICATE_ROLE_LABELS = {
        'pose-reference':'目标图片',
        'target-image':'服装参考',
        'fabric-detail':'面料细节',
        'pattern-detail':'版型细节',
        'model-subject':'模特主体',
        'scene':'场景'
    };
    const DEFAULT_DEPTH_MAP_CONTROLS = Object.freeze({
        farPoint:0,
        nearPoint:100,
        midtone:0,
        contrast:100,
        brightness:0,
        smooth:0,
        invert:false
    });
    const DEFAULT_DEPTH_VIDEO_CONTROLS = Object.freeze({brightness:100, contrast:100, gamma:100, blur:0, invert:false});
    const DEPTH_MAP_CONTROL_PRESETS = Object.freeze({
        standard:{label:'标准', values:{...DEFAULT_DEPTH_MAP_CONTROLS}},
        portrait:{label:'人像增强', values:{farPoint:5, nearPoint:94, midtone:10, contrast:112, brightness:0, smooth:1, invert:false}},
        soft:{label:'柔和过渡', values:{farPoint:0, nearPoint:100, midtone:8, contrast:88, brightness:2, smooth:4, invert:false}},
        strong:{label:'强层次', values:{farPoint:10, nearPoint:90, midtone:-4, contrast:132, brightness:-2, smooth:0, invert:false}}
    });
    const panoramaStates = new WeakMap();
    const poseTasks = new Map();
    const depthMapControlStates = new WeakMap();
    const depthVideoTasks = new Map();
    const personDepthBindings = new Map();
    let activeDepthMapDialog = null;
    let activeDepthVideoDialog = null;
    let activeDepthVideoCompare = null;
    let depthMapSettings = {mode:'professional', controls:{...DEFAULT_DEPTH_MAP_CONTROLS}};
    let depthMapSettingsPromise = null;
    let depthMapSettingsLoaded = false;
    let personDepthStatus = {state:'loading', ready:false, install_available:false, progress:0, message:'正在检查高精度人物深度组件'};
    let professionalDepthStatus = {state:'loading', ready:false, progress:0, message:'正在检查完整画面深度模型'};
    let professionalDepthStatusPromise = null;
    let professionalDepthUpdatedAt = 0;
    let professionalDepthPollTimer = 0;
    let personDepthStatusPromise = null;
    let personDepthInstallPromise = null;
    let personDepthAutoInstallAttempted = false;
    let personDepthPollTimer = 0;
    let personDepthUpdatedAt = 0;

    function esc(value){
        return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
    }
    function clamp(value, min, max){ return Math.max(min, Math.min(max, Number(value) || 0)); }
    function normalizeDepthVideoControls(nodeOrValues){
        const source = nodeOrValues?.depthVideoControls || nodeOrValues || {};
        const controls = {
            brightness:Math.round(clamp(Number.isFinite(Number(source.brightness)) ? source.brightness : 100, 20, 220)),
            contrast:Math.round(clamp(Number.isFinite(Number(source.contrast)) ? source.contrast : 100, 20, 300)),
            gamma:Math.round(clamp(Number.isFinite(Number(source.gamma)) ? source.gamma : 100, 25, 300)),
            blur:Math.round(clamp(Number.isFinite(Number(source.blur)) ? source.blur : 0, 0, 12)),
            invert:Boolean(source.invert)
        };
        if(nodeOrValues?.depthVideoControls) nodeOrValues.depthVideoControls = controls;
        return controls;
    }
    function depthVideoCssFilter(values){
        const c = normalizeDepthVideoControls(values);
        return `brightness(${Math.round(c.brightness * 100 / c.gamma)}%) contrast(${c.contrast}%) ${c.invert ? 'invert(1) ' : ''}blur(${c.blur}px)`;
    }
    function nameFromUrl(url, fallback='image.png'){
        try {
            const pathname = new URL(String(url || ''), location.href).pathname;
            return decodeURIComponent(pathname.split('/').pop() || fallback);
        } catch(_) { return fallback; }
    }
    function sourceSignature(item){
        if(!item?.url) return '';
        return `${item.url}|${item.name || ''}|${item.natural_w || ''}x${item.natural_h || ''}`;
    }
    function normalizeDepthMapControls(nodeOrValues){
        const hasValues = nodeOrValues && typeof nodeOrValues === 'object' && ['farPoint','nearPoint','midtone','contrast','brightness','smooth','invert'].some(key => key in nodeOrValues);
        const source = nodeOrValues?.depthMapControls && typeof nodeOrValues.depthMapControls === 'object'
            ? nodeOrValues.depthMapControls
            : hasValues ? nodeOrValues : depthMapSettings.controls;
        const controls = {
            farPoint:clamp(Number.isFinite(Number(source.farPoint)) ? source.farPoint : DEFAULT_DEPTH_MAP_CONTROLS.farPoint, 0, 99),
            nearPoint:clamp(Number.isFinite(Number(source.nearPoint)) ? source.nearPoint : DEFAULT_DEPTH_MAP_CONTROLS.nearPoint, 1, 100),
            midtone:clamp(Number.isFinite(Number(source.midtone)) ? source.midtone : DEFAULT_DEPTH_MAP_CONTROLS.midtone, -100, 100),
            contrast:clamp(Number.isFinite(Number(source.contrast)) ? source.contrast : DEFAULT_DEPTH_MAP_CONTROLS.contrast, 0, 300),
            brightness:clamp(Number.isFinite(Number(source.brightness)) ? source.brightness : DEFAULT_DEPTH_MAP_CONTROLS.brightness, -100, 100),
            smooth:clamp(Number.isFinite(Number(source.smooth)) ? source.smooth : DEFAULT_DEPTH_MAP_CONTROLS.smooth, 0, 50),
            invert:Boolean(source.invert)
        };
        if(controls.nearPoint <= controls.farPoint) controls.nearPoint = Math.min(100, controls.farPoint + 1);
        if(controls.nearPoint <= controls.farPoint) controls.farPoint = Math.max(0, controls.nearPoint - 1);
        Object.keys(controls).forEach(key => {
            if(key !== 'invert') controls[key] = Math.round(Number(controls[key]));
        });
        if(nodeOrValues?.depthMapControls) nodeOrValues.depthMapControls = controls;
        return controls;
    }
    function setDepthMapControls(node, patch, changedField=''){
        const next = normalizeDepthMapControls({...normalizeDepthMapControls(node), ...(patch || {})});
        if(changedField === 'farPoint' && next.farPoint >= next.nearPoint) next.nearPoint = Math.min(100, next.farPoint + 1);
        if(changedField === 'nearPoint' && next.nearPoint <= next.farPoint) next.farPoint = Math.max(0, next.nearPoint - 1);
        node.depthMapControls = normalizeDepthMapControls(next);
        return node.depthMapControls;
    }
    function depthMapControlSignature(values){
        const controls = normalizeDepthMapControls(values);
        return [controls.farPoint, controls.nearPoint, controls.midtone, controls.contrast, controls.brightness, controls.smooth, controls.invert ? 1 : 0].join('|');
    }
    function depthMapControlsAreDefault(values){
        return depthMapControlSignature(values) === depthMapControlSignature(DEFAULT_DEPTH_MAP_CONTROLS);
    }
    function poseReplicateManualInputs(node){
        const source = node?.poseReplicateManualInputs && typeof node.poseReplicateManualInputs === 'object'
            ? node.poseReplicateManualInputs
            : {};
        const normalized = {};
        POSE_REPLICATE_INPUT_ROLES.forEach(role => {
            const item = source[role];
            if(role === 'target-image'){
                const items = (Array.isArray(item) ? item : item?.url ? [item] : [])
                    .filter(entry => entry?.url)
                    .slice(0, POSE_REPLICATE_TARGET_MAX)
                    .map(entry => ({...entry, url:String(entry.url), name:String(entry.name || nameFromUrl(entry.url)), kind:'image'}));
                if(items.length) normalized[role] = items;
                return;
            }
            if(item?.url) normalized[role] = {...item, url:String(item.url), name:String(item.name || nameFromUrl(item.url)), kind:'image'};
        });
        node.poseReplicateManualInputs = normalized;
        return normalized;
    }
    function poseReplicateManualInput(node, role){
        const value = poseReplicateManualInputs(node)[role];
        return Array.isArray(value) ? value[0] || null : value || null;
    }
    function poseReplicateManualInputList(node, role){
        const value = poseReplicateManualInputs(node)[role];
        return (Array.isArray(value) ? value : value?.url ? [value] : []).filter(item => item?.url);
    }
    async function responseError(response, fallback){
        const data = await response.clone().json().catch(() => null);
        return data?.detail || data?.error || await response.text().catch(() => '') || fallback;
    }
    async function uploadBlob(blob, filename){
        const form = new FormData();
        form.append('files', blob, filename || 'canvas-reference.png');
        const response = await fetch('/api/ai/upload', {method:'POST', body:form});
        if(!response.ok) throw new Error(await responseError(response, '参考图上传失败'));
        const data = await response.json();
        const file = data.files?.[0];
        if(!file?.url) throw new Error('上传接口没有返回图片');
        return {...file, kind:'image'};
    }
    async function uploadFile(file){
        if(!file) throw new Error('请选择图片');
        if(!String(file.type || '').startsWith('image/')) throw new Error('仅支持图片文件');
        return uploadBlob(file, file.name || 'panorama.png');
    }
    function panoramaSource(node, options){
        const upstream = options.getInputImage?.(node);
        if(upstream?.url) return upstream;
        if(node.panoramaSourceUrl) return {
            url:node.panoramaSourceUrl,
            name:node.panoramaSourceName || nameFromUrl(node.panoramaSourceUrl, 'panorama.png'),
            natural_w:node.panoramaSourceWidth || 0,
            natural_h:node.panoramaSourceHeight || 0,
            kind:'image'
        };
        return null;
    }
    function poseSource(node, options, inputRole=''){
        const upstream = options.getInputImage?.(node, inputRole);
        if(upstream?.url) return upstream;
        if(node.poseSourceUrl) return {
            url:node.poseSourceUrl,
            name:node.poseSourceName || nameFromUrl(node.poseSourceUrl, 'pose-source.png'),
            natural_w:node.poseSourceWidth || 0,
            natural_h:node.poseSourceHeight || 0,
            kind:'image'
        };
        return null;
    }
    function editSource(node, options, prefix){
        const upstream = options.getInputImage?.(node);
        if(upstream?.url) return upstream;
        const url = node[`${prefix}SourceUrl`];
        if(!url) return null;
        return {
            url,
            name:node[`${prefix}SourceName`] || nameFromUrl(url, `${prefix}-source.png`),
            natural_w:node[`${prefix}SourceWidth`] || 0,
            natural_h:node[`${prefix}SourceHeight`] || 0,
            kind:'image'
        };
    }
    function specialTitle(node){
        const type = node?.specialType || node?.type;
        if(type === 'dwpose') return '动作提取';
        if(type === 'depth-map' || type === 'depthMap') return '深度图';
        if(type === 'depth-video' || type === 'depthVideo') return '深度视频';
        if(type === 'pose-replicate' || type === 'poseReplicate') return '一键复刻';
        if(type === 'color-fidelity-fit' || type === 'colorFidelityFit') return '智能追色';
        if(type === 'relight') return '灯光重塑';
        if(type === 'angle') return '角度调整';
        return '720°取景器';
    }
    function outputItem(node){
        const item = Array.isArray(node?.images) ? node.images.find(img => img?.url) : null;
        if(item?.url) return item;
        if(node?.outputUrl) return {url:node.outputUrl, name:node.outputName || 'reference.png', kind:node.outputKind || 'image', natural_w:node.outputWidth || 0, natural_h:node.outputHeight || 0};
        return null;
    }
    function setOutputItem(node, file, options){
        const item = {...file, kind:file?.kind || 'image'};
        if(options.smart){
            node.images = [item];
            node.title = specialTitle(node);
        } else {
            node.outputUrl = item.url;
            node.outputName = item.name || 'reference.png';
            node.outputWidth = item.natural_w || 0;
            node.outputHeight = item.natural_h || 0;
            node.outputKind = item.kind;
        }
        options.onOutput?.(node, item);
    }
    function clearOutputItem(node, options){
        const hadOutput = Boolean(outputItem(node)?.url);
        if(options.smart) node.images = [];
        delete node.outputUrl;
        delete node.outputName;
        delete node.outputWidth;
        delete node.outputHeight;
        delete node.outputKind;
        delete node.specialGeneratedSourceSignature;
        delete node.specialGeneratedControlSignature;
        if(hadOutput) options.onOutput?.(node, null);
    }
    function normalizePanorama(node){
        if(!node.panoramaPrompt) node.panoramaPrompt = DEFAULT_PANORAMA_PROMPT;
        node.panoramaYaw = Number.isFinite(Number(node.panoramaYaw)) ? Number(node.panoramaYaw) : 0;
        node.panoramaPitch = clamp(Number.isFinite(Number(node.panoramaPitch)) ? node.panoramaPitch : 0, -85, 85);
        node.panoramaFov = clamp(Number.isFinite(Number(node.panoramaFov)) ? node.panoramaFov : 72, 35, 100);
        node.panoramaAspect = ['16:9','9:16','1:1','4:3','3:4','4:5'].includes(node.panoramaAspect) ? node.panoramaAspect : '16:9';
        node.mannequinX = clamp(Number.isFinite(Number(node.mannequinX)) ? node.mannequinX : 0.5, 0.04, 0.96);
        node.mannequinY = clamp(Number.isFinite(Number(node.mannequinY)) ? node.mannequinY : 0.68, 0.12, 0.96);
        node.mannequinScale = clamp(Number.isFinite(Number(node.mannequinScale)) ? node.mannequinScale : 0.32, 0.12, 0.7);
        node.panoramaResolution = ['1280x720','1024x1024','720x1280','1440x1080','1080x1440','1024x1280'].includes(node.panoramaResolution) ? node.panoramaResolution : '1280x720';
        return node;
    }
    function panoramaBodyHtml(node){
        normalizePanorama(node);
        const source = node.panoramaSourceUrl || '';
        const output = outputItem(node);
        return `<div class="special-node panorama-special" data-special-node="panorama">
            <input class="special-file-input" type="file" accept="image/*" data-special-file="panorama" hidden>
            <div class="special-stage-wrap" data-panorama-stage>
                <canvas class="special-panorama-canvas"></canvas>
                <canvas class="special-overlay-canvas"></canvas>
                <div class="special-empty ${source ? 'hidden' : ''}" data-panorama-empty><i data-lucide="scan-line"></i><strong>导入或连接 2:1 全景图</strong><span>拖动选角 · 滚轮变焦 · 点击放置人偶</span></div>
                <div class="special-angle-badge">水平 <b data-yaw-label>${Math.round(node.panoramaYaw)}°</b> · 俯仰 <b data-pitch-label>${Math.round(node.panoramaPitch)}°</b> · FOV <b data-fov-label>${Math.round(node.panoramaFov)}°</b></div>
            </div>
            <div class="special-toolbar">
                <button type="button" data-special-action="upload-panorama"><i data-lucide="upload"></i><span>导入全景</span></button>
                <button type="button" data-special-action="generate-panorama" ${node.panoramaGenerating ? 'disabled' : ''}><i data-lucide="${node.panoramaGenerating ? 'loader-2' : 'sparkles'}"></i><span>${node.panoramaGenerating ? '生成中' : '生成720°'}</span></button>
                <button type="button" data-special-action="toggle-mannequin" class="${node.mannequinEnabled ? 'active' : ''}"><i data-lucide="person-standing"></i><span>${node.mannequinEnabled ? '移除人偶' : '添加人偶'}</span></button>
                <button type="button" data-special-action="reset-view"><i data-lucide="rotate-ccw"></i><span>复位</span></button>
            </div>
            <div class="special-settings-grid">
                <label><span>画幅</span><select data-special-field="panoramaAspect"><option value="16:9" ${node.panoramaAspect === '16:9' ? 'selected' : ''}>16:9</option><option value="9:16" ${node.panoramaAspect === '9:16' ? 'selected' : ''}>9:16</option><option value="1:1" ${node.panoramaAspect === '1:1' ? 'selected' : ''}>1:1</option><option value="4:3" ${node.panoramaAspect === '4:3' ? 'selected' : ''}>4:3</option><option value="3:4" ${node.panoramaAspect === '3:4' ? 'selected' : ''}>3:4</option><option value="4:5" ${node.panoramaAspect === '4:5' ? 'selected' : ''}>4:5</option></select></label>
                <label><span>导出</span><select data-special-field="panoramaResolution"><option value="1280x720" ${node.panoramaResolution === '1280x720' ? 'selected' : ''}>1280×720</option><option value="1024x1024" ${node.panoramaResolution === '1024x1024' ? 'selected' : ''}>1024×1024</option><option value="720x1280" ${node.panoramaResolution === '720x1280' ? 'selected' : ''}>720×1280</option><option value="1440x1080" ${node.panoramaResolution === '1440x1080' ? 'selected' : ''}>1440×1080</option><option value="1080x1440" ${node.panoramaResolution === '1080x1440' ? 'selected' : ''}>1080×1440</option><option value="1024x1280" ${node.panoramaResolution === '1024x1280' ? 'selected' : ''}>1024×1280</option></select></label>
                <label class="special-range"><span>焦距</span><input type="range" min="35" max="100" step="1" value="${node.panoramaFov}" data-special-field="panoramaFov"></label>
                <label class="special-range ${node.mannequinEnabled ? '' : 'disabled'}"><span>人偶大小</span><input type="range" min="12" max="70" step="1" value="${Math.round(node.mannequinScale * 100)}" data-special-field="mannequinScale" ${node.mannequinEnabled ? '' : 'disabled'}></label>
            </div>
            <textarea class="special-prompt" data-special-field="panoramaPrompt" rows="2" placeholder="描述全景场景">${esc(node.panoramaPrompt)}</textarea>
            <div class="special-output-row">
                <span>${output?.url ? `位置参考图已就绪 · ${esc(output.name || 'reference.png')}` : '选择视角后导出，输出会作为下游位置参考图'}</span>
                <button type="button" class="special-primary" data-special-action="export-reference" ${node.panoramaExporting ? 'disabled' : ''}><i data-lucide="${node.panoramaExporting ? 'loader-2' : 'camera'}"></i><span>${node.panoramaExporting ? '合成中' : '导出参考图'}</span></button>
            </div>
        </div>`;
    }
    function poseBodyHtml(node){
        const output = outputItem(node);
        const status = node.poseStatus || (output?.url ? 'done' : 'idle');
        const label = status === 'running' ? (node.posePreparing || '正在提取身体、手部和面部关键点…') : status === 'failed' ? (node.poseError || '动作提取失败') : output?.url ? '骨架图已就绪，将自动传递给下游节点' : '连接或导入人物图片后自动提取骨架';
        return `<div class="special-node pose-special" data-special-node="dwpose">
            <input class="special-file-input" type="file" accept="image/*" data-special-file="dwpose" hidden>
            <div class="pose-preview ${output?.url ? 'has-output' : ''}">
                ${output?.url ? `<img src="${esc(output.url)}" alt="DWPose 骨架图" draggable="false">` : `<div class="special-empty"><i data-lucide="person-standing"></i><strong>DWPose 动作提取</strong><span>本地 CPU 推理 · 数据不离开设备</span></div>`}
                ${status === 'running' ? '<div class="pose-running"><i data-lucide="loader-2"></i></div>' : ''}
            </div>
            <div class="special-toolbar">
                <button type="button" data-special-action="upload-pose"><i data-lucide="upload"></i><span>导入人物图</span></button>
                <button type="button" data-special-action="retry-pose" ${status === 'running' ? 'disabled' : ''}><i data-lucide="refresh-cw"></i><span>重新提取</span></button>
                <button type="button" data-special-action="export-pose" ${!output?.url || status === 'running' ? 'disabled' : ''}><i data-lucide="square-arrow-out-up-right"></i><span>导出骨架图</span></button>
            </div>
            <div class="pose-status ${status}"><span class="pose-dot"></span><span>${esc(label)}</span></div>
            <div class="special-output-row"><span>${output?.url ? esc(output.name || 'dwpose.png') : '输出：黑底彩色骨架参考图'}</span><b>${output?.natural_w && output?.natural_h ? `${output.natural_w}×${output.natural_h}` : ''}</b></div>
        </div>`;
    }

    function director3dBodyHtml(node){
        return window.Director3DNode?.bodyHtml?.(node) || '<div class="special-empty"><strong>3D导演台加载失败</strong><span>请刷新页面后重试</span></div>';
    }

    function bindDirector3d(root, node, options={}){
        if(!root || !node || !window.Director3DNode) return;
        window.Director3DNode.bind(root, node, {
            ...options,
            uploadBlob: options.uploadBlob || uploadBlob,
            createDirectorOutputNode: options.createDirectorOutputNode,
        });
    }
    function poseReplicatePreviewHtml(url, attrs=''){
        if(typeof window.canvasPreviewImgHtml === 'function') return window.canvasPreviewImgHtml(url, 256, attrs);
        return `<img src="${esc(url)}" ${attrs}>`;
    }
    function poseReplicateImageCard(item, role, label, emptyIcon, emptyText, hint='点击上传，或从对应端口连接图片', options={}){
        const url = item?.url || '';
        const editable = Boolean(options.editable);
        const manual = Boolean(options.manual);
        const sourceLabel = manual ? '手动' : url && editable ? '连线' : '';
        const title = editable ? (manual ? `点击替换${label}` : `点击上传${label}`) : '';
        return `<div class="pose-replicate-column">
            <div class="pose-replicate-column-title">${esc(label)}</div>
            <div class="pose-replicate-input-card ${url ? 'has-image' : ''} ${editable ? 'is-editable' : ''} ${manual ? 'is-manual' : ''}" data-pose-replicate-slot="${role}" ${editable ? `data-pose-replicate-upload-role="${role}" role="button" tabindex="0" title="${esc(title)}"` : ''}>
                ${url ? poseReplicatePreviewHtml(url, `alt="${esc(label)}" draggable="false"`) : `<i data-lucide="${emptyIcon}"></i><strong>${esc(emptyText)}</strong><span>${esc(hint)}</span>`}
                ${sourceLabel ? `<span class="pose-replicate-source-badge">${sourceLabel}</span>` : ''}
                ${manual ? `<button type="button" class="pose-replicate-remove-input" data-pose-replicate-remove-role="${role}" title="移除手动${esc(label)}" aria-label="移除手动${esc(label)}"><i data-lucide="trash-2"></i></button>` : ''}
            </div>
            ${editable ? `<input class="pose-replicate-file-input" type="file" accept="image/*" data-pose-replicate-file="${role}" tabindex="-1">` : ''}
        </div>`;
    }

    function poseReplicateTargetGrid(items, manual=false){
        const targets = (Array.isArray(items) ? items : []).filter(item => item?.url);
        const sourceLabel = manual ? '手动' : targets.length ? '连线' : '';
        return `<div class="pose-replicate-column">
            <div class="pose-replicate-column-title">服装参考${targets.length ? ` · ${targets.length} 张` : ''}</div>
            <div class="pose-replicate-input-card pose-replicate-target-grid ${targets.length ? 'has-image' : ''} is-editable ${manual ? 'is-manual' : ''}" data-pose-replicate-slot="target-image" data-pose-replicate-upload-role="target-image" role="button" tabindex="0" title="点击继续添加服装参考">
                ${targets.length ? `<div class="pose-replicate-target-thumbs">${targets.map((item, index) => `<div class="pose-replicate-target-thumb" title="${esc(item.name || `服装参考 ${index + 1}`)}">${poseReplicatePreviewHtml(item.url, `alt="服装参考 ${index + 1}" draggable="false"`)}<span>${index + 1}</span>${manual ? `<button type="button" class="pose-replicate-remove-input" data-pose-replicate-remove-role="target-image" data-pose-replicate-remove-index="${index}" title="移除第 ${index + 1} 张服装参考" aria-label="移除第 ${index + 1} 张服装参考"><i data-lucide="trash-2"></i></button>` : ''}</div>`).join('')}</div>` : '<i data-lucide="shirt"></i><strong>上传服装参考</strong><span>可一次选择多张，最多 20 张</span>'}
                ${sourceLabel ? `<span class="pose-replicate-source-badge">${sourceLabel} · ${targets.length}</span>` : ''}
            </div>
            <input class="pose-replicate-file-input" type="file" accept="image/*" data-pose-replicate-file="target-image" tabindex="-1" multiple>
        </div>`;
    }

    function depthMapInput(node, options){
        const manual = node?.depthMapManualInput;
        if(manual?.url) return {...manual, kind:'image'};
        const connected = options.getInputImage?.(node);
        return connected?.url ? connected : null;
    }

    function depthMapBaseOutput(node){
        if(node?.depthMapBaseOutputUrl) return {
            url:node.depthMapBaseOutputUrl,
            name:node.depthMapBaseOutputName || 'depth-map-original.png',
            natural_w:node.depthMapBaseOutputWidth || 0,
            natural_h:node.depthMapBaseOutputHeight || 0,
            kind:'image'
        };
        return null;
    }

    function setDepthMapBaseOutput(node, file){
        node.depthMapBaseOutputUrl = file?.url || '';
        node.depthMapBaseOutputName = file?.name || 'depth-map-original.png';
        node.depthMapBaseOutputWidth = file?.natural_w || file?.width || 0;
        node.depthMapBaseOutputHeight = file?.natural_h || file?.height || 0;
        delete node.depthMapAppliedControlSignature;
        const state = depthMapControlStates.get(node);
        if(state){
            state.baseUrl = '';
            state.imagePromise = null;
        }
    }

    function syncDepthMapInput(node, source){
        const previous = String(node.depthMapInputSignature || '');
        const next = sourceSignature(source);
        node.depthMapInputSignature = next;
        node.depthMapInputUrl = source?.url || '';
        node.depthMapInputName = source?.name || '';
        node.depthMapInputWidth = source?.natural_w || source?.width || 0;
        node.depthMapInputHeight = source?.natural_h || source?.height || 0;
        return previous !== next;
    }

    function clearDepthMapResult(node, options){
        clearOutputItem(node, options);
        delete node.depthMapGeneratedSignature;
        delete node.depthMapFailedSignature;
        delete node.depthMapBaseOutputUrl;
        delete node.depthMapBaseOutputName;
        delete node.depthMapBaseOutputWidth;
        delete node.depthMapBaseOutputHeight;
        delete node.depthMapAppliedControlSignature;
        delete node.depthMapControlError;
        node.depthMapStatus = 'idle';
        node.depthMapError = '';
        const state = depthMapControlStates.get(node);
        if(state){
            state.revision += 1;
            if(state.timer) clearTimeout(state.timer);
            state.timer = 0;
            state.baseUrl = '';
            state.imagePromise = null;
        }
    }

    function depthMapBodyHtml(node){
        node.depthMapControls = normalizeDepthMapControls(node);
        const depthStatus = activeDepthMapStatus();
        const modeLabel = activeDepthMapModeLabel();
        const output = outputItem(node);
        const manualInput = node.depthMapManualInput?.url ? node.depthMapManualInput : null;
        const inputUrl = manualInput?.url || node.depthMapInputUrl || '';
        const inputName = manualInput?.name || node.depthMapInputName || '输入图片';
        const inputSource = manualInput ? '手动优先' : inputUrl ? '连线' : '';
        const status = node.depthMapStatus || (output?.url ? 'done' : 'idle');
        // 高质量人物档首次或空闲卸载后需重新加载约 1.8GB 权重，组件在机械硬盘时明显较慢。
        const loadingHint = modeLabel !== '专业模式' && depthStatus?.model_tier === 'quality' ? '首次或较久未用需先加载大模型，机械硬盘可能需要1～3分钟' : '';
        const statusText = status === 'running'
            ? `正在生成${modeLabel === '专业模式' ? '完整画面' : '人物'}深度图…${loadingHint}`
            : status === 'failed'
                ? (node.depthMapError || '深度图生成失败')
                : output?.url
                    ? '深度图已就绪，可从右侧端口连接下游节点'
                    : inputUrl
                        ? (depthStatus?.ready ? `${manualInput ? '手动图片' : '连线图片'}已就绪，正在准备${modeLabel}深度推理` : `${manualInput ? '手动图片' : '连线图片'}已就绪，等待${modeLabel}模型就绪`)
                        : '连接或手动上传一张图片后自动生成深度图';
        return `<div class="special-node depth-map-special" data-special-node="depth-map">
            <input class="special-file-input" type="file" accept="image/*" data-special-file="depth-map" hidden>
            <div class="depth-map-preview-grid">
                <div class="depth-map-preview-card depth-map-input-card ${inputUrl ? 'has-image' : ''} ${manualInput ? 'is-manual' : ''}" data-depth-map-input-card role="button" tabindex="0" title="${manualInput ? '点击替换手动输入图片' : '点击手动上传输入图片'}">
                    <span class="depth-map-preview-label">输入图片</span>
                    ${inputUrl ? `<img src="${esc(inputUrl)}" alt="${esc(inputName)}" draggable="false">` : `<div class="special-empty"><i data-lucide="image-plus"></i><strong>点击上传输入图片</strong><span>也支持从左侧端口连接图片</span></div>`}
                    ${inputSource ? `<span class="depth-map-input-source ${manualInput ? 'is-manual' : ''}">${inputSource}</span>` : ''}
                    ${manualInput ? '<button type="button" class="depth-map-remove-input" data-depth-map-remove-input title="移除手动输入图片并恢复连线" aria-label="移除手动输入图片并恢复连线"><i data-lucide="trash-2"></i></button>' : ''}
                </div>
                <div class="depth-map-preview-card ${output?.url ? 'has-image' : ''}">
                    <span class="depth-map-preview-label">深度图</span>
                    ${output?.url ? `<img src="${esc(output.url)}" alt="深度图输出" draggable="false">` : `<div class="special-empty"><i data-lucide="scan-line"></i><strong>${status === 'running' ? '正在推理' : '等待生成'}</strong><span>近处更亮 · 远处更暗</span></div>`}
                    ${status === 'running' ? '<div class="pose-running"><i data-lucide="loader-2"></i></div>' : ''}
                </div>
            </div>
            ${activeDepthComponentHtml()}
            <div class="special-toolbar depth-map-toolbar">
                <button type="button" data-special-action="upload-depth-map"><i data-lucide="upload"></i><span>导入图片</span></button>
                <button type="button" data-special-action="retry-depth-map" ${!inputUrl || status === 'running' || !depthStatus?.ready ? 'disabled' : ''}><i data-lucide="refresh-cw"></i><span>重新生成</span></button>
                <button type="button" data-special-action="open-depth-controls" ${!output?.url || status === 'running' ? 'disabled' : ''}><i data-lucide="sliders-horizontal"></i><span>高级控制</span></button>
                <button type="button" data-special-action="export-depth-map" ${!output?.url || status === 'running' ? 'disabled' : ''}><i data-lucide="external-link"></i><span>导出深度图</span></button>
            </div>
            <div class="pose-status ${status}"><span class="pose-dot"></span><span>${esc(statusText)}</span></div>
            <div class="special-output-row"><span>${output?.url ? `${esc(output.name || 'depth-map.png')}${output.model_label ? ` · ${esc(output.model_label)}` : ''}${depthMapControlsAreDefault(node.depthMapControls) ? '' : ' · 已调校'}` : `输出：${modeLabel} · ${esc(depthStatus?.model_label || '自动选择模型')} · 8-bit PNG`}</span><b>${output?.natural_w && output?.natural_h ? `${output.natural_w}×${output.natural_h}` : ''}</b></div>
        </div>`;
    }

    function depthVideoInput(node, options){
        if(node?.depthVideoManualInput?.url) return {...node.depthVideoManualInput, kind:'video'};
        const connected = options.getInputVideo?.(node);
        return connected?.url ? {...connected, kind:'video'} : null;
    }

    function syncDepthVideoInput(node, source){
        const next = sourceSignature(source);
        const changed = String(node.depthVideoInputSignature || '') !== next;
        node.depthVideoInputSignature = next;
        node.depthVideoInputUrl = source?.url || '';
        node.depthVideoInputName = source?.name || '';
        return changed;
    }

    function clearDepthVideoResult(node, options){
        clearOutputItem(node, options);
        node.depthVideoStatus = 'idle';
        node.depthVideoProgress = 0;
        node.depthVideoMessage = '';
        node.depthVideoError = '';
        delete node.depthVideoTaskId;
        delete node.depthVideoGeneratedSignature;
    }

    function depthVideoPlayer(url, label, slot){
        if(!url) return `<div class="special-empty"><i data-lucide="${slot === 'input' ? 'video' : 'scan-line'}"></i><strong>${slot === 'input' ? '点击上传输入视频' : '等待生成'}</strong><span>${slot === 'input' ? '也支持从左侧端口连接视频' : '输出完整时长的相对深度视频'}</span></div>`;
        return `<video src="${esc(url)}" preload="metadata" playsinline data-depth-video-media="${slot}"></video><button type="button" class="depth-video-play" data-depth-video-play="${slot}" title="播放${esc(label)}" aria-label="播放${esc(label)}"><i data-lucide="play"></i></button><div class="depth-video-seek"><input type="range" min="0" max="1000" value="0" step="1" data-depth-video-seek="${slot}" aria-label="${esc(label)}播放进度"><span data-depth-video-time="${slot}">0:00 / 0:00</span></div>`;
    }

    function depthVideoTime(seconds){
        const value = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
        return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
    }

    function closeDepthVideoCompare(){
        activeDepthVideoCompare?.querySelectorAll('video').forEach(video => video.pause());
        activeDepthVideoCompare?.remove();
        activeDepthVideoCompare = null;
    }

    function openDepthVideoCompare(node){
        closeDepthVideoCompare();
        const output = outputItem(node);
        const inputUrl = node.depthVideoManualInput?.url || node.depthVideoInputUrl || '';
        if(!inputUrl || !output?.url) return;
        const dialog = document.createElement('div');
        dialog.className = 'depth-video-compare-modal';
        dialog.innerHTML = `<div class="depth-video-compare-dialog" role="dialog" aria-modal="true" aria-label="源视频与深度视频对比播放">
            <div class="depth-video-compare-head"><div><strong>对比播放</strong><span>拖动分割线检查源视频与深度结果</span></div><button type="button" data-depth-video-compare-close title="关闭"><i data-lucide="x"></i></button></div>
            <div class="depth-video-compare-stage">
                <div class="depth-video-compare-depth" style="filter:${depthVideoCssFilter(node.depthVideoControls)}"><video src="${esc(output.url)}" preload="auto" playsinline data-depth-compare-video="depth"></video></div>
                <div class="depth-video-compare-source" data-depth-compare-source><video src="${esc(inputUrl)}" preload="auto" playsinline data-depth-compare-video="source"></video></div>
                <span class="depth-video-compare-label is-source">源视频</span><span class="depth-video-compare-label is-depth">深度视频</span>
                <div class="depth-video-compare-divider" data-depth-compare-divider><i data-lucide="chevrons-left-right"></i></div>
                <input class="depth-video-compare-wipe" type="range" min="0" max="100" value="50" aria-label="划像分割位置" data-depth-compare-wipe>
            </div>
            <div class="depth-video-compare-controls"><button type="button" data-depth-compare-play title="播放"><i data-lucide="play"></i></button><input type="range" min="0" max="1000" value="0" step="1" data-depth-compare-seek aria-label="播放进度"><span data-depth-compare-time>0:00 / 0:00</span></div>
        </div>`;
        document.body.appendChild(dialog); activeDepthVideoCompare = dialog;
        const depth = dialog.querySelector('[data-depth-compare-video="depth"]');
        const source = dialog.querySelector('[data-depth-compare-video="source"]');
        const play = dialog.querySelector('[data-depth-compare-play]');
        const seek = dialog.querySelector('[data-depth-compare-seek]');
        const time = dialog.querySelector('[data-depth-compare-time]');
        const wipe = dialog.querySelector('[data-depth-compare-wipe]');
        const sourceLayer = dialog.querySelector('[data-depth-compare-source]');
        const divider = dialog.querySelector('[data-depth-compare-divider]');
        let seeking = false;
        const setPlaying = playing => { play.innerHTML = `<i data-lucide="${playing ? 'pause' : 'play'}"></i>`; play.title = playing ? '暂停' : '播放'; window.lucide?.createIcons?.({nodes:[play]}); };
        const syncFrame = () => {
            const duration = Number.isFinite(depth.duration) ? depth.duration : 0;
            if(!seeking) seek.value = duration ? Math.round(depth.currentTime / duration * 1000) : 0;
            time.textContent = `${depthVideoTime(depth.currentTime)} / ${depthVideoTime(duration)}`;
            if(Math.abs(source.currentTime - depth.currentTime) > 0.08) source.currentTime = Math.min(depth.currentTime, source.duration || depth.currentTime);
        };
        const applyWipe = () => { const value=Number(wipe.value); sourceLayer.style.clipPath=`inset(0 ${100-value}% 0 0)`; divider.style.left=`${value}%`; };
        wipe.addEventListener('input', applyWipe); applyWipe();
        play.addEventListener('click', () => { if(depth.paused){ source.currentTime=depth.currentTime; Promise.allSettled([depth.play(),source.play()]); } else { depth.pause(); source.pause(); } });
        dialog.addEventListener('keydown', event => {
            if(event.code !== 'Space' && event.key !== ' ') return;
            event.preventDefault(); event.stopPropagation();
            if(!event.repeat) play.click();
        });
        seek.addEventListener('pointerdown', () => { seeking=true; });
        seek.addEventListener('input', () => { const duration=depth.duration || source.duration || 0; const target=duration * Number(seek.value) / 1000; depth.currentTime=target; source.currentTime=Math.min(target,source.duration || target); syncFrame(); });
        seek.addEventListener('change', () => { seeking=false; syncFrame(); });
        depth.addEventListener('timeupdate', syncFrame); depth.addEventListener('durationchange', syncFrame);
        depth.addEventListener('play', () => setPlaying(true)); depth.addEventListener('pause', () => { source.pause(); setPlaying(false); });
        depth.addEventListener('ended', () => { source.pause(); setPlaying(false); });
        dialog.querySelector('[data-depth-video-compare-close]').onclick=closeDepthVideoCompare;
        dialog.addEventListener('mousedown', event => { if(event.target === dialog) closeDepthVideoCompare(); });
        window.lucide?.createIcons?.({nodes:[dialog]});
        play.focus();
    }

    function depthVideoBodyHtml(node){
        node.depthVideoControls = normalizeDepthVideoControls(node);
        const output = outputItem(node);
        const inputUrl = node.depthVideoManualInput?.url || node.depthVideoInputUrl || '';
        const inputName = node.depthVideoManualInput?.name || node.depthVideoInputName || '输入视频';
        const status = node.depthVideoStatus || (output?.url ? 'done' : 'idle');
        const progress = Math.max(0, Math.min(100, Number(node.depthVideoProgress) || 0));
        const statusText = status === 'running' || status === 'queued'
            ? (node.depthVideoMessage || '正在生成深度视频')
            : status === 'failed' ? (node.depthVideoError || '深度视频生成失败')
            : output?.url ? '深度视频已就绪，可从右侧端口连接下游节点'
            : inputUrl ? '输入视频已就绪，正在准备生成' : '连接或手动上传视频后自动生成深度视频';
        return `<div class="special-node depth-video-special" data-special-node="depth-video" data-depth-video-input-url="${esc(inputUrl)}" data-depth-video-output-url="${esc(output?.url || '')}" data-depth-video-manual="${node.depthVideoManualInput?.url ? '1' : '0'}">
            <input class="special-file-input" type="file" accept="video/*,.mkv,.avi" data-special-file="depth-video" hidden>
            <div class="depth-video-preview-grid">
                <div class="depth-video-preview-card ${inputUrl ? 'has-video' : ''}" data-depth-video-input-card role="button" tabindex="0" title="点击上传或替换输入视频">
                    <span class="depth-map-preview-label">输入视频</span>${depthVideoPlayer(inputUrl, '输入视频', 'input')}
                    ${node.depthVideoManualInput?.url ? '<span class="depth-map-input-source is-manual">手动优先</span><button type="button" class="depth-map-remove-input" data-depth-video-remove-input title="移除手动输入视频" aria-label="移除手动输入视频"><i data-lucide="trash-2"></i></button>' : inputUrl ? '<span class="depth-map-input-source">连线</span>' : ''}
                </div>
                <div class="depth-video-preview-card ${output?.url ? 'has-video' : ''}">
                    <span class="depth-map-preview-label">深度视频</span><div class="depth-video-filtered" style="filter:${depthVideoCssFilter(node.depthVideoControls)}">${depthVideoPlayer(output?.url || '', '深度视频', 'output')}</div>
                    ${status === 'running' || status === 'queued' ? `<div class="depth-video-progress" data-depth-video-progress><span style="width:${progress}%"></span><b>${Math.round(progress)}%</b></div>` : ''}
                </div>
            </div>
            <div class="special-toolbar depth-map-toolbar">
                <button type="button" data-special-action="upload-depth-video"><i data-lucide="upload"></i><span>导入视频</span></button>
                <button type="button" data-special-action="compare-depth-video" ${!inputUrl || !output?.url || status === 'running' || status === 'queued' ? 'disabled' : ''}><i data-lucide="columns-2"></i><span>对比播放</span></button>
                <button type="button" data-special-action="retry-depth-video" ${!inputUrl || status === 'running' || status === 'queued' ? 'disabled' : ''}><i data-lucide="refresh-cw"></i><span>重新生成</span></button>
                <button type="button" data-special-action="open-depth-video-controls" ${!output?.url || status === 'running' || status === 'queued' ? 'disabled' : ''}><i data-lucide="sliders-horizontal"></i><span>进阶控制</span></button>
                <button type="button" data-special-action="export-depth-video" ${!output?.url || status === 'running' || status === 'queued' || node.depthVideoExporting ? 'disabled' : ''}><i data-lucide="${node.depthVideoExporting ? 'loader-2' : 'external-link'}"></i><span>${node.depthVideoExporting ? '导出中' : '导出深度视频'}</span></button>
            </div>
            <div class="pose-status ${status}"><span class="pose-dot"></span><span>${esc(statusText)}</span></div>
            <div class="special-output-row"><span>${output?.url ? esc(output.name || 'depth-preview.mp4') : `输出：${esc(node.depthVideoModelLabel || '自动选择 VDA Small / Base')}`}</span><b>${node.depthVideoWidth && node.depthVideoHeight ? `${node.depthVideoWidth}×${node.depthVideoHeight}` : ''}</b></div>
        </div>`;
    }

    function closeDepthVideoControls(){
        activeDepthVideoDialog?.remove();
        activeDepthVideoDialog = null;
    }
    function openDepthVideoControls(node, options){
        closeDepthVideoControls();
        const output = outputItem(node);
        if(!output?.url) return;
        const controls = normalizeDepthVideoControls(node);
        const dialog = document.createElement('div');
        dialog.className = 'depth-video-control-modal';
        dialog.innerHTML = `<div class="depth-video-control-dialog" role="dialog" aria-modal="true" aria-label="深度视频进阶控制">
            <div class="depth-video-control-head"><div><strong>深度视频进阶控制</strong><span>调整会实时应用到节点预览与导出视频</span></div><button type="button" data-depth-video-close title="关闭"><i data-lucide="x"></i></button></div>
            <div class="depth-video-control-preview"><video src="${esc(output.url)}" controls autoplay loop muted playsinline style="filter:${depthVideoCssFilter(controls)}"></video></div>
            <div class="depth-video-control-grid">
                ${[['brightness','亮度',20,220],['contrast','对比度',20,300],['gamma','中间调',25,300],['blur','平滑',0,12]].map(([key,label,min,max]) => `<label><span>${label}<b data-depth-video-value="${key}">${controls[key]}${key === 'blur' ? 'px' : '%'}</b></span><input type="range" min="${min}" max="${max}" value="${controls[key]}" data-depth-video-control="${key}"></label>`).join('')}
                <label class="depth-video-control-check"><input type="checkbox" data-depth-video-control="invert" ${controls.invert ? 'checked' : ''}><span>反转远近</span></label>
            </div>
            <div class="depth-video-control-footer"><button type="button" data-depth-video-reset>恢复默认</button><button type="button" class="special-primary" data-depth-video-done>完成</button></div>
        </div>`;
        document.body.appendChild(dialog); activeDepthVideoDialog = dialog;
        const preview = dialog.querySelector('video');
        const apply = () => {
            node.depthVideoControls = normalizeDepthVideoControls(node);
            preview.style.filter = depthVideoCssFilter(node.depthVideoControls);
            Object.entries(node.depthVideoControls).forEach(([key,value]) => { const label=dialog.querySelector(`[data-depth-video-value="${key}"]`); if(label) label.textContent=`${value}${key === 'blur' ? 'px' : '%'}`; });
            notify(options, node, true);
        };
        dialog.querySelectorAll('[data-depth-video-control]').forEach(input => input.addEventListener('input', () => { const key=input.dataset.depthVideoControl; node.depthVideoControls={...normalizeDepthVideoControls(node),[key]:input.type === 'checkbox' ? input.checked : Number(input.value)}; apply(); }));
        dialog.querySelector('[data-depth-video-reset]').onclick=()=>{ node.depthVideoControls={...DEFAULT_DEPTH_VIDEO_CONTROLS}; dialog.querySelectorAll('[data-depth-video-control]').forEach(input=>{ input.type === 'checkbox' ? input.checked=false : input.value=node.depthVideoControls[input.dataset.depthVideoControl]; }); apply(); };
        dialog.querySelector('[data-depth-video-close]').onclick=closeDepthVideoControls;
        dialog.querySelector('[data-depth-video-done]').onclick=closeDepthVideoControls;
        dialog.addEventListener('mousedown', event => { if(event.target === dialog) closeDepthVideoControls(); });
        window.lucide?.createIcons?.({nodes:[dialog]});
        dialog.querySelector('[data-depth-video-control]')?.focus();
    }
    async function exportDepthVideo(node, options){
        const output = outputItem(node);
        if(!output?.url) throw new Error('请先生成深度视频');
        node.depthVideoExporting = true; notify(options, node, true);
        try{
            const response = await fetch('/api/video-depth/export', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({input_url:output.url, controls:normalizeDepthVideoControls(node)})});
            if(!response.ok) throw new Error(await responseError(response, '深度视频导出失败'));
            const data = await response.json();
            const item = {...data.file, kind:'video'};
            const outputNode = options.createOutputNode?.(node, item);
            if(!outputNode) throw new Error('深度视频输出节点创建失败');
            outputNode.title = '深度视频输出'; node.depthVideoExportNodeId = outputNode.id || '';
            options.toast?.('已创建深度视频输出节点');
        } finally { node.depthVideoExporting=false; notify(options,node,true); }
    }

    async function uploadDepthVideo(file){
        if(!file || (!String(file.type || '').startsWith('video/') && !/\.(mkv|avi|mov|m4v|mp4|webm)$/i.test(file.name || ''))) throw new Error('请选择视频文件');
        const form = new FormData();
        form.append('file', file, file.name || 'video.mp4');
        const response = await fetch('/api/video-depth/upload', {method:'POST', body:form});
        if(!response.ok) throw new Error(await responseError(response, '视频上传失败'));
        const data = await response.json();
        if(!data.file?.url) throw new Error('上传接口没有返回视频');
        return {...data.file, kind:'video'};
    }

    const depthVideoRecoveryAttempts = new WeakMap();
    async function pollDepthVideo(node, options, taskId){
        if(depthVideoTasks.has(taskId)) return depthVideoTasks.get(taskId);
        const task = (async () => {
            let failures = 0;
            while(node.depthVideoTaskId === taskId){
                let response;
                try {
                    response = await fetch(`/api/video-depth/tasks/${encodeURIComponent(taskId)}`, {cache:'no-store'});
                    if(response.status >= 500) throw new Error('深度视频服务暂时不可用');
                    failures = 0;
                } catch(error) {
                    if(++failures >= 5) throw error;
                    await new Promise(resolve => setTimeout(resolve, 1000 * failures));
                    continue;
                }
                if(!response.ok) throw new Error(await responseError(response, '深度视频任务查询失败'));
                const state = await response.json();
                if(node.depthVideoTaskId !== taskId) return null;
                node.depthVideoStatus = state.status;
                node.depthVideoProgress = state.progress || 0;
                node.depthVideoMessage = state.message || '';
                if(state.modelLabel) node.depthVideoModelLabel = state.modelLabel;
                if(state.status === 'done'){
                    if(!state.outputUrl) throw new Error('深度视频结果缺少播放地址，请重新打开工程恢复结果');
                    node.depthVideoError = '';
                    const item = {url:state.outputUrl, name:state.outputName || 'depth-preview.mp4', kind:'video', natural_w:state.width || 0, natural_h:state.height || 0};
                    node.depthVideoWidth = state.width || 0; node.depthVideoHeight = state.height || 0;
                    node.depthVideoGeneratedSignature = node.depthVideoInputSignature;
                    setOutputItem(node, item, options); notify(options, node, true); options.toast?.('深度视频已生成'); return item;
                }
                if(state.status === 'failed') throw new Error(state.error || state.message || '深度视频生成失败');
                notify(options, node, true);
                await new Promise(resolve => setTimeout(resolve, 1000));
            }
            return null;
        })().catch(error => {
            if(node.depthVideoTaskId === taskId){ node.depthVideoStatus = 'failed'; node.depthVideoError = error.message || '深度视频生成失败'; notify(options, node, true); }
            throw error;
        }).finally(() => depthVideoTasks.delete(taskId));
        depthVideoTasks.set(taskId, task);
        return task;
    }

    async function runDepthVideo(node, options, force=false){
        const source = depthVideoInput(node, options);
        const signature = sourceSignature(source);
        if(!source?.url) return null;
        if(!force && node.depthVideoGeneratedSignature === signature && outputItem(node)?.url) return outputItem(node);
        node.depthVideoStatus = 'queued'; node.depthVideoProgress = 0; node.depthVideoError = ''; notify(options, node, true);
        const response = await fetch('/api/video-depth/tasks', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({input_url:source.url})});
        if(!response.ok){ const error = new Error(await responseError(response, '深度视频任务创建失败')); node.depthVideoStatus = 'failed'; node.depthVideoError = error.message; notify(options, node, true); throw error; }
        const task = await response.json();
        node.depthVideoTaskId = task.id; node.depthVideoStatus = task.status || 'queued'; notify(options, node, true);
        return pollDepthVideo(node, options, task.id);
    }

    function bindDepthVideo(root, node, options={}){
        if(!root || !node) return;
        let source = depthVideoInput(node, options);
        if(syncDepthVideoInput(node, source)){ clearDepthVideoResult(node, options); notify(options, node, true); }
        const input = root.querySelector('[data-special-file="depth-video"]');
        const card = root.querySelector('[data-depth-video-input-card]');
        const choose = event => { if(event?.target?.closest('[data-depth-video-play],[data-depth-video-remove-input]')) return; event?.preventDefault(); event?.stopPropagation(); input?.click(); };
        card?.addEventListener('click', choose);
        card?.addEventListener('keydown', event => { if(event.key === 'Enter' || event.key === ' ') choose(event); });
        root.querySelector('[data-special-action="upload-depth-video"]')?.addEventListener('click', choose);
        root.querySelector('[data-special-action="compare-depth-video"]')?.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); openDepthVideoCompare(node); });
        if(input) input.onchange = async () => {
            try { node.depthVideoManualInput = await uploadDepthVideo(input.files?.[0]); source = depthVideoInput(node, options); syncDepthVideoInput(node, source); clearDepthVideoResult(node, options); notify(options, node, true); runDepthVideo(node, options, true).catch(error => options.toast?.(error.message)); }
            catch(error){ options.toast?.(error.message || '视频导入失败'); } finally { input.value = ''; }
        };
        root.querySelector('[data-depth-video-remove-input]')?.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); delete node.depthVideoManualInput; source = depthVideoInput(node, options); syncDepthVideoInput(node, source); clearDepthVideoResult(node, options); notify(options, node, true); if(source?.url) runDepthVideo(node, options, true).catch(error => options.toast?.(error.message)); });
        root.querySelector('[data-special-action="retry-depth-video"]')?.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); runDepthVideo(node, options, true).catch(error => options.toast?.(error.message)); });
        root.querySelector('[data-special-action="open-depth-video-controls"]')?.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); openDepthVideoControls(node, options); });
        root.querySelector('[data-special-action="export-depth-video"]')?.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); exportDepthVideo(node, options).catch(error => options.toast?.(error.message)); });
        root.querySelectorAll('[data-depth-video-play]').forEach(button => button.addEventListener('click', event => {
            event.preventDefault(); event.stopPropagation();
            const video = root.querySelector(`[data-depth-video-media="${button.dataset.depthVideoPlay}"]`);
            if(!video) return;
            if(video.paused){ root.querySelectorAll('video').forEach(item => { if(item !== video) item.pause(); }); video.play().catch(() => {}); }
            else video.pause();
        }));
        root.querySelectorAll('video').forEach(video => {
            const button = root.querySelector(`[data-depth-video-play="${video.dataset.depthVideoMedia}"]`);
            video.addEventListener('play', () => { button?.classList.add('is-playing'); if(button) button.innerHTML = '<i data-lucide="pause"></i>'; window.lucide?.createIcons?.({nodes:[button]}); });
            video.addEventListener('pause', () => { button?.classList.remove('is-playing'); if(button) button.innerHTML = '<i data-lucide="play"></i>'; window.lucide?.createIcons?.({nodes:[button]}); });
            video.addEventListener('ended', () => video.pause());
            const seek = root.querySelector(`[data-depth-video-seek="${video.dataset.depthVideoMedia}"]`);
            const time = root.querySelector(`[data-depth-video-time="${video.dataset.depthVideoMedia}"]`);
            let dragging = false;
            const update = () => { const duration=Number.isFinite(video.duration) ? video.duration : 0; if(seek && !dragging) seek.value=duration ? Math.round(video.currentTime/duration*1000) : 0; if(time) time.textContent=`${depthVideoTime(video.currentTime)} / ${depthVideoTime(duration)}`; };
            seek?.addEventListener('pointerdown', event => { dragging=true; event.stopPropagation(); });
            seek?.addEventListener('click', event => event.stopPropagation());
            seek?.addEventListener('input', event => { event.stopPropagation(); if(video.duration) video.currentTime=video.duration*Number(seek.value)/1000; update(); });
            seek?.addEventListener('change', event => { dragging=false; event.stopPropagation(); update(); });
            video.addEventListener('loadedmetadata', update); video.addEventListener('durationchange', update); video.addEventListener('timeupdate', update);
        });
        if(node.depthVideoTaskId && (['queued','running'].includes(node.depthVideoStatus) || (!outputItem(node)?.url && depthVideoRecoveryAttempts.get(node) !== node.depthVideoTaskId))){
            depthVideoRecoveryAttempts.set(node, node.depthVideoTaskId);
            pollDepthVideo(node, options, node.depthVideoTaskId).catch(error => options.toast?.(error.message));
        }
        else if(source?.url && !outputItem(node)?.url && (!node.depthVideoStatus || node.depthVideoStatus === 'idle')) runDepthVideo(node, options).catch(error => options.toast?.(error.message));
    }

    function depthMapControlState(node){
        let state = depthMapControlStates.get(node);
        if(!state){
            state = {revision:0, timer:0, previewFrame:0, baseUrl:'', imagePromise:null, dialog:null};
            depthMapControlStates.set(node, state);
        }
        return state;
    }

    function depthMapControlValueText(field, value){
        const number = Math.round(Number(value) || 0);
        if(field === 'smooth') return number === 0 ? '关闭' : `${number} 级`;
        if(field === 'midtone' || field === 'brightness') return `${number > 0 ? '+' : ''}${number}`;
        return `${number}%`;
    }

    function depthMapPresetFor(values){
        const signature = depthMapControlSignature(values);
        return Object.entries(DEPTH_MAP_CONTROL_PRESETS).find(([, preset]) => depthMapControlSignature(preset.values) === signature)?.[0] || '';
    }

    function depthMapControlImage(node, options){
        const base = depthMapBaseOutput(node) || outputItem(node);
        if(!base?.url) return Promise.reject(new Error('请先生成深度图'));
        const state = depthMapControlState(node);
        const resolvedUrl = options.resolveUrl?.(base.url) || base.url;
        if(state.baseUrl === resolvedUrl && state.imagePromise) return state.imagePromise;
        state.baseUrl = resolvedUrl;
        state.imagePromise = (async () => {
            const response = await fetch(resolvedUrl);
            if(!response.ok) throw new Error('原始深度图读取失败');
            const blob = await response.blob();
            if(typeof createImageBitmap === 'function'){
                try { return await createImageBitmap(blob); } catch(_) {}
            }
            return new Promise((resolve, reject) => {
                const image = new Image();
                const objectUrl = URL.createObjectURL(blob);
                image.onload = () => { URL.revokeObjectURL(objectUrl); resolve(image); };
                image.onerror = () => { URL.revokeObjectURL(objectUrl); reject(new Error('原始深度图解码失败')); };
                image.src = objectUrl;
            });
        })().catch(error => {
            if(state.baseUrl === resolvedUrl) state.imagePromise = null;
            throw error;
        });
        return state.imagePromise;
    }

    function renderDepthMapControls(image, values, target, maxEdge=0){
        const controls = normalizeDepthMapControls(values);
        const sourceWidth = Math.max(1, Number(image.naturalWidth || image.width) || 1);
        const sourceHeight = Math.max(1, Number(image.naturalHeight || image.height) || 1);
        const scale = maxEdge > 0 ? Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight)) : 1;
        const width = Math.max(1, Math.round(sourceWidth * scale));
        const height = Math.max(1, Math.round(sourceHeight * scale));
        const work = document.createElement('canvas');
        work.width = width;
        work.height = height;
        const workContext = work.getContext('2d', {willReadFrequently:true});
        workContext.drawImage(image, 0, 0, width, height);
        const pixels = workContext.getImageData(0, 0, width, height);
        const lut = new Uint8ClampedArray(256);
        const far = controls.farPoint / 100;
        const near = controls.nearPoint / 100;
        const contrast = controls.contrast / 100;
        const brightness = controls.brightness / 100;
        const gamma = Math.pow(2, -controls.midtone / 50);
        for(let index=0; index<256; index++){
            let value = Math.max(0, Math.min(1, (index / 255 - far) / Math.max(0.05, near - far)));
            value = Math.pow(value, gamma);
            value = (value - 0.5) * contrast + 0.5 + brightness;
            value = Math.max(0, Math.min(1, value));
            if(controls.invert) value = 1 - value;
            lut[index] = Math.round(value * 255);
        }
        for(let index=0; index<pixels.data.length; index += 4){
            const gray = Math.round((pixels.data[index] + pixels.data[index + 1] + pixels.data[index + 2]) / 3);
            const mapped = lut[gray];
            pixels.data[index] = mapped;
            pixels.data[index + 1] = mapped;
            pixels.data[index + 2] = mapped;
        }
        workContext.putImageData(pixels, 0, 0);
        target.width = width;
        target.height = height;
        const targetContext = target.getContext('2d');
        targetContext.save();
        targetContext.fillStyle = controls.invert ? '#fff' : '#000';
        targetContext.fillRect(0, 0, width, height);
        if(controls.smooth > 0){
            const radius = Math.max(0.2, controls.smooth * width / 1000);
            targetContext.filter = `blur(${radius.toFixed(2)}px)`;
        }
        targetContext.drawImage(work, 0, 0);
        targetContext.restore();
        return target;
    }

    function depthMapCanvasBlob(canvas){
        return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('深度图参数合成失败')), 'image/png'));
    }

    function setDepthMapDialogStatus(node, text, state=''){
        const dialog = depthMapControlState(node).dialog;
        const status = dialog?.querySelector('[data-depth-control-status]');
        if(!status) return;
        status.textContent = text;
        status.dataset.state = state;
    }

    async function applyDepthMapControls(node, options, baseFile=null, requestedRevision=null){
        const base = baseFile || depthMapBaseOutput(node) || outputItem(node);
        if(!base?.url) return null;
        const state = depthMapControlState(node);
        const revision = requestedRevision === null ? ++state.revision : requestedRevision;
        const controls = normalizeDepthMapControls(node);
        node.depthMapControls = controls;
        const signature = `${sourceSignature(base)}|${depthMapControlSignature(controls)}`;
        if(node.depthMapAppliedControlSignature === signature && outputItem(node)?.url){
            setDepthMapDialogStatus(node, '已同步到节点输出', 'ready');
            return outputItem(node);
        }
        setDepthMapDialogStatus(node, '正在同步到节点输出…', 'saving');
        try {
            let file = base;
            if(!depthMapControlsAreDefault(controls)){
                const image = await depthMapControlImage(node, options);
                if(revision !== state.revision) return null;
                const canvas = document.createElement('canvas');
                renderDepthMapControls(image, controls, canvas);
                const blob = await depthMapCanvasBlob(canvas);
                if(revision !== state.revision) return null;
                file = await uploadBlob(blob, `depth-map-adjusted-${Date.now()}.png`);
                file.natural_w = canvas.width;
                file.natural_h = canvas.height;
            }
            if(revision !== state.revision) return null;
            node.depthMapAppliedControlSignature = signature;
            node.depthMapControlError = '';
            setOutputItem(node, file, options);
            notify(options, node, true);
            setDepthMapDialogStatus(node, '已同步到节点输出', 'ready');
            return file;
        } catch(error){
            if(revision === state.revision){
                node.depthMapControlError = error.message || '高级参数应用失败';
                setDepthMapDialogStatus(node, node.depthMapControlError, 'failed');
                notify(options, node, false);
            }
            throw error;
        }
    }

    function scheduleDepthMapControlApply(node, options, delay=360){
        const state = depthMapControlState(node);
        state.revision += 1;
        const revision = state.revision;
        if(state.timer) clearTimeout(state.timer);
        setDepthMapDialogStatus(node, '正在预览，稍后同步…', 'preview');
        state.timer = setTimeout(() => {
            state.timer = 0;
            applyDepthMapControls(node, options, null, revision).catch(error => options.toast?.(error.message || '高级参数应用失败'));
        }, delay);
    }

    function closeDepthMapControls(node){
        const state = depthMapControlState(node);
        const returnFocus = state.returnFocus;
        if(state.escapeHandler){
            document.removeEventListener('keydown', state.escapeHandler);
            state.escapeHandler = null;
        }
        if(state.dialog){
            state.dialog.remove();
            state.dialog = null;
        }
        state.returnFocus = null;
        if(activeDepthMapDialog?.node === node) activeDepthMapDialog = null;
        if(returnFocus?.isConnected) returnFocus.focus();
    }

    function openDepthMapControls(node, options, trigger=null){
        const output = outputItem(node);
        if(!output?.url){ options.toast?.('请先生成深度图'); return; }
        if(!depthMapBaseOutput(node)) setDepthMapBaseOutput(node, output);
        node.depthMapControls = normalizeDepthMapControls(node);
        if(activeDepthMapDialog) closeDepthMapControls(activeDepthMapDialog.node);
        const source = depthMapInput(node, options);
        const overlay = document.createElement('div');
        overlay.className = 'depth-map-control-overlay';
        overlay.innerHTML = `<section class="depth-map-control-dialog" role="dialog" aria-modal="true" aria-labelledby="depth-map-control-title">
            <header class="depth-map-control-head">
                <div><span class="depth-map-control-kicker">DEPTH MAP</span><h2 id="depth-map-control-title">深度图高级控制</h2><p>拖动参数即可实时观察层次变化，停顿后自动同步到节点输出。</p></div>
                <button type="button" class="depth-map-control-close" data-depth-control-action="close" aria-label="关闭高级控制"><i data-lucide="x"></i></button>
            </header>
            <div class="depth-map-control-body">
                <section class="depth-map-control-previews" aria-label="深度图预览">
                    <div class="depth-map-control-preview-card">
                        <span class="depth-map-preview-label">连接图片</span>
                        ${source?.url ? `<img src="${esc(options.resolveUrl?.(source.url) || source.url)}" alt="${esc(source.name || '连接图片')}" draggable="false">` : '<div class="special-empty"><i data-lucide="image-off"></i><strong>连接图片不可用</strong></div>'}
                    </div>
                    <div class="depth-map-control-preview-card is-depth">
                        <span class="depth-map-preview-label">实时深度图</span>
                        <canvas data-depth-control-preview aria-label="实时深度图预览"></canvas>
                        <div class="depth-map-control-loading" data-depth-control-loading><i data-lucide="loader-2"></i><span>正在载入原始深度图</span></div>
                    </div>
                </section>
                <aside class="depth-map-control-panel">
                    <div class="depth-map-control-section">
                        <div class="depth-map-control-section-head"><div><strong>快速预设</strong><span>先选接近的效果，再微调数值</span></div></div>
                        <div class="depth-map-control-presets">${Object.entries(DEPTH_MAP_CONTROL_PRESETS).map(([key, preset]) => `<button type="button" data-depth-control-preset="${key}">${esc(preset.label)}</button>`).join('')}</div>
                    </div>
                    <div class="depth-map-control-section">
                        <div class="depth-map-control-section-head"><div><strong>深度范围</strong><span>决定最远与最近区域的黑白边界</span></div></div>
                        <label class="depth-map-control-range"><span><b>远景</b><small>更高会压暗远处</small></span><input type="range" min="0" max="99" step="1" data-depth-control-field="farPoint"><output data-depth-control-value="farPoint"></output></label>
                        <label class="depth-map-control-range"><span><b>近景</b><small>更低会提亮近处</small></span><input type="range" min="1" max="100" step="1" data-depth-control-field="nearPoint"><output data-depth-control-value="nearPoint"></output></label>
                    </div>
                    <div class="depth-map-control-section">
                        <div class="depth-map-control-section-head"><div><strong>层次与细节</strong><span>调整中间距离、明暗反差和过渡</span></div></div>
                        <label class="depth-map-control-range"><span><b>中间层次</b><small>正值提亮主体中部</small></span><input type="range" min="-100" max="100" step="1" data-depth-control-field="midtone"><output data-depth-control-value="midtone"></output></label>
                        <label class="depth-map-control-range"><span><b>对比度</b><small>拉开前后景差异</small></span><input type="range" min="0" max="300" step="1" data-depth-control-field="contrast"><output data-depth-control-value="contrast"></output></label>
                        <label class="depth-map-control-range"><span><b>亮度</b><small>整体抬高或压低</small></span><input type="range" min="-100" max="100" step="1" data-depth-control-field="brightness"><output data-depth-control-value="brightness"></output></label>
                        <label class="depth-map-control-range"><span><b>平滑</b><small>柔化细碎深度噪点</small></span><input type="range" min="0" max="50" step="1" data-depth-control-field="smooth"><output data-depth-control-value="smooth"></output></label>
                    </div>
                    <label class="depth-map-control-toggle"><span><i data-lucide="flip-horizontal-2"></i><span><b>反转深度</b><small>交换近处和远处的黑白关系</small></span></span><input type="checkbox" data-depth-control-field="invert"><span class="depth-map-control-switch" aria-hidden="true"></span></label>
                </aside>
            </div>
            <footer class="depth-map-control-foot">
                <span class="depth-map-control-status" data-depth-control-status data-state="preview">正在准备实时预览…</span>
                <div><button type="button" data-depth-control-action="reset"><i data-lucide="rotate-ccw"></i><span>恢复默认</span></button><button type="button" class="special-primary" data-depth-control-action="close"><span>完成</span></button></div>
            </footer>
        </section>`;
        document.body.appendChild(overlay);
        const state = depthMapControlState(node);
        state.dialog = overlay;
        state.returnFocus = trigger;
        activeDepthMapDialog = {node, options};
        const preview = overlay.querySelector('[data-depth-control-preview]');
        const loading = overlay.querySelector('[data-depth-control-loading]');
        const syncControls = () => {
            const controls = normalizeDepthMapControls(node);
            overlay.querySelectorAll('[data-depth-control-field]').forEach(control => {
                const field = control.dataset.depthControlField;
                if(control.type === 'checkbox') control.checked = Boolean(controls[field]);
                else control.value = controls[field];
            });
            overlay.querySelectorAll('[data-depth-control-value]').forEach(outputEl => {
                const field = outputEl.dataset.depthControlValue;
                outputEl.textContent = depthMapControlValueText(field, controls[field]);
            });
            const activePreset = depthMapPresetFor(controls);
            overlay.querySelectorAll('[data-depth-control-preset]').forEach(button => button.classList.toggle('active', button.dataset.depthControlPreset === activePreset));
        };
        const renderPreview = () => {
            if(state.previewFrame) cancelAnimationFrame(state.previewFrame);
            state.previewFrame = requestAnimationFrame(async () => {
                state.previewFrame = 0;
                try {
                    const image = await depthMapControlImage(node, options);
                    if(!overlay.isConnected) return;
                    renderDepthMapControls(image, node.depthMapControls, preview, 1100);
                    loading?.classList.add('hidden');
                    if(!state.timer) setDepthMapDialogStatus(node, '实时预览已就绪', 'ready');
                } catch(error){
                    if(!overlay.isConnected) return;
                    loading?.classList.remove('hidden');
                    const label = loading?.querySelector('span');
                    if(label) label.textContent = error.message || '深度图预览失败';
                    setDepthMapDialogStatus(node, error.message || '深度图预览失败', 'failed');
                }
            });
        };
        const applyField = event => {
            event.stopPropagation();
            const field = event.currentTarget.dataset.depthControlField;
            const value = event.currentTarget.type === 'checkbox' ? event.currentTarget.checked : Number(event.currentTarget.value);
            setDepthMapControls(node, {[field]:value}, field);
            syncControls();
            renderPreview();
            notify(options, node, false);
            scheduleDepthMapControlApply(node, options);
        };
        overlay.querySelectorAll('[data-depth-control-field]').forEach(control => {
            control.addEventListener(control.type === 'checkbox' ? 'change' : 'input', applyField);
            control.addEventListener('pointerdown', event => event.stopPropagation());
        });
        overlay.querySelectorAll('[data-depth-control-preset]').forEach(button => button.addEventListener('click', event => {
            event.preventDefault(); event.stopPropagation();
            const preset = DEPTH_MAP_CONTROL_PRESETS[button.dataset.depthControlPreset];
            if(!preset) return;
            node.depthMapControls = normalizeDepthMapControls(preset.values);
            syncControls(); renderPreview(); notify(options, node, false); scheduleDepthMapControlApply(node, options, 120);
        }));
        overlay.querySelector('[data-depth-control-action="reset"]')?.addEventListener('click', event => {
            event.preventDefault(); event.stopPropagation();
            node.depthMapControls = normalizeDepthMapControls(DEFAULT_DEPTH_MAP_CONTROLS);
            syncControls(); renderPreview(); notify(options, node, false); scheduleDepthMapControlApply(node, options, 0);
        });
        overlay.querySelectorAll('[data-depth-control-action="close"]').forEach(button => button.addEventListener('click', event => {
            event.preventDefault(); event.stopPropagation(); closeDepthMapControls(node);
        }));
        overlay.addEventListener('click', event => { if(event.target === overlay) closeDepthMapControls(node); });
        overlay.addEventListener('pointerdown', event => event.stopPropagation());
        state.escapeHandler = event => {
            if(!overlay.isConnected){ document.removeEventListener('keydown', state.escapeHandler); state.escapeHandler = null; return; }
            if(event.key === 'Escape') closeDepthMapControls(node);
        };
        document.addEventListener('keydown', state.escapeHandler);
        syncControls();
        renderPreview();
        window.lucide?.createIcons?.({attrs:{'stroke-width':1.8}});
        overlay.querySelector('.depth-map-control-close')?.focus();
    }
    function poseReplicateInputRow(item, role, label, manual=false, optional=false){
        const count = Array.isArray(item) ? item.filter(entry => entry?.url).length : item?.url ? 1 : 0;
        const ready = count > 0;
        const state = manual ? `${count} 张手动图片` : ready ? `${count} 张已连接` : optional ? '可选输入' : '等待输入';
        return `<div class="pose-replicate-input-row ${ready ? 'has-input' : ''} ${manual ? 'is-manual' : ''}" data-pose-replicate-input-role="${role}">
            <span><i data-lucide="${ready ? 'circle-check' : 'circle-dashed'}"></i><strong>${esc(label)}</strong></span>
            <b class="${ready ? 'has-input' : ''}">${ready ? '<span class="pose-replicate-input-status-dot" aria-hidden="true"></span>' : ''}${state}</b>
        </div>`;
    }
    function poseReplicateComponentHtml(status){
        const state = String(status?.state || 'loading');
        if(status?.ready) return '';
        const progress = Math.max(0, Math.min(1, Number(status?.progress) || 0));
        const percent = Math.round(progress * 100);
        const downloaded = Number(status?.downloaded_bytes) || 0;
        const total = Number(status?.total_bytes) || 0;
        const source = String(status?.source_label || '');
        const stage = state === 'connection_error' ? '等待重新连接' : state === 'verifying' ? '校验中' : state === 'installing' ? '安装中' : state === 'smoke' ? 'smoke 验证中' : state === 'downloading' ? '下载中' : state === 'checking' ? '检查中' : state === 'failed' ? '安装失败' : state === 'unavailable' ? '暂不可安装' : '等待下载';
        const details = [total ? `${formatBytes(downloaded)} / ${formatBytes(total)}` : '', source, stage].filter(Boolean).join(' · ');
        const canInstall = state === 'connection_error' || (Boolean(status?.install_available) && !PERSON_DEPTH_ACTIVE_STATES.has(state));
        const action = state === 'connection_error' ? 'reconnect-person-depth' : state === 'failed' ? 'retry-person-depth' : 'install-person-depth';
        return `<div class="pose-replicate-component ${state}" data-person-depth-state="${esc(state)}">
            <div class="pose-replicate-component-head"><span>${esc(status?.message || '高精度人物深度组件尚未就绪')}</span><strong>${percent}%</strong></div>
            <div class="pose-replicate-progress" role="progressbar" aria-label="高精度人物深度组件进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><i style="width:${percent}%"></i></div>
            <div class="pose-replicate-component-detail"><span>${esc(details || '深度模式需要先安装高精度组件')}</span>${canInstall ? `<button type="button" data-special-action="${action}">${state === 'connection_error' ? '重新连接' : state === 'failed' ? '重试' : '下载'}</button>` : ''}</div>
        </div>`;
    }
    function activeDepthComponentHtml(){
        const status = activeDepthMapStatus();
        if(activeDepthMapMode() === 'person') return poseReplicateComponentHtml(status);
        if(status?.ready) return '';
        const progress = Math.max(0, Math.min(1, Number(status?.progress) || 0));
        const percent = Math.round(progress * 100);
        return `<div class="pose-replicate-component ${esc(status?.state || 'loading')}" data-professional-depth-state="${esc(status?.state || 'loading')}">
            <div class="pose-replicate-component-head"><span>${esc(status?.message || '完整画面深度模型正在准备')}</span><strong>${percent}%</strong></div>
            <div class="pose-replicate-progress" role="progressbar" aria-label="完整画面深度模型进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><i style="width:${percent}%"></i></div>
            <div class="pose-replicate-component-detail"><span>专业模式使用完整画面深度模型，准备完成后自动继续。</span></div>
        </div>`;
    }
    function poseReplicateProviderOptions(providers, selected){
        const items = Array.isArray(providers) ? providers : [];
        const exists = items.some(item => item?.id === selected);
        return `${!exists && selected ? `<option value="${esc(selected)}" selected>${esc(selected)}（未配置）</option>` : ''}${items.map(item => `<option value="${esc(item.id)}" ${item.id === selected ? 'selected' : ''}>${esc(item.name || item.id)}</option>`).join('')}`;
    }
    function poseReplicateModelOptions(providers, providerId, selected){
        const provider = (providers || []).find(item => item?.id === providerId);
        const models = Array.isArray(provider?.models) ? provider.models : [];
        const exists = models.includes(selected);
        return `${!exists && selected ? `<option value="${esc(selected)}" selected>${esc(selected)}（未配置）</option>` : ''}${models.map(value => `<option value="${esc(value)}" ${value === selected ? 'selected' : ''}>${esc(value)}</option>`).join('')}`;
    }
    function normalizePoseReplicateNode(node, options={}){
        const providers = Array.isArray(options.providers) ? options.providers : [];
        const modern = Number(node.poseReplicateSchemaVersion || 0) >= 2;
        if(!modern){
            node.poseReplicateMode = 'skeleton';
            node.poseReplicateRatio = node.poseReplicateRatio || '1:1';
            if(node.poseReplicatePrompt === DEFAULT_POSE_REPLICATE_PROMPT) node.poseReplicatePrompt = '';
        }
        node.poseReplicateMode = ['depth','skeleton'].includes(node.poseReplicateMode) ? node.poseReplicateMode : (modern ? 'depth' : 'skeleton');
        node.poseReplicateRatio = ['source','1:1','16:9','9:16','4:3','3:4','4:5'].includes(node.poseReplicateRatio) ? node.poseReplicateRatio : (modern ? 'source' : '1:1');
        node.poseReplicateResolution = ['1k','2k','4k'].includes(node.poseReplicateResolution) ? node.poseReplicateResolution : '2k';
        node.poseReplicateProvider = String(node.poseReplicateProvider || (modern ? 'shiying' : providers[0]?.id || ''));
        const provider = providers.find(item => item?.id === node.poseReplicateProvider);
        node.poseReplicateModel = String(node.poseReplicateModel || (modern ? 'gemini-3-pro-image-preview' : provider?.models?.[0] || ''));
        node.poseReplicatePrompt = String(node.poseReplicatePrompt || '');
        node.poseReplicateInputMode = node.poseReplicateInputMode === 'ports' ? 'ports' : 'compact';
        return node;
    }
    function poseReplicateInputModeHtml(node){
        const compact = node.poseReplicateInputMode !== 'ports';
        return `<div class="node-input-mode-switch" role="group" aria-label="一键复刻输入模式"><button type="button" data-pose-input-mode="compact" class="${compact ? 'active' : ''}" aria-pressed="${compact}">简洁模式</button><button type="button" data-pose-input-mode="ports" class="${!compact ? 'active' : ''}" aria-pressed="${!compact}">端口模式</button></div>`;
    }
    function syncPoseReplicateInputLayout(root, node){
        const compact = node.poseReplicateInputMode !== 'ports';
        root.dataset.poseInputMode = compact ? 'compact' : 'ports';
        const body = root.querySelector('[data-special-node="pose-replicate"]');
        if(body) body.dataset.inputMode = root.dataset.poseInputMode;
        root.querySelectorAll('[data-pose-input-mode]').forEach(button => {
            const active = button.dataset.poseInputMode === root.dataset.poseInputMode;
            button.classList.toggle('active', active); button.setAttribute('aria-pressed', String(active));
        });
        const box = root.getBoundingClientRect();
        const scale = root.offsetHeight ? box.height / root.offsetHeight : 1;
        if(!scale) return;
        root.querySelectorAll('.pose-role-port[data-input-role],.node-port.port-in[data-input-role]').forEach(port => {
            const role = port.dataset.inputRole;
            const anchor = compact ? root.querySelector(`[data-pose-replicate-slot="${role}"]`) : root.querySelector(`[data-pose-replicate-input-role="${role}"]`);
            if(!anchor) return;
            const rect = anchor.getBoundingClientRect();
            port.style.top = `${(rect.top + rect.height / 2 - box.top) / scale - (root.clientTop || 0)}px`;
        });
    }
    function poseReplicateBodyHtml(node, options={}){
        normalizePoseReplicateNode(node, options);
        const manualInputs = poseReplicateManualInputs(node);
        const action = manualInputs['pose-reference'] || (node.poseReferenceUrl ? {url:node.poseReferenceUrl} : null);
        const targets = Array.isArray(manualInputs['target-image']) && manualInputs['target-image'].length
            ? manualInputs['target-image']
            : (Array.isArray(node.targetImages) && node.targetImages.length
                ? node.targetImages.filter(item => item?.url)
                : node.targetImageUrl ? [{url:node.targetImageUrl, name:node.targetImageName || ''}] : []);
        const modelSubject = manualInputs['model-subject'] || (node.modelSubjectUrl ? {url:node.modelSubjectUrl} : null);
        const fabricDetail = manualInputs['fabric-detail'] || (node.fabricDetailUrl ? {url:node.fabricDetailUrl} : null);
        const patternDetail = manualInputs['pattern-detail'] || (node.patternDetailUrl ? {url:node.patternDetailUrl} : null);
        const scene = manualInputs.scene || (node.sceneUrl ? {url:node.sceneUrl} : null);
        const mode = node.poseReplicateMode;
        const control = mode === 'depth'
            ? (node.poseDepthUrl ? {url:node.poseDepthUrl} : null)
            : (node.poseSkeletonUrl ? {url:node.poseSkeletonUrl} : null);
        const status = mode === 'depth' ? (node.poseDepthStatus || 'idle') : (node.poseStatus || 'idle');
        const providers = Array.isArray(options.providers) ? options.providers : [];
        const provider = providers.find(item => item?.id === node.poseReplicateProvider);
        const modelReady = Boolean(provider && Array.isArray(provider.models) && provider.models.includes(node.poseReplicateModel));
        const componentReady = mode !== 'depth' || Boolean(activeDepthMapStatus()?.ready);
        const ready = Boolean(action?.url && control?.url && targets.length && componentReady && modelReady);
        const activeRuns = Math.max(0, Number(node.poseReplicateActiveRuns) || 0);
        const statusText = status === 'running'
            ? (mode === 'depth' ? `正在生成${activeDepthMapMode() === 'professional' ? '完整画面' : '人物'}深度图…` : (node.posePreparing || '正在自动提取动作骨架…'))
            : status === 'failed'
                ? (mode === 'depth' ? (node.poseDepthError || '高精度人物深度图生成失败') : (node.poseError || '动作骨架提取失败'))
                : ready
                    ? `${mode === 'depth' ? '深度图' : '骨架图'}和必需输入已就绪，可连续点击并发生成`
                    : !modelReady
                        ? '所选图片生成平台或模型尚未配置'
                        : action?.url && !control?.url
                            ? `目标图片已添加，等待${mode === 'depth' ? '深度图' : '骨架图'}提取`
                            : '请上传或连接目标图片和服装参考';
        const ratios = ['source','1:1','16:9','9:16','4:3','3:4','4:5'];
        const resolutions = ['1k','2k','4k'];
        return `<div class="special-node pose-replicate-special" data-special-node="pose-replicate" data-input-mode="${node.poseReplicateInputMode}">
            <div class="pose-replicate-input-list" aria-label="一键复刻输入端口">
                ${poseReplicateInputRow(action, 'pose-reference', '目标图片', Boolean(manualInputs['pose-reference']))}
                ${poseReplicateInputRow(targets, 'target-image', '服装参考', Boolean(manualInputs['target-image']))}
                ${poseReplicateInputRow(modelSubject, 'model-subject', '模特主体', Boolean(manualInputs['model-subject']), true)}
                ${poseReplicateInputRow(scene, 'scene', '场景', Boolean(manualInputs.scene), true)}
                ${poseReplicateInputRow(patternDetail, 'pattern-detail', targets.length > 1 ? '版型细节 · 仅单款' : '版型细节', Boolean(manualInputs['pattern-detail']), true)}
                ${poseReplicateInputRow(fabricDetail, 'fabric-detail', targets.length > 1 ? '面料细节 · 批量不生效' : '面料细节 · 仅单图', Boolean(manualInputs['fabric-detail']), true)}
            </div>
            <div class="pose-replicate-inputs">
                ${poseReplicateImageCard(action, 'pose-reference', '目标图片', 'person-standing', '上传目标图片', '将以此图生成深度图或骨架图', {editable:true, manual:Boolean(manualInputs['pose-reference'])})}
                ${poseReplicateTargetGrid(targets, Boolean(manualInputs['target-image']))}
                ${poseReplicateImageCard(modelSubject, 'model-subject', '模特主体 · 可选', 'user-round', '上传模特主体', undefined, {editable:true, manual:Boolean(manualInputs['model-subject'])})}
                ${poseReplicateImageCard(scene, 'scene', '场景 · 可选', 'image', '上传场景', undefined, {editable:true, manual:Boolean(manualInputs.scene)})}
                ${poseReplicateImageCard(patternDetail, 'pattern-detail', targets.length > 1 ? '版型细节 · 仅单款' : '版型细节 · 可选', 'scissors', '上传版型细节', '同款侧面或局部图，保留扣件、拼缝、口袋结构。', {editable:true, manual:Boolean(manualInputs['pattern-detail'])})}
                ${poseReplicateImageCard(fabricDetail, 'fabric-detail', targets.length > 1 ? '面料细节 · 批量不生效' : '面料细节 · 可选', 'layers', '上传面料细节', '单图基础深度换装；批量请逐款绑定细节。', {editable:true, manual:Boolean(manualInputs['fabric-detail'])})}
            </div>
            <div class="pose-replicate-control-panel">
                ${poseReplicateImageCard(control, 'control-map', mode === 'depth' ? '内部控制图 · 深度' : '内部控制图 · 骨架', status === 'running' ? 'loader-2' : mode === 'depth' ? 'scan-line' : 'activity', status === 'running' ? '控制图提取中' : status === 'failed' ? '提取失败' : '添加目标图片后自动生成', '内部生成，不占用输入端口')}
                ${mode === 'depth' ? activeDepthComponentHtml() : ''}
            </div>
            <div class="pose-status ${status}"><span class="pose-dot"></span><span>${esc(statusText)}</span></div>
            <textarea class="special-prompt pose-replicate-prompt" data-pose-replicate-field="poseReplicatePrompt" rows="3" placeholder="可选补充要求；留空使用固定模板，不调用 AI 助手">${esc(node.poseReplicatePrompt)}</textarea>
            <div class="pose-replicate-controls">
                <div class="pose-replicate-mode-group"><label><span>模式</span><select data-pose-replicate-field="poseReplicateMode"><option value="depth" ${mode === 'depth' ? 'selected' : ''}>深度图</option><option value="skeleton" ${mode === 'skeleton' ? 'selected' : ''}>骨架图</option></select></label><button type="button" class="pose-replicate-compact-button" data-special-action="pose-depth-controls" ${mode !== 'depth' || !control?.url || status === 'running' ? 'disabled' : ''}><i data-lucide="sliders-horizontal"></i><span>深度控制</span></button></div>
                <button type="button" class="pose-replicate-compact-button" data-pose-platform-trigger data-pose-providers="${esc(JSON.stringify(providers))}" aria-haspopup="dialog" aria-expanded="false" title="${esc(`${provider?.name || node.poseReplicateProvider} / ${node.poseReplicateModel}`)}"><span class="pose-replicate-platform-label">平台</span><span>${esc(provider?.name || node.poseReplicateProvider || '选择平台')}</span><i data-lucide="chevron-down"></i></button>
                <label><span>画幅</span><select data-pose-replicate-field="poseReplicateRatio">${ratios.map(value => `<option value="${value}" ${node.poseReplicateRatio === value ? 'selected' : ''}>${value === 'source' ? '自动（跟随原图）' : value}</option>`).join('')}</select></label>
                <label><span>分辨率</span><select data-pose-replicate-field="poseReplicateResolution">${resolutions.map(value => `<option value="${value}" ${node.poseReplicateResolution === value ? 'selected' : ''}>${value.toUpperCase()}</option>`).join('')}</select></label>
            </div>
            <div class="special-output-row pose-replicate-run-row">
                <span>${activeRuns ? `${activeRuns} 个复刻任务正在并发生成` : targets.length > 1 ? `将并发生成 ${targets.length} 款服装` : '生成结果将保存在同一个输出节点'}</span>
                <button type="button" class="special-primary" data-special-action="run-pose-replicate" ${ready ? '' : 'disabled'}><i data-lucide="wand-sparkles"></i><span>${targets.length > 1 ? `批量复刻 ${targets.length} 张` : '一键复刻'}</span></button>
            </div>
        </div>`;
    }

    const RELIGHT_DIRECTIONS = {
        left:['左侧主光','camera-left key light'], right:['右侧主光','camera-right key light'],
        top:['顶部光','top-down light'], bottom:['底部光','bottom-up light'],
        front:['正面柔光','frontal beauty light'], back:['逆光','backlight with controlled silhouette'],
        rim:['轮廓光','clean rim light around the subject']
    };
    const RELIGHT_MOODS = {
        natural:'自然真实光照', studio:'专业影棚布光', cinematic:'电影级层次光影',
        sunset:'日落金色时刻', night:'低调夜景照明', neon:'霓虹双色氛围'
    };
    const EDIT_RESOLUTIONS = ['1k','2k','4k'];
    const EDIT_QUALITIES = ['standard','high'];
    const EDIT_RATIOS = ['source','1:1','16:9','9:16','4:3','3:4','4:5'];
    function normalizeEditGeneration(node){
        node.editResolution = EDIT_RESOLUTIONS.includes(String(node.editResolution)) ? String(node.editResolution) : '2k';
        node.editQuality = EDIT_QUALITIES.includes(String(node.editQuality)) ? String(node.editQuality) : 'high';
        node.editRatio = EDIT_RATIOS.includes(String(node.editRatio)) ? String(node.editRatio) : 'source';
        node.editModel = String(node.editModel || '');
        return node;
    }
    function editGenerationControlsHtml(node){
        normalizeEditGeneration(node);
        return `<div class="special-settings-grid edit-generation-settings">
            <label><span>分辨率</span><select data-edit-field="editResolution"><option value="1k" ${node.editResolution === '1k' ? 'selected' : ''}>1K</option><option value="2k" ${node.editResolution === '2k' ? 'selected' : ''}>2K</option><option value="4k" ${node.editResolution === '4k' ? 'selected' : ''}>4K</option></select></label>
            <label><span>质量</span><select data-edit-field="editQuality"><option value="standard" ${node.editQuality === 'standard' ? 'selected' : ''}>标准</option><option value="high" ${node.editQuality === 'high' ? 'selected' : ''}>高质量</option></select></label>
            <label><span>输出画幅</span><select data-edit-field="editRatio"><option value="source" ${node.editRatio === 'source' ? 'selected' : ''}>跟随原图</option><option value="1:1" ${node.editRatio === '1:1' ? 'selected' : ''}>1:1</option><option value="16:9" ${node.editRatio === '16:9' ? 'selected' : ''}>16:9</option><option value="9:16" ${node.editRatio === '9:16' ? 'selected' : ''}>9:16</option><option value="4:3" ${node.editRatio === '4:3' ? 'selected' : ''}>4:3</option><option value="3:4" ${node.editRatio === '3:4' ? 'selected' : ''}>3:4</option><option value="4:5" ${node.editRatio === '4:5' ? 'selected' : ''}>4:5</option></select></label>
            <label class="edit-model-field"><span>模型覆盖</span><input type="text" value="${esc(node.editModel)}" data-edit-field="editModel" placeholder="留空使用画布默认模型"></label>
        </div>`;
    }
    function normalizeRelight(node){
        node.relightDirection = RELIGHT_DIRECTIONS[node.relightDirection] ? node.relightDirection : 'left';
        node.relightTemperature = clamp(Number.isFinite(Number(node.relightTemperature)) ? node.relightTemperature : 18, -100, 100);
        node.relightIntensity = clamp(Number.isFinite(Number(node.relightIntensity)) ? node.relightIntensity : 68, 10, 100);
        node.relightSoftness = ['soft','balanced','hard'].includes(node.relightSoftness) ? node.relightSoftness : 'balanced';
        node.relightMood = RELIGHT_MOODS[node.relightMood] ? node.relightMood : 'cinematic';
        node.relightPreserve = node.relightPreserve !== false;
        node.relightNotes = String(node.relightNotes || '');
        return node;
    }
    function relightTemperatureText(value){
        const number = Number(value) || 0;
        if(number <= -55) return '冷蓝 7600K';
        if(number <= -15) return '清冷 6500K';
        if(number < 15) return '中性 5600K';
        if(number < 55) return '暖光 4300K';
        return '金色 3200K';
    }
    function buildRelightPrompt(node){
        normalizeRelight(node);
        const direction = RELIGHT_DIRECTIONS[node.relightDirection];
        const softness = node.relightSoftness === 'soft' ? '大面积柔光、阴影边缘柔和' : node.relightSoftness === 'hard' ? '硬质聚光、阴影轮廓清晰' : '软硬平衡、明暗过渡自然';
        const intensity = node.relightIntensity >= 80 ? '高强度主光' : node.relightIntensity >= 45 ? '中等强度主光' : '低强度补光';
        const preserve = node.relightPreserve ? '以原图为严格结构约束，只允许光照相关像素发生变化；人物身份、产品造型、纹理、文字和构图必须保持一致。' : '允许为了合理受光而轻微调整局部细节，但不得改变主体身份和核心造型。';
        return [
            DEFAULT_RELIGHT_PROMPT,
            `主光方向：${direction[0]}（${direction[1]}）。`,
            `光照参数：${intensity}，强度 ${Math.round(node.relightIntensity)}%，${relightTemperatureText(node.relightTemperature)}，${softness}。`,
            `氛围目标：${RELIGHT_MOODS[node.relightMood]}。阴影方向、接触阴影、反射、高光和环境色必须符合统一的三维光照逻辑。`,
            preserve,
            node.relightNotes ? `补充要求：${node.relightNotes.trim()}` : ''
        ].filter(Boolean).join('\n');
    }
    function relightPreviewStatusText(source, output){
        if(output?.url) return `灯光重塑结果已就绪 · ${output.name || 'relight.png'}`;
        if(source?.url) return `已连接 ${source.name || '图片'} · 调整参数后点击生成`;
        return '连接或导入一张图片，预览会直接显示在节点内';
    }
    function updateRelightPreview(root, node, options, source){
        const output = outputItem(node);
        const item = output || source;
        const stage = root.querySelector('[data-relight-stage]') || root.querySelector('[data-edit-stage]');
        const image = root.querySelector('[data-relight-preview]') || root.querySelector('[data-edit-preview]');
        const empty = root.querySelector('[data-relight-empty]') || root.querySelector('[data-edit-empty]');
        const overlay = root.querySelector('[data-relight-overlay]');
        const badge = root.querySelector('[data-relight-chip]') || root.querySelector('[data-edit-badge]');
        const status = root.querySelector('[data-relight-status]');
        const sourceLabel = root.querySelector('[data-relight-source-label]');
        const outputLabel = root.querySelector('[data-relight-output-label]');
        if(image){
            if(item?.url){
                const originalUrl = String(item.url);
                let displayUrl = originalUrl;
                try { displayUrl = options.resolveUrl?.(originalUrl) || originalUrl; } catch(_) {}
                image.dataset.originalSrc = originalUrl;
                image.onerror = () => {
                    if(image.src && image.src !== originalUrl && image.dataset.previewFallback !== originalUrl){
                        image.dataset.previewFallback = originalUrl;
                        image.src = originalUrl;
                        return;
                    }
                    image.hidden = true;
                };
                image.dataset.previewFallback = '';
                image.src = displayUrl;
                image.hidden = false;
            } else {
                image.removeAttribute('src');
                image.removeAttribute('data-original-src');
                image.dataset.previewFallback = '';
                image.hidden = true;
                image.onerror = null;
            }
        }
        if(empty) empty.toggleAttribute('hidden', Boolean(item?.url));
        if(stage) stage.classList.toggle('has-source', Boolean(item?.url));
        if(overlay){
            overlay.hidden = !source?.url || Boolean(output?.url);
            const temperature = Number(node.relightTemperature || 0);
            const color = temperature < -10 ? '104,166,255' : temperature > 10 ? '255,178,92' : '255,244,222';
            overlay.style.setProperty('--relight-color', color);
            overlay.style.setProperty('--relight-opacity', String(0.12 + clamp(node.relightIntensity, 10, 100) / 220));
            overlay.dataset.direction = node.relightDirection;
        }
        if(badge) badge.textContent = output?.url ? 'API 结果' : (source?.url ? '连接预览' : '等待输入');
        if(status) status.textContent = relightPreviewStatusText(source, output);
        if(sourceLabel) sourceLabel.textContent = source?.url ? `源图 · ${source.name || '已连接'}` : '未连接图片';
        if(outputLabel) outputLabel.textContent = output?.url ? `结果 · ${output.name || 'relight.png'}` : '等待结果';
        const temp = root.querySelector('[data-relight-temperature]'), intensity = root.querySelector('[data-relight-intensity]');
        if(temp) temp.textContent = relightTemperatureText(node.relightTemperature);
        if(intensity) intensity.textContent = `${Math.round(node.relightIntensity)}%`;
    }
    function markRelightChanged(root, node, options, source){
        if(outputItem(node)?.url) clearOutputItem(node, options);
        const status = root.querySelector('[data-relight-status]');
        if(status) status.textContent = source?.url ? '参数已更新，点击生成新的灯光结果' : '请先连接或导入图片';
        updateRelightPreview(root, node, options, source);
        notify(options, node, false);
    }
    function relightBodyHtml(node){
        normalizeRelight(node);
        normalizeEditGeneration(node);
        const output = outputItem(node), preview = output?.url || node.relightSourceUrl || '';
        const directions = [['top','上'],['left','左'],['front','正'],['right','右'],['bottom','下'],['rim','轮廓'],['back','逆光']];
        return `<div class="special-node edit-special relight-special" data-special-node="relight">
            <input class="special-file-input" type="file" accept="image/*" data-special-file="relight" hidden>
            <div class="relight-preview-panel">
                <div class="special-edit-stage relight-preview-shell ${preview ? 'has-source' : ''}" data-edit-stage data-relight-stage>
                    <img class="relight-preview-image" data-edit-preview data-relight-preview src="${esc(preview)}" alt="灯光重塑预览" draggable="false" ${preview ? '' : 'hidden'}>
                    <div class="special-empty relight-preview-empty" data-edit-empty data-relight-empty ${preview ? 'hidden' : ''}><i data-lucide="sun-medium"></i><strong>连接或导入一张图片</strong><span>预览会直接显示在节点内</span></div>
                    <div class="relight-preview-overlay" data-relight-overlay ${preview && !output?.url ? '' : 'hidden'}></div>
                    <div class="special-edit-badge relight-preview-chip" data-edit-badge data-relight-chip>${output?.url ? 'API 结果' : '连接预览'}</div>
                </div>
                <div class="relight-preview-meta">
                    <span data-relight-source-label>${preview ? `源图 · ${esc(node.relightSourceName || '已连接')}` : '未连接图片'}</span>
                    <span data-relight-output-label>${output?.url ? `结果 · ${esc(output.name || 'relight.png')}` : '等待结果'}</span>
                </div>
            </div>
            <div class="special-toolbar">
                <button type="button" data-special-action="upload-relight"><i data-lucide="upload"></i><span>导入图片</span></button>
                <span class="special-model-hint"><i data-lucide="cloud-cog"></i>画布默认图片模型</span>
            </div>
            ${editGenerationControlsHtml(node)}
            <div class="relight-direction-pad" aria-label="主光方向">
                ${directions.map(([value,label]) => `<button type="button" data-relight-direction="${value}" class="${node.relightDirection === value ? 'active' : ''}">${label}</button>`).join('')}
            </div>
            <div class="special-settings-grid edit-settings-grid">
                <label><span>氛围</span><select data-edit-field="relightMood">${Object.entries(RELIGHT_MOODS).map(([value,label]) => `<option value="${value}" ${node.relightMood === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
                <label><span>光质</span><select data-edit-field="relightSoftness"><option value="soft" ${node.relightSoftness === 'soft' ? 'selected' : ''}>柔光</option><option value="balanced" ${node.relightSoftness === 'balanced' ? 'selected' : ''}>平衡</option><option value="hard" ${node.relightSoftness === 'hard' ? 'selected' : ''}>硬光</option></select></label>
                <label class="special-range"><span>色温</span><input type="range" min="-100" max="100" step="1" value="${node.relightTemperature}" data-edit-field="relightTemperature"><b data-relight-temperature>${esc(relightTemperatureText(node.relightTemperature))}</b></label>
                <label class="special-range"><span>强度</span><input type="range" min="10" max="100" step="1" value="${node.relightIntensity}" data-edit-field="relightIntensity"><b data-relight-intensity>${Math.round(node.relightIntensity)}%</b></label>
            </div>
            <label class="special-check"><input type="checkbox" data-edit-field="relightPreserve" ${node.relightPreserve ? 'checked' : ''}><span>严格保持人物/产品与构图不变</span></label>
            <textarea class="special-prompt" data-edit-field="relightNotes" rows="2" placeholder="可选：补充灯光颜色、窗影、舞台光等要求">${esc(node.relightNotes)}</textarea>
            <div class="special-output-row"><span data-relight-status>${output?.url ? `灯光重塑结果已就绪 · ${esc(output.name || 'relight.png')}` : '调整参数后点击生成，不会自动产生 API 费用'}</span><button type="button" class="special-primary" data-special-action="run-relight" ${node.specialRunning ? 'disabled' : ''}><i data-lucide="${node.specialRunning ? 'loader-2' : 'wand-sparkles'}"></i><span>${node.specialRunning ? '重塑中' : '生成重塑图'}</span></button></div>
        </div>`;
    }

    const ANGLE_ELEVATION_MIN = -45;
    const ANGLE_ELEVATION_MAX = 60;
    const ANGLE_AZIMUTHS = [
        [0,'正面','front view'],[45,'右前 45°','front-right quarter view'],[90,'右侧 90°','right side view'],[135,'右后 135°','back-right quarter view'],
        [180,'背面 180°','back view'],[225,'左后 225°','back-left quarter view'],[270,'左侧 270°','left side view'],[315,'左前 315°','front-left quarter view']
    ];
    const ANGLE_REFERENCE_CARDS = [
        {id:'front',label:'正面 / 平视',yawMin:-22.5,yawMax:22.5,elevationMin:-7,elevationMax:7,url:'/static/assets/camera-reference/angle-eye-front.png',pitchBand:'eye'},
        {id:'front-left',label:'左前 45° / 平视',yawMin:-67.5,yawMax:-22.5,elevationMin:-7,elevationMax:7,url:'/static/assets/camera-reference/angle-eye-front-left.png',pitchBand:'eye'},
        {id:'front-right',label:'右前 45° / 平视',yawMin:22.5,yawMax:67.5,elevationMin:-7,elevationMax:7,url:'/static/assets/camera-reference/angle-eye-front-right.png',pitchBand:'eye'},
        {id:'side-right',label:'右侧 / 平视',yawMin:67.5,yawMax:157.5,elevationMin:-7,elevationMax:7,url:'/static/assets/camera-reference/angle-eye-side-right.png',pitchBand:'eye'},
        {id:'back',label:'背面 / 平视',yawMin:157.5,yawMax:-157.5,elevationMin:-7,elevationMax:7,url:'/static/assets/camera-reference/angle-eye-back.png',pitchBand:'eye'},
        {id:'side-left',label:'左侧 / 平视',yawMin:-157.5,yawMax:-67.5,elevationMin:-7,elevationMax:7,url:'/static/assets/camera-reference/angle-eye-side-left.png',pitchBand:'eye'},
        {id:'pitch-minus45',label:'仰拍 / -45°',yawMin:-180,yawMax:180,elevationMin:-45,elevationMax:-38,url:'/static/assets/camera-reference/angle-pitch-minus45.png',pitchBand:'low',representativeElevation:-45},
        {id:'pitch-minus30',label:'仰拍 / -30°',yawMin:-180,yawMax:180,elevationMin:-37,elevationMax:-23,url:'/static/assets/camera-reference/angle-pitch-minus30.png',pitchBand:'low',representativeElevation:-30},
        {id:'pitch-minus15',label:'低机位 / -15°',yawMin:-180,yawMax:180,elevationMin:-22,elevationMax:-8,url:'/static/assets/camera-reference/angle-pitch-minus15.png',pitchBand:'low',representativeElevation:-15},
        {id:'pitch-plus15',label:'高机位 / +15°',yawMin:-180,yawMax:180,elevationMin:8,elevationMax:22,url:'/static/assets/camera-reference/angle-pitch-plus15.png',pitchBand:'elevated',representativeElevation:15},
        {id:'pitch-plus30',label:'俯视 / +30°',yawMin:-180,yawMax:180,elevationMin:23,elevationMax:37,url:'/static/assets/camera-reference/angle-pitch-plus30.png',pitchBand:'elevated',representativeElevation:30},
        {id:'pitch-plus45',label:'强俯视 / +45°',yawMin:-180,yawMax:180,elevationMin:38,elevationMax:52,url:'/static/assets/camera-reference/angle-pitch-plus45.png',pitchBand:'high',representativeElevation:45},
        {id:'pitch-plus60',label:'高俯视 / +60°',yawMin:-180,yawMax:180,elevationMin:53,elevationMax:60,url:'/static/assets/camera-reference/angle-pitch-plus60.png',pitchBand:'high',representativeElevation:60}
    ];
    function normalizeAngle(node){
        node.angleAzimuth = ((Number.isFinite(Number(node.angleAzimuth)) ? Number(node.angleAzimuth) : 45) % 360 + 360) % 360;
        // NBP 语义模式使用有符号水平角：左侧为负，右侧为正；保留 angleAzimuth 兼容旧画布。
        node.angleYaw = clamp(Number.isFinite(Number(node.angleYaw)) ? Number(node.angleYaw) : signedAngleAzimuth(node.angleAzimuth), -180, 180);
        node.angleAzimuth = (node.angleYaw + 360) % 360;
        node.angleElevation = clamp(Number.isFinite(Number(node.angleElevation)) ? node.angleElevation : 0, ANGLE_ELEVATION_MIN, ANGLE_ELEVATION_MAX);
        node.angleDistance = ['close','medium','wide'].includes(node.angleDistance) ? node.angleDistance : 'medium';
        node.angleLens = ['24','35','50','85'].includes(String(node.angleLens)) ? String(node.angleLens) : '50';
        node.angleSubject = ['person','product','scene'].includes(node.angleSubject) ? node.angleSubject : 'person';
        node.anglePreserve = node.anglePreserve !== false;
        node.angleGeometryMode = node.angleGeometryMode === 'none' ? 'none' : 'director3d';
        node.angleDepthUrl = String(node.angleDepthUrl || '');
        node.angleDepthName = String(node.angleDepthName || '');
        node.angleDirectorCaptureUrl = String(node.angleDirectorCaptureUrl || '');
        node.angleDirectorCaptureName = String(node.angleDirectorCaptureName || '');
        node.angleNotes = String(node.angleNotes || '');
        return node;
    }
    function nearestAzimuth(value){
        const normalized = ((Number(value) || 0) % 360 + 360) % 360;
        return ANGLE_AZIMUTHS.reduce((best, item) => {
            const delta = Math.min(Math.abs(item[0] - normalized), 360 - Math.abs(item[0] - normalized));
            return !best || delta < best.delta ? {item, delta} : best;
        }, null).item;
    }
    function angleElevationText(value){
        const number = Number(value) || 0;
        if(number <= -38) return ['强仰拍','strong low-angle shot'];
        if(number <= -23) return ['仰拍','low-angle shot'];
        if(number <= -8) return ['低机位','slight low-angle shot'];
        if(number <= 7) return ['平视','eye-level shot'];
        if(number <= 22) return ['轻微俯视','slight elevated shot'];
        if(number <= 37) return ['俯视','elevated shot'];
        if(number <= 52) return ['强俯视','high-angle shot'];
        return ['高俯视','steep high-angle shot'];
    }
    function angleControlSignature(node){
        return [Math.round(Number(node.angleYaw)||0),Math.round(Number(node.angleElevation)||0),node.angleDistance,node.angleLens,node.angleSubject,node.anglePreserve,node.angleNotes,node.angleGeometryMode,node.angleDepthUrl,node.angleDirectorCaptureUrl,node.editResolution,node.editQuality,node.editRatio,node.editModel].join('|');
    }
    function signedAngleAzimuth(value){
        const normalized = ((Number(value) || 0) % 360 + 360) % 360;
        return normalized > 180 ? normalized - 360 : normalized;
    }
    function angleOrbitInstruction(value){
        const offset = signedAngleAzimuth(value), magnitude = Math.abs(offset);
        if(magnitude < 0.5) return 'Keep the camera at Image 1 azimuth 0°. This is the original camera ray.';
        if(magnitude === 180) return 'Relocate the camera on a same-radius half-orbit to the physically opposite side of the subject. Do not rotate the subject or world.';
        const axis = offset > 0
            ? 'toward +X, Image 1’s camera-right basis'
            : 'toward -X, Image 1’s camera-left basis';
        return `Physically relocate the camera on a same-radius horizontal arc ${magnitude}° ${axis}. Aim at the same 3D target. Signed azimuth: ${offset > 0 ? '+' : ''}${offset}°. Move the camera, not the subject.`;
    }
    function angleParallaxInstruction(value){
        const offset = signedAngleAzimuth(value), magnitude = Math.abs(offset);
        if(magnitude < 0.5) return 'REQUIRED PROJECTION: Preserve Image 1 projection because the requested orbit is 0°.';
        if(magnitude === 180) return 'REQUIRED NEW PROJECTION: Show true reverse-side surfaces, reverse-camera occlusion and half-orbit depth ordering. A source-matching view is invalid.';
        const side = offset > 0 ? '+X-facing' : '-X-facing';
        const hiddenSide = offset > 0 ? '-X-facing' : '+X-facing';
        const parallax = offset > 0 ? 'screen-left' : 'screen-right';
        const viewClass = magnitude <= 45 ? 'quarter-orbit' : magnitude <= 90 ? 'side-orbit' : 'rear-quarter orbit';
        return `REQUIRED NEW PROJECTION: The ${viewClass} must be unmistakable. Reveal ${side} surfaces, hide more ${hiddenSide} surfaces, rebuild occlusions, and shift near layers toward ${parallax} relative to far layers. A source-matching or near-copy view is invalid.`;
    }
    function angleSubjectLock(subject){
        if(subject === 'product') return 'OBJECT CHIRALITY LOCK: Keep asymmetric parts on their physical side. Preserve controls, fasteners, labels, logos and readable non-reversed text.';
        if(subject === 'scene') return 'SCENE TOPOLOGY LOCK: Keep walls, windows, doors, mirrors, furniture and props at fixed world coordinates. Preserve adjacency; complete newly visible architecture conservatively.';
        return 'ANATOMICAL CHIRALITY LOCK: Preserve anatomical left/right, head/body/gaze direction, hair part, jewelry side, hand-to-prop assignment, grip and crossed-leg order. Keep the person motionless; let the new camera change facial and body occlusion.';
    }
    function angleDirectionText(value){
        const yaw = Number(value) || 0;
        if(Math.abs(yaw) < 0.5) return '正面';
        return yaw < 0 ? `左侧 ${Math.abs(Math.round(yaw))}°` : `右侧 ${Math.abs(Math.round(yaw))}°`;
    }
    function formatBytes(value){
        const bytes = Math.max(0, Number(value) || 0);
        if(bytes < 1024) return `${Math.round(bytes)}B`;
        const units = ['KB','MB','GB','TB'];
        let current = bytes / 1024, index = 0;
        while(current >= 1024 && index < units.length - 1){ current /= 1024; index += 1; }
        return `${current >= 100 ? Math.round(current) : current.toFixed(1)}${units[index]}`;
    }
    function activeDepthMapMode(){ return depthMapSettings.mode === 'person' ? 'person' : 'professional'; }
    function activeDepthMapStatus(){ return activeDepthMapMode() === 'professional' ? professionalDepthStatus : personDepthStatus; }
    function activeDepthMapModeLabel(){ return activeDepthMapMode() === 'professional' ? '专业模式' : '人物模式'; }
    function isDepthMapNode(node){ return node?.type === 'depthMap' || node?.specialType === 'depth-map'; }
    function depthMapInferenceSignature(){ return `${activeDepthMapMode()}|${depthMapSettings.modelPreference || 'auto'}`; }
    function depthMapSettingsSignature(){ return `${depthMapInferenceSignature()}|${depthMapControlSignature(depthMapSettings.controls)}`; }
    function notifyDepthMapBindings(options={}){
        personDepthBindings.forEach(binding => {
            const node = binding.node;
            if(isDepthMapNode(node)){
                node.depthMapControls = normalizeDepthMapControls(depthMapSettings.controls);
                node.depthMapSharedConfigSignature = depthMapSettingsSignature();
                if(options.modeChanged){
                    delete node.depthMapGeneratedSignature;
                    delete node.depthMapFailedSignature;
                }
                else if(depthMapBaseOutput(node)?.url) applyDepthMapControls(node, binding.options).catch(error => binding.options.toast?.(error.message || '共享深度参数应用失败'));
            }
            if(node?.poseReplicateMode === 'depth'){
                node.poseDepthSharedConfigSignature = depthMapSettingsSignature();
                if(options.modeChanged){
                    delete node.poseDepthSourceSignature;
                    delete node.poseDepthFailedSignature;
                }
                else applyPoseDepthGlobalControls(node, binding.options).catch(error => binding.options.toast?.(error.message || '一键复刻深度参数应用失败'));
            }
            try { notify(binding.options, node, true); } catch(_) {}
        });
    }
    async function refreshProfessionalDepthStatus(force=false){
        if(!force && professionalDepthUpdatedAt && Date.now() - professionalDepthUpdatedAt < 5000) return professionalDepthStatus;
        if(professionalDepthStatusPromise) return professionalDepthStatusPromise;
        professionalDepthStatusPromise = fetch('/api/depth/status', {cache:'no-store'})
            .then(async response => {
                if(!response.ok) throw new Error(await responseError(response, '完整画面深度模型状态读取失败'));
                professionalDepthStatus = await response.json();
                professionalDepthUpdatedAt = Date.now();
                notifyPersonDepthBindings();
                clearTimeout(professionalDepthPollTimer);
                if(['checking','downloading','installing'].includes(String(professionalDepthStatus?.state || ''))){
                    professionalDepthPollTimer = setTimeout(() => refreshProfessionalDepthStatus(true).catch(() => {}), 1500);
                }
                return professionalDepthStatus;
            })
            .catch(error => {
                professionalDepthStatus = {state:'failed', ready:false, progress:0, message:error.message || '完整画面深度模型状态读取失败'};
                professionalDepthUpdatedAt = Date.now();
                notifyPersonDepthBindings();
                return professionalDepthStatus;
            })
            .finally(() => { professionalDepthStatusPromise = null; });
        return professionalDepthStatusPromise;
    }
    async function refreshDepthMapSettings(force=false){
        if(depthMapSettingsLoaded && !force) return depthMapSettings;
        if(depthMapSettingsPromise && !force) return depthMapSettingsPromise;
        depthMapSettingsPromise = (window.ShiyinAppSettings
            ? window.ShiyinAppSettings.get({fresh:force})
            : fetch('/api/app-settings', {cache:'no-store'}))
            .then(async response => {
                if(!response.ok) throw new Error(await responseError(response, '深度图设置读取失败'));
                const data = await response.json();
                const previousInference = depthMapInferenceSignature();
                depthMapSettings = {
                    mode:data.depth_map_mode === 'person' ? 'person' : 'professional',
                    modelPreference:['quality','lite'].includes(data.depth_model_preference) ? data.depth_model_preference : 'auto',
                    controls:normalizeDepthMapControls(data.depth_map_controls || DEFAULT_DEPTH_MAP_CONTROLS)
                };
                depthMapSettingsLoaded = true;
                notifyDepthMapBindings({modeChanged:previousInference !== depthMapInferenceSignature()});
                if(activeDepthMapMode() === 'professional') refreshProfessionalDepthStatus(true).catch(() => {});
                else refreshPersonDepthStatus(true).catch(() => {});
                return depthMapSettings;
            })
            .catch(() => depthMapSettings)
            .finally(() => { depthMapSettingsPromise = null; });
        return depthMapSettingsPromise;
    }
    function applyDepthMapSettingsMessage(data){
        const previousInference = depthMapInferenceSignature();
        depthMapSettings = {
            mode:data?.mode === 'person' ? 'person' : 'professional',
            modelPreference:['quality','lite'].includes(data?.modelPreference) ? data.modelPreference : 'auto',
            controls:normalizeDepthMapControls(data?.controls || DEFAULT_DEPTH_MAP_CONTROLS)
        };
        depthMapSettingsLoaded = true;
        notifyDepthMapBindings({modeChanged:previousInference !== depthMapInferenceSignature()});
        if(activeDepthMapMode() === 'professional') refreshProfessionalDepthStatus(true).catch(() => {});
        else refreshPersonDepthStatus(true).catch(() => {});
    }
    function notifyPersonDepthBindings(){
        personDepthBindings.forEach(binding => {
            try { notify(binding.options, binding.node, true); } catch(_) {}
        });
    }
    function schedulePersonDepthPoll(){
        clearTimeout(personDepthPollTimer);
        personDepthPollTimer = 0;
        const disconnected = personDepthStatus?.state === 'connection_error';
        if(!disconnected && !PERSON_DEPTH_ACTIVE_STATES.has(String(personDepthStatus?.state || ''))) return;
        personDepthPollTimer = setTimeout(() => refreshPersonDepthStatus(true).catch(() => {}), disconnected ? 5000 : 1500);
    }
    function markPersonDepthConnectionError(error){
        personDepthStatus = {
            ...personDepthStatus,
            state:'connection_error',
            ready:false,
            message:error instanceof TypeError ? '无法连接本地深度服务，正在自动重连；请确认软件仍在运行' : (error.message || '深度服务状态读取失败，正在重试')
        };
        personDepthUpdatedAt = Date.now();
        notifyPersonDepthBindings();
        schedulePersonDepthPoll();
    }
    async function refreshPersonDepthStatus(force=false){
        if(!force && personDepthUpdatedAt && Date.now() - personDepthUpdatedAt < 5000) return personDepthStatus;
        if(personDepthStatusPromise) return personDepthStatusPromise;
        personDepthStatusPromise = fetch('/api/person-depth/component/status', {cache:'no-store'})
            .then(async response => {
                if(!response.ok) throw new Error(await responseError(response, '高精度人物深度组件状态读取失败'));
                personDepthStatus = await response.json();
                personDepthUpdatedAt = Date.now();
                notifyPersonDepthBindings();
                schedulePersonDepthPoll();
                maybeAutoInstallPersonDepth();
                return personDepthStatus;
            })
            .catch(error => {
                markPersonDepthConnectionError(error);
                return personDepthStatus;
            })
            .finally(() => { personDepthStatusPromise = null; });
        return personDepthStatusPromise;
    }
    function registerPersonDepthBinding(node, options){
        personDepthBindings.set(`${options.canvasKey || 'canvas'}:${node.id}`, {node, options});
        refreshDepthMapSettings(false).catch(() => {});
        const settingsSignature = depthMapSettingsSignature();
        if(isDepthMapNode(node) && node.depthMapSharedConfigSignature !== settingsSignature){
            node.depthMapControls = normalizeDepthMapControls(depthMapSettings.controls);
            node.depthMapSharedConfigSignature = settingsSignature;
            delete node.depthMapGeneratedSignature;
        }
        if(node?.poseReplicateMode === 'depth' && node.poseDepthSharedConfigSignature !== settingsSignature){
            node.poseDepthSharedConfigSignature = settingsSignature;
            delete node.poseDepthSourceSignature;
        }
        if(activeDepthMapMode() === 'professional') refreshProfessionalDepthStatus(false).catch(() => {});
        else refreshPersonDepthStatus(false).then(() => maybeAutoInstallPersonDepth(options)).catch(() => {});
    }
    async function installPersonDepthComponent(retry=false){
        if(personDepthInstallPromise) return personDepthInstallPromise;
        const endpoint = retry ? '/api/person-depth/component/retry' : '/api/person-depth/component/install';
        personDepthInstallPromise = fetch(endpoint, {method:'POST'})
            .then(async response => {
                if(!response.ok) throw new Error(await responseError(response, '高精度人物深度组件安装无法启动'));
                const data = await response.json();
                personDepthStatus = data.status || personDepthStatus;
                personDepthUpdatedAt = Date.now();
                notifyPersonDepthBindings();
                schedulePersonDepthPoll();
                return personDepthStatus;
            })
            .catch(error => {
                // POST 可能已被服务端接受；只恢复查询，不盲目重发安装。
                markPersonDepthConnectionError(error);
                throw error;
            })
            .finally(() => { personDepthInstallPromise = null; });
        return personDepthInstallPromise;
    }
    function maybeAutoInstallPersonDepth(options){
        if(personDepthAutoInstallAttempted || personDepthInstallPromise || !personDepthBindings.size) return;
        const state = String(personDepthStatus?.state || '');
        if(personDepthStatus?.ready || PERSON_DEPTH_ACTIVE_STATES.has(state) || !personDepthStatus?.install_available) return;
        if(!['idle','missing'].includes(state)) return;
        personDepthAutoInstallAttempted = true;
        installPersonDepthComponent(false).catch(error => options?.toast?.(error.message || '高精度人物深度组件自动下载无法启动'));
    }
    function closePersonDepthDialog(){
        document.querySelector('.person-depth-dialog-backdrop')?.remove();
    }
    function openPersonDepthDialog(options, retry=false){
        closePersonDepthDialog();
        const total = Number(personDepthStatus?.total_bytes) || 0;
        const backdrop = document.createElement('div');
        backdrop.className = 'person-depth-dialog-backdrop';
        backdrop.innerHTML = `<div class="person-depth-dialog" role="dialog" aria-modal="true" aria-labelledby="personDepthDialogTitle">
            <div class="person-depth-dialog-head"><div><strong id="personDepthDialogTitle">${retry ? '重试高精度人物深度组件' : '下载高精度人物深度组件'}</strong><span>${total ? `下载量 ${formatBytes(total)}` : '下载量与磁盘需求以正式组件清单为准'}</span></div><button type="button" data-person-depth-dialog-close aria-label="关闭"><i data-lucide="x"></i></button></div>
            <p>该系统级组件用于深度图节点和一键复刻的高精度姿势、体积、遮挡与自然褶皱控制。组件独立保存在软件数据目录，升级后继续复用；下载完成后还会执行 SHA-256、原子安装和小图 smoke 验证。</p>
            <div class="person-depth-dialog-actions"><button type="button" data-person-depth-dialog-close>稍后</button><button type="button" class="primary" data-person-depth-dialog-confirm>${retry ? '确认重试' : '确认下载'}</button></div>
        </div>`;
        backdrop.addEventListener('click', event => { if(event.target === backdrop) closePersonDepthDialog(); });
        backdrop.querySelectorAll('[data-person-depth-dialog-close]').forEach(button => button.addEventListener('click', closePersonDepthDialog));
        backdrop.querySelector('[data-person-depth-dialog-confirm]').addEventListener('click', async event => {
            const button = event.currentTarget;
            button.disabled = true; button.textContent = retry ? '正在重试…' : '正在启动…';
            try {
                await installPersonDepthComponent(retry);
                closePersonDepthDialog();
            } catch(error){
                button.disabled = false; button.textContent = retry ? '确认重试' : '确认下载';
                options.toast?.(error.message || '高精度人物深度组件安装无法启动');
            }
        });
        document.body.appendChild(backdrop);
        window.lucide?.createIcons?.({root:backdrop});
    }
    function angleReferenceCard(node){
        const yaw = signedAngleAzimuth(node?.angleYaw), elevation = Number(node?.angleElevation) || 0;
        const pitchCard = ANGLE_REFERENCE_CARDS.find(item => item.pitchBand !== 'eye'
            && elevation >= item.elevationMin && elevation <= item.elevationMax);
        if(pitchCard) return pitchCard;
        if(yaw >= 157.5 || yaw < -157.5) return ANGLE_REFERENCE_CARDS.find(item => item.id === 'back');
        return ANGLE_REFERENCE_CARDS.find(item => yaw >= item.yawMin && yaw < item.yawMax) || ANGLE_REFERENCE_CARDS[0];
    }
    function angleReferenceForNode(node){
        if(!node) return null;
        normalizeAngle(node);
        const card = angleReferenceCard(node);
        return card ? {url:card.url, name:card.url.split('/').pop() || `camera-reference-${card.id}.png`, kind:'image'} : null;
    }
    function buildAnglePrompt(node){
        normalizeAngle(node);
        const yaw = Math.round(Number(node.angleYaw) || 0);
        const azimuth = nearestAzimuth(node.angleAzimuth), elevation = angleElevationText(node.angleElevation);
        const distance = node.angleDistance === 'close' ? ['近景','close-up'] : node.angleDistance === 'wide' ? ['远景','wide shot'] : ['中景','medium shot'];
        const subject = node.angleSubject === 'product' ? 'the product and its asymmetric details' : node.angleSubject === 'scene' ? 'the same physical room and world layout' : 'the same person, identity and pose';
        const side = yaw < 0 ? 'camera-left' : yaw > 0 ? 'camera-right' : 'straight-on';
        const observerSide = yaw < 0 ? 'the subject’s anatomical LEFT side, looking diagonally across her body toward her RIGHT' : yaw > 0 ? 'the subject’s anatomical RIGHT side, looking diagonally across her body toward her LEFT' : 'straight in front of the subject';
        const screenOcclusion = yaw < 0
            ? 'her RIGHT shoulder is the near shoulder and must appear larger on image-left, while her LEFT shoulder recedes toward image-right'
            : yaw > 0
                ? 'her LEFT shoulder is the near shoulder and must appear larger on image-right, while her RIGHT shoulder recedes toward image-left'
                : 'both shoulders remain symmetric';
        const gazeInstruction = yaw < 0
            ? 'If the eyes are visible, gaze past the frame toward image-right and away from the lens; create no eye contact.'
            : yaw > 0
                ? 'If the eyes are visible, gaze past the frame toward image-left and away from the lens; create no eye contact.'
                : 'Keep the gaze neutral and away from the lens.';
        const view = yaw === 0 ? 'front view' : `${Math.abs(yaw)}-degree ${side} three-quarter view`;
        const elevationNumber = Math.round(Number(node.angleElevation) || 0);
        const elevationLock = elevationNumber <= -15
            ? `LOW-CAMERA PITCH LOCK: the camera is ${Math.abs(elevationNumber)} degrees below the subject and its optical axis points upward by ${Math.abs(elevationNumber)} degrees. This is a true low-angle view, never an eye-level view. The underside of the chin, lower planes of the torso and upward convergence of the legs must be visible; if the camera does not clearly look up, the requested view is wrong.`
            : elevationNumber >= 16
                ? `ELEVATED-CAMERA PITCH LOCK: the camera is ${elevationNumber} degrees above the subject and its optical axis points downward by ${elevationNumber} degrees. This is an elevated view, never an eye-level view. The top of the head, shoulder tops and top planes of the torso must be visible with physically plausible foreshortening; if these top planes are not visible, the requested view is wrong.`
                : '';
        const preserve = node.anglePreserve ? 'Keep identity, proportions, pose, clothing, materials, lighting and background consistent.' : 'Keep the design and world layout consistent while changing the viewpoint.';
        return [
            'CAMERA COORDINATE SYSTEM: Image 1 is the original reference; camera-right +X, left is camera-left and right is camera-right.',
            `Recreate ${subject} from a new camera position: ${view}. Place the camera at the same height and distance, ${elevation[1]}, ${distance[1]}, ${node.angleLens}mm perspective.`,
            angleOrbitInstruction(yaw),
            `OBSERVATION-SIDE ANCHOR: Place the camera on ${observerSide}; this is an observer/world coordinate, not a request to turn the subject. ${screenOcclusion}.`,
            `Show the target ${azimuth[2]} clearly; reveal the correct near-side surfaces and natural occlusion created by the camera move. Keep the horizon and perspective physically plausible.`,
            elevationLock,
            angleParallaxInstruction(yaw),
            angleSubjectLock(node.angleSubject),
            'RIGID SUBJECT LOCK: Keep the head, neck, shoulders, spine, hips, arms, hands and torso in the exact orientation and pose of Image 1. Keep the head yaw unchanged relative to the torso; a side view must come from camera relocation and occlusion, never from turning or twisting the person.',
            gazeInstruction,
            preserve,
            'CAMERA-ONLY CHANGE: Move the camera around a motionless subject and fixed world. Do not rotate, turn, twist, lean or re-pose the subject.',
            'WORLD COORDINATE LOCK: Preserve physical content, not Image 1 pixel positions. Each signed orbit is a new camera ray.',
            'MIRROR LOCK: Never flip, mirror or rotate Image 1; a source-matching or near-copy view is invalid.',
            'STYLE CONSISTENCY LOCK: Keep Image 1 color, lighting and material response consistent. COLOR MATCH CHECK: correct only global tone, never the camera viewpoint.',
            node.angleGeometryMode === 'director3d' && node.angleDirectorCaptureUrl ? 'GEOMETRY REFERENCE: Image 2 is a neutral 3D mannequin camera reference. Use it only for viewpoint direction, projection, framing and broad occlusion; ignore its identity, anatomy, pose, clothing and background. Preserve Image 1 identity, clothing, materials and world.' : '',
            'If a previous accepted angle is provided after the geometry reference, use it only as continuity reference.',
            node.angleNotes ? `Additional requirements: ${node.angleNotes.trim()}` : ''
        ].filter(Boolean).join('\n');
    }
    function angleBodyHtml(node){
        normalizeAngle(node);
        normalizeEditGeneration(node);
        const output = outputItem(node), preview = output?.url || node.angleSourceUrl || '', azimuth = nearestAzimuth(node.angleAzimuth), elevation = angleElevationText(node.angleElevation);
        return `<div class="special-node edit-special angle-special" data-special-node="angle">
            <input class="special-file-input" type="file" accept="image/*" data-special-file="angle" hidden>
            <div class="angle-control-shell">
                <div class="angle-orbit angle-viewport-3d" data-angle-orbit aria-label="三维机位视图">
                    <div class="angle-grid-3d"><i class="angle-grid-line grid-x"></i><i class="angle-grid-line grid-y"></i><i class="angle-grid-line grid-z"></i></div>
                    <div class="angle-axis horizontal"></div><div class="angle-axis vertical"></div>
                    <svg class="angle-camera-trajectory" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                        <ellipse data-angle-trajectory cx="50" cy="50" rx="42" ry="24"></ellipse>
                        <line data-angle-sightline x1="50" y1="50" x2="50" y2="26"></line>
                    </svg>
                    <div class="angle-world-3d" data-angle-world>
                        <div class="angle-subject-preview angle-subject-3d"><img data-edit-preview src="${esc(preview)}" alt="角度调整参考" draggable="false" ${preview ? '' : 'hidden'}><i data-lucide="box" data-angle-empty ${preview ? 'hidden' : ''}></i></div>
                        <div class="angle-ground-3d"></div>
                    </div>
                    <div class="angle-camera-marker" data-angle-marker><i data-lucide="camera"></i><span class="angle-camera-depth" data-angle-depth>前</span></div>
                    <span class="angle-front-label">正面 0°</span><span class="angle-back-label">背面 180°</span><span class="angle-left-label">左侧 270°</span><span class="angle-right-label">右侧 90°</span>
                </div>
                <div class="angle-readout"><strong data-angle-azimuth>水平 ${esc(angleDirectionText(node.angleYaw))} · ${azimuth[1]}</strong><span data-angle-elevation>俯仰 ${Math.round(node.angleElevation)}° · ${elevation[0]}</span><em>左侧为负角度，右侧为正角度；拖拽视图可微调机位</em></div>
                <div class="angle-reference-preview" data-angle-reference-preview><div class="angle-reference-preview-title"><span>3D 机位参考</span><b data-angle-reference-label>${esc(angleReferenceCard(node).label)}</b></div><div class="angle-reference-image-wrap"><img data-angle-reference-image src="${esc(angleReferenceCard(node).url)}" alt="${esc(angleReferenceCard(node).label)}" draggable="false"><span class="angle-reference-badge">Image 2</span></div><small>随水平角和俯仰区间切换</small></div>
            </div>
            ${editGenerationControlsHtml(node)}
            <div class="special-toolbar"><button type="button" data-special-action="upload-angle"><i data-lucide="upload"></i><span>导入图片</span></button><span class="special-model-hint"><i data-lucide="cloud-cog"></i>Nano Banana Pro 语义机位模式</span></div>
            <div class="angle-preset-row">${ANGLE_AZIMUTHS.map(item => `<button type="button" data-angle-preset="${item[0]}" class="${nearestAzimuth(node.angleAzimuth)[0] === item[0] ? 'active' : ''}">${item[0]}°</button>`).join('')}</div>
            <div class="special-settings-grid edit-settings-grid">
                <label><span>几何参考</span><select data-edit-field="angleGeometryMode"><option value="director3d" ${node.angleGeometryMode === 'director3d' ? 'selected' : ''}>3D参考图</option><option value="none" ${node.angleGeometryMode === 'none' ? 'selected' : ''}>无（仅语义）</option></select></label>
                <label class="special-range wide"><span>水平角（左负右正）</span><input type="range" min="-180" max="180" step="1" value="${Math.round(node.angleYaw)}" data-edit-field="angleYaw"></label>
                <label class="special-range wide"><span>俯仰角</span><input type="range" min="${ANGLE_ELEVATION_MIN}" max="${ANGLE_ELEVATION_MAX}" step="1" value="${node.angleElevation}" data-edit-field="angleElevation"></label>
                <label><span>景别</span><select data-edit-field="angleDistance"><option value="close" ${node.angleDistance === 'close' ? 'selected' : ''}>近景</option><option value="medium" ${node.angleDistance === 'medium' ? 'selected' : ''}>中景</option><option value="wide" ${node.angleDistance === 'wide' ? 'selected' : ''}>远景</option></select></label>
                <label><span>镜头</span><select data-edit-field="angleLens"><option value="24" ${node.angleLens === '24' ? 'selected' : ''}>24mm 广角</option><option value="35" ${node.angleLens === '35' ? 'selected' : ''}>35mm</option><option value="50" ${node.angleLens === '50' ? 'selected' : ''}>50mm 标准</option><option value="85" ${node.angleLens === '85' ? 'selected' : ''}>85mm 人像</option></select></label>
                <label><span>对象</span><select data-edit-field="angleSubject"><option value="person" ${node.angleSubject === 'person' ? 'selected' : ''}>人物</option><option value="product" ${node.angleSubject === 'product' ? 'selected' : ''}>产品/物体</option><option value="scene" ${node.angleSubject === 'scene' ? 'selected' : ''}>场景空间</option></select></label>
            </div>
            <label class="special-check"><input type="checkbox" data-edit-field="anglePreserve" ${node.anglePreserve ? 'checked' : ''}><span>严格锁定主体身份、造型与环境连续性</span></label>
            <textarea class="special-prompt" data-edit-field="angleNotes" rows="2" placeholder="可选：补充动作、视线或构图要求">${esc(node.angleNotes)}</textarea>
            <div class="angle-geometry-row"><span data-angle-geometry-status>${node.angleGeometryMode === 'director3d' ? `3D参考图已就绪 · ${esc(angleReferenceCard(node).label)}` : '当前未携带 3D 参考图'}</span></div>
            <div class="special-output-row"><span data-edit-status>${output?.url ? `新视角结果已就绪 · ${esc(output.name || 'angle.png')}` : '拖动圆环选机位，点击后才会调用 API'}</span><button type="button" class="special-primary" data-special-action="run-angle" ${node.specialRunning ? 'disabled' : ''}><i data-lucide="${node.specialRunning ? 'loader-2' : 'camera'}"></i><span>${node.specialRunning ? '生成中' : '生成新视角'}</span></button></div>
        </div>`;
    }

    function compile(gl, type, source){
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        if(!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) || 'WebGL shader failed');
        return shader;
    }
    function panoramaGl(canvas){
        const gl = canvas.getContext('webgl', {alpha:false, antialias:true, preserveDrawingBuffer:true});
        if(!gl) throw new Error('当前显卡或浏览器不支持全景取景');
        const vertex = compile(gl, gl.VERTEX_SHADER, `attribute vec2 p;varying vec2 v;void main(){v=p;gl_Position=vec4(p,0.,1.);}`);
        const fragment = compile(gl, gl.FRAGMENT_SHADER, `precision highp float;varying vec2 v;uniform sampler2D tex;uniform float aspect;uniform float tanHalf;uniform float yaw;uniform float pitch;const float PI=3.141592653589793;void main(){vec3 d=normalize(vec3(v.x*aspect*tanHalf,v.y*tanHalf,-1.));float cp=cos(pitch),sp=sin(pitch);d=vec3(d.x,cp*d.y-sp*d.z,sp*d.y+cp*d.z);float cy=cos(yaw),sy=sin(yaw);d=vec3(cy*d.x+sy*d.z,d.y,-sy*d.x+cy*d.z);float u=atan(d.x,-d.z)/(2.0*PI)+0.5;float vv=0.5-asin(clamp(d.y,-1.0,1.0))/PI;gl_FragColor=texture2D(tex,vec2(fract(u),clamp(vv,0.001,0.999)));}`);
        const program = gl.createProgram();
        gl.attachShader(program, vertex); gl.attachShader(program, fragment); gl.linkProgram(program);
        if(!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || 'WebGL program failed');
        gl.useProgram(program);
        const buffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,1,-1,-1,1,-1,1,1,-1,1,1]), gl.STATIC_DRAW);
        const pos = gl.getAttribLocation(program, 'p');
        gl.enableVertexAttribArray(pos); gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.uniform1i(gl.getUniformLocation(program, 'tex'), 0);
        return {canvas, gl, program, buffer, texture, image:null, signature:'', loading:'', drag:null, contextLost:false, disposed:false};
    }
    function disposePanoramaCanvas(canvas){
        const state = canvas ? panoramaStates.get(canvas) : null;
        if(!state || state.disposed) return false;
        state.disposed = true;
        state.drag = null;
        try {
            const {gl} = state;
            if(gl && !gl.isContextLost()){
                if(state.texture) gl.deleteTexture(state.texture);
                if(state.buffer) gl.deleteBuffer(state.buffer);
                if(state.program) gl.deleteProgram(state.program);
                gl.getExtension('WEBGL_lose_context')?.loseContext();
            }
        } catch(_) {}
        panoramaStates.delete(canvas);
        return true;
    }
    function disposePanoramasIn(root){
        if(!root) return 0;
        const canvases = [];
        if(root.matches?.('.special-panorama-canvas')) canvases.push(root);
        root.querySelectorAll?.('.special-panorama-canvas').forEach(canvas => canvases.push(canvas));
        return canvases.reduce((count, canvas) => count + (disposePanoramaCanvas(canvas) ? 1 : 0), 0);
    }
    async function loadImage(url, resolveUrl){
        const src = resolveUrl?.(url) || url;
        const image = new Image();
        image.crossOrigin = 'anonymous';
        await new Promise((resolve, reject) => {
            image.onload = resolve;
            image.onerror = () => reject(new Error('全景图片加载失败'));
            image.src = src;
        });
        return image;
    }
    function setPanoramaTexture(state, image){
        const {gl, texture} = state;
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
        state.image = image;
    }
    function aspectNumber(value){
        const [w,h] = String(value || '16:9').split(':').map(Number);
        return w > 0 && h > 0 ? w / h : 16 / 9;
    }
    function fitCanvas(canvas, overlay, node){
        const stage = canvas.closest('[data-panorama-stage]');
        const width = Math.max(240, Math.round(stage?.clientWidth || 480));
        const height = Math.max(150, Math.round(width / aspectNumber(node.panoramaAspect)));
        stage.style.aspectRatio = String(aspectNumber(node.panoramaAspect));
        if(canvas.width !== width) canvas.width = width;
        if(canvas.height !== height) canvas.height = height;
        if(overlay){ overlay.width = width; overlay.height = height; }
    }
    function drawMannequin(ctx, width, height, node){
        ctx.clearRect(0, 0, width, height);
        if(!node.mannequinEnabled) return;
        const scale = clamp(node.mannequinScale, 0.12, 0.7) * height;
        const x = clamp(node.mannequinX, 0.04, 0.96) * width;
        const groundY = clamp(node.mannequinY, 0.12, 0.96) * height;
        const headR = scale * 0.09;
        const shoulderY = groundY - scale * 0.72;
        const hipY = groundY - scale * 0.35;
        ctx.save();
        ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        ctx.shadowColor = 'rgba(0,0,0,.48)'; ctx.shadowBlur = Math.max(3, scale * 0.025);
        ctx.fillStyle = 'rgba(248,248,248,.88)';
        ctx.strokeStyle = 'rgba(35,35,35,.82)';
        ctx.lineWidth = Math.max(2, scale * 0.025);
        ctx.beginPath(); ctx.arc(x, groundY - scale * 0.86, headR, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x - scale*.13, shoulderY); ctx.lineTo(x + scale*.13, shoulderY); ctx.lineTo(x + scale*.1, hipY); ctx.lineTo(x - scale*.1, hipY); ctx.closePath(); ctx.fill(); ctx.stroke();
        ctx.lineWidth = Math.max(5, scale * 0.065);
        ctx.beginPath(); ctx.moveTo(x - scale*.11, shoulderY + scale*.04); ctx.lineTo(x - scale*.23, groundY - scale*.43); ctx.lineTo(x - scale*.18, groundY - scale*.25); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x + scale*.11, shoulderY + scale*.04); ctx.lineTo(x + scale*.23, groundY - scale*.43); ctx.lineTo(x + scale*.18, groundY - scale*.25); ctx.stroke();
        ctx.lineWidth = Math.max(6, scale * 0.075);
        ctx.beginPath(); ctx.moveTo(x - scale*.055, hipY); ctx.lineTo(x - scale*.075, groundY - scale*.16); ctx.lineTo(x - scale*.1, groundY); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x + scale*.055, hipY); ctx.lineTo(x + scale*.075, groundY - scale*.16); ctx.lineTo(x + scale*.1, groundY); ctx.stroke();
        ctx.shadowBlur = 0; ctx.fillStyle = 'rgba(24,24,24,.76)'; ctx.font = `700 ${Math.max(10, scale*.07)}px system-ui`; ctx.textAlign = 'center';
        ctx.fillText('位置参考', x, Math.min(height - 5, groundY + Math.max(13, scale*.1))); ctx.restore();
    }
    function renderPanorama(state, canvas, overlay, node){
        if(!state.image || state.disposed || state.contextLost || state.gl?.isContextLost?.()) return;
        fitCanvas(canvas, overlay, node);
        const {gl, program} = state;
        gl.viewport(0, 0, canvas.width, canvas.height); gl.useProgram(program);
        gl.uniform1f(gl.getUniformLocation(program, 'aspect'), canvas.width / Math.max(1, canvas.height));
        gl.uniform1f(gl.getUniformLocation(program, 'tanHalf'), Math.tan(clamp(node.panoramaFov, 35, 100) * Math.PI / 360));
        gl.uniform1f(gl.getUniformLocation(program, 'yaw'), Number(node.panoramaYaw || 0) * Math.PI / 180);
        gl.uniform1f(gl.getUniformLocation(program, 'pitch'), Number(node.panoramaPitch || 0) * Math.PI / 180);
        gl.drawArrays(gl.TRIANGLES, 0, 6); drawMannequin(overlay.getContext('2d'), overlay.width, overlay.height, node);
    }
    function updateAngleLabels(root, node){
        const yaw = root.querySelector('[data-yaw-label]'), pitch = root.querySelector('[data-pitch-label]'), fov = root.querySelector('[data-fov-label]');
        if(yaw) yaw.textContent = `${Math.round(node.panoramaYaw)}°`; if(pitch) pitch.textContent = `${Math.round(node.panoramaPitch)}°`; if(fov) fov.textContent = `${Math.round(node.panoramaFov)}°`;
    }
    async function ensurePanoramaSource(root, state, node, options){
        const source = panoramaSource(node, options), signature = sourceSignature(source), empty = root.querySelector('[data-panorama-empty]');
        empty?.classList.toggle('hidden', Boolean(signature));
        if(!signature || state.signature === signature || state.loading === signature) return;
        state.loading = signature;
        try {
            const image = await loadImage(source.url, options.resolveUrl);
            if(state.loading !== signature) return;
            setPanoramaTexture(state, image); state.signature = signature;
            renderPanorama(state, root.querySelector('.special-panorama-canvas'), root.querySelector('.special-overlay-canvas'), node);
        } catch(error) { options.toast?.(error.message || '全景图片加载失败'); }
        finally { if(state.loading === signature) state.loading = ''; }
    }
    async function exportReference(root, state, node){
        if(!state.image || state.disposed || state.contextLost || state.gl?.isContextLost?.()) throw new Error('全景取景器正在恢复，请稍后重试');
        const [width,height] = String(node.panoramaResolution || '1280x720').split('x').map(Number);
        const canvas = root.querySelector('.special-panorama-canvas'), overlay = root.querySelector('.special-overlay-canvas');
        const old = {w:canvas.width,h:canvas.height,ow:overlay.width,oh:overlay.height};
        try {
            canvas.width = Math.max(320, width || 1280); canvas.height = Math.max(320, height || 720); overlay.width = canvas.width; overlay.height = canvas.height;
            const {gl, program} = state;
            gl.viewport(0, 0, canvas.width, canvas.height); gl.useProgram(program);
            gl.uniform1f(gl.getUniformLocation(program, 'aspect'), canvas.width / canvas.height);
            gl.uniform1f(gl.getUniformLocation(program, 'tanHalf'), Math.tan(clamp(node.panoramaFov, 35, 100) * Math.PI / 360));
            gl.uniform1f(gl.getUniformLocation(program, 'yaw'), Number(node.panoramaYaw || 0) * Math.PI / 180);
            gl.uniform1f(gl.getUniformLocation(program, 'pitch'), Number(node.panoramaPitch || 0) * Math.PI / 180);
            gl.drawArrays(gl.TRIANGLES, 0, 6); drawMannequin(overlay.getContext('2d'), overlay.width, overlay.height, node);
            const merged = document.createElement('canvas'); merged.width = canvas.width; merged.height = canvas.height;
            const ctx = merged.getContext('2d'); ctx.drawImage(canvas, 0, 0); ctx.drawImage(overlay, 0, 0);
            const blob = await new Promise(resolve => merged.toBlob(resolve, 'image/png'));
            if(!blob) throw new Error('参考图合成失败');
            const file = await uploadBlob(blob, `panorama-reference-${Date.now()}.png`); file.natural_w = merged.width; file.natural_h = merged.height;
            return file;
        } finally {
            if(!state.disposed){
                canvas.width = old.w; canvas.height = old.h; overlay.width = old.ow; overlay.height = old.oh;
                renderPanorama(state, canvas, overlay, node);
            }
        }
    }
    function notify(options, node, render=false){ options.onChange?.(node, {render}); }
    function bindPanorama(root, node, options={}){
        if(!root || !node) return;
        normalizePanorama(node);
        const canvas = root.querySelector('.special-panorama-canvas'), overlay = root.querySelector('.special-overlay-canvas');
        if(!canvas || !overlay) return;
        let state;
        try { state = panoramaStates.get(canvas) || panoramaGl(canvas); } catch(error){ options.toast?.(error.message); return; }
        panoramaStates.set(canvas, state); ensurePanoramaSource(root, state, node, options);
        const renderNow = () => { renderPanorama(state, canvas, overlay, node); updateAngleLabels(root, node); };
        canvas.addEventListener('webglcontextlost', event => {
            if(state.disposed) return;
            event.preventDefault();
            state.contextLost = true;
        });
        canvas.addEventListener('webglcontextrestored', () => {
            if(state.disposed || !canvas.isConnected) return;
            const image = state.image, signature = state.signature;
            try {
                const restored = panoramaGl(canvas);
                Object.assign(state, restored, {image:null, signature, loading:''});
                if(image) setPanoramaTexture(state, image);
                renderNow();
            } catch(error){ options.toast?.(error.message || '全景取景器恢复失败'); }
        });
        const panoramaFileInput = root.querySelector('[data-special-file="panorama"]');
        if(panoramaFileInput) panoramaFileInput.onchange = async () => {
            const selected=panoramaFileInput.files?.[0];
            const preview=selected?window.CanvasUploadPreview?.local(selected):null;
            panoramaFileInput.disabled=true;
            if(preview?.urls[0]){state.signature='';void ensurePanoramaSource(root,state,{...node,panoramaSourceUrl:preview.urls[0],panoramaSourceName:selected.name},options).catch(()=>{});}
            try {
                const file = await uploadFile(selected);
                node.panoramaSourceUrl = file.url; node.panoramaSourceName = file.name || 'panorama.png';
                node.panoramaSourceWidth = file.natural_w || 0; node.panoramaSourceHeight = file.natural_h || 0;
                state.signature = ''; await ensurePanoramaSource(root, state, node, options); notify(options, node, true);preview?.finish();
            } catch(error){preview?.finish(true);state.signature='';void ensurePanoramaSource(root,state,node,options);options.toast?.(error.message);}
            finally { panoramaFileInput.value = '';panoramaFileInput.disabled=false; }
        };
        root.querySelectorAll('[data-special-field]').forEach(control => {
            control.addEventListener('pointerdown', e => e.stopPropagation());
            control.addEventListener(control.matches('textarea,input[type="range"]') ? 'input' : 'change', e => {
                e.stopPropagation(); const key = control.dataset.specialField; let value = control.value;
                if(key === 'panoramaFov') value = clamp(value, 35, 100); if(key === 'mannequinScale') value = clamp(value, 12, 70) / 100;
                node[key] = value; renderNow(); notify(options, node, false);
            });
        });
        root.querySelectorAll('[data-special-action]').forEach(button => {
            button.addEventListener('pointerdown', e => e.stopPropagation());
            button.addEventListener('click', async e => {
                e.preventDefault(); e.stopPropagation(); const action = button.dataset.specialAction;
                try {
                    if(action === 'upload-panorama'){
                        panoramaFileInput?.click(); return;
                    }
                    if(action === 'generate-panorama'){
                        if(!options.generatePanorama) throw new Error('当前画布未配置全景生成模型');
                        node.panoramaGenerating = true; notify(options, node, true);
                        const file = await options.generatePanorama(node, node.panoramaPrompt || DEFAULT_PANORAMA_PROMPT);
                        if(!file?.url) throw new Error('全景生成没有返回图片');
                        node.panoramaSourceUrl = file.url; node.panoramaSourceName = file.name || 'generated-panorama.png'; node.panoramaSourceWidth = file.natural_w || 0; node.panoramaSourceHeight = file.natural_h || 0; node.panoramaGenerating = false; notify(options, node, true); return;
                    }
                    if(action === 'toggle-mannequin'){ node.mannequinEnabled = !node.mannequinEnabled; renderNow(); notify(options, node, true); return; }
                    if(action === 'reset-view'){ node.panoramaYaw = 0; node.panoramaPitch = 0; node.panoramaFov = 72; renderNow(); notify(options, node, true); return; }
                    if(action === 'export-reference'){
                        node.panoramaExporting = true; button.disabled = true; const file = await exportReference(root, state, node);
                        node.panoramaExporting = false; setOutputItem(node, file, options); notify(options, node, true); options.toast?.('位置参考图已生成，可连接到下游节点');
                    }
                } catch(error){ node.panoramaGenerating = false; node.panoramaExporting = false; notify(options, node, true); options.toast?.(error.message || '操作失败'); }
            });
        });
        canvas.addEventListener('pointerdown', e => {
            if(e.button !== 0 || !state.image) return; e.preventDefault(); e.stopPropagation(); canvas.setPointerCapture?.(e.pointerId);
            const rect = canvas.getBoundingClientRect(), nx = (e.clientX - rect.left) / Math.max(1, rect.width), ny = (e.clientY - rect.top) / Math.max(1, rect.height);
            const mannequinHit = node.mannequinEnabled && Math.abs(nx - node.mannequinX) < node.mannequinScale * .28 && Math.abs(ny - node.mannequinY + node.mannequinScale * .42) < node.mannequinScale * .55;
            state.drag = {x:e.clientX,y:e.clientY,yaw:Number(node.panoramaYaw)||0,pitch:Number(node.panoramaPitch)||0,mannequin:mannequinHit,pointerId:e.pointerId,moved:false};
        });
        canvas.addEventListener('pointermove', e => {
            if(!state.drag || state.drag.pointerId !== e.pointerId) return; e.preventDefault(); e.stopPropagation(); const rect = canvas.getBoundingClientRect();
            state.drag.moved = state.drag.moved || Math.abs(e.clientX - state.drag.x) + Math.abs(e.clientY - state.drag.y) > 3;
            if(state.drag.mannequin){ node.mannequinX = clamp((e.clientX - rect.left) / Math.max(1, rect.width), .04, .96); node.mannequinY = clamp((e.clientY - rect.top) / Math.max(1, rect.height), .12, .96); }
            else { node.panoramaYaw = state.drag.yaw - (e.clientX - state.drag.x) * .2; node.panoramaPitch = clamp(state.drag.pitch + (e.clientY - state.drag.y) * .18, -85, 85); }
            renderNow();
        });
        const finish = e => { if(!state.drag) return; canvas.releasePointerCapture?.(state.drag.pointerId); state.lastDragMoved = Boolean(state.drag.moved); state.drag = null; notify(options, node, false); e?.stopPropagation?.(); };
        canvas.addEventListener('pointerup', finish); canvas.addEventListener('pointercancel', finish);
        canvas.addEventListener('click', e => { if(state.lastDragMoved){ state.lastDragMoved = false; return; } if(!node.mannequinEnabled) return; const rect = canvas.getBoundingClientRect(); node.mannequinX = clamp((e.clientX - rect.left) / Math.max(1, rect.width), .04, .96); node.mannequinY = clamp((e.clientY - rect.top) / Math.max(1, rect.height), .12, .96); renderNow(); notify(options, node, false); e.stopPropagation(); });
        canvas.addEventListener('wheel', e => { if(!state.image) return; e.preventDefault(); e.stopPropagation(); node.panoramaFov = clamp(Number(node.panoramaFov || 72) + Math.sign(e.deltaY) * 3, 35, 100); const slider = root.querySelector('[data-special-field="panoramaFov"]'); if(slider) slider.value = node.panoramaFov; renderNow(); notify(options, node, false); }, {passive:false});
        window.requestAnimationFrame(renderNow);
    }

    function sleep(milliseconds){ return new Promise(resolve => setTimeout(resolve, milliseconds)); }
    async function waitForPoseModel(node, options){
        const startedAt = Date.now();
        while(Date.now() - startedAt < DWPOSE_MODEL_WAIT_TIMEOUT_MS){
            const response = await fetch('/api/dwpose/status', {cache:'no-store'});
            if(!response.ok) throw new Error(await responseError(response, 'DWPose 模型状态读取失败'));
            const status = await response.json();
            if(status?.ready) return;
            if(status?.state === 'failed') throw new Error(status.message || 'DWPose 模型下载失败，请重新提取');
            const progress = Math.max(0, Math.min(1, Number(status?.progress) || 0));
            const progressText = progress > 0 ? ` ${Math.round(progress * 100)}%` : '';
            const message = String(status?.message || '正在准备 DWPose 模型');
            const nextLabel = `${message}${progressText}，完成后将自动提取骨架`;
            if(node.posePreparing !== nextLabel){ node.posePreparing = nextLabel; notify(options, node, true); }
            await sleep(window.StudioRouteActivity?.isActive() === false ? 15000 : 1500);
        }
        throw new Error('DWPose 模型准备超时，请检查网络后重新提取');
    }
    async function runPose(node, options, force=false){
        const source = poseSource(node, options, options.poseInputRole || ''), signature = sourceSignature(source);
        const currentOutput = options.getPoseOutput?.(node) || outputItem(node);
        if(!signature) return; if(!force && node.poseSourceSignature === signature && currentOutput?.url) return currentOutput;
        const taskKey = `${options.canvasKey || 'canvas'}:${node.id}`; if(poseTasks.has(taskKey)) return poseTasks.get(taskKey);
        const task = (async () => {
            node.poseStatus = 'running'; node.poseError = ''; node.posePreparing = ''; notify(options, node, true);
            try {
                const sourceUrl = options.resolveUrl?.(source.url) || source.url, imageResponse = await fetch(sourceUrl);
                if(!imageResponse.ok) throw new Error('人物图片读取失败');
                const imageBlob = await imageResponse.blob(), form = new FormData(); form.append('file', imageBlob, source.name || 'pose-source.png');
                let response = await fetch('/api/dwpose/detect', {method:'POST', body:form});
                if(response.status === 503){
                    await waitForPoseModel(node, options);
                    node.posePreparing = ''; notify(options, node, true);
                    const retryForm = new FormData(); retryForm.append('file', imageBlob, source.name || 'pose-source.png');
                    response = await fetch('/api/dwpose/detect', {method:'POST', body:retryForm});
                }
                if(!response.ok) throw new Error(await responseError(response, 'DWPose 动作提取失败'));
                const people = Number(response.headers.get('X-DWPose-People') || 0), outputWidth = Number(response.headers.get('X-DWPose-Width') || 0), outputHeight = Number(response.headers.get('X-DWPose-Height') || 0), blob = await response.blob(), file = await uploadBlob(blob, `dwpose-${Date.now()}.png`);
                file.natural_w = outputWidth || file.width || source.natural_w || 0; file.natural_h = outputHeight || file.height || source.natural_h || 0; node.poseSourceSignature = signature; delete node.poseFailedSignature; node.posePeople = people; node.poseStatus = 'done'; node.poseError = ''; node.posePreparing = '';
                if(options.setPoseOutput) options.setPoseOutput(node, file);
                else setOutputItem(node, file, options);
                notify(options, node, true); options.toast?.(people > 0 ? `已提取 ${people} 人骨架` : '未检测到人物，已输出空骨架图'); return file;
            } catch(error) { node.poseStatus = 'failed'; node.poseFailedSignature = signature; node.poseError = error.message || '动作提取失败'; node.posePreparing = ''; notify(options, node, true); throw error; }
            finally { poseTasks.delete(taskKey); }
        })();
        poseTasks.set(taskKey, task); return task;
    }
    function bindPose(root, node, options={}){
        if(!root || !node) return;
        const poseFileInput = root.querySelector('[data-special-file="dwpose"]');
        if(poseFileInput) poseFileInput.onchange = async () => {
            const preview=window.CanvasUploadPreview?.card(root,'.pose-preview',poseFileInput.files?.[0]);
            poseFileInput.disabled=true;
            try {
                const file = await uploadFile(poseFileInput.files?.[0]);
                await window.CanvasUploadPreview?.preload(file.url);
                node.poseSourceUrl = file.url; node.poseSourceName = file.name || 'pose-source.png';
                node.poseSourceWidth = file.natural_w || 0; node.poseSourceHeight = file.natural_h || 0;
                node.poseStatus = 'idle'; node.poseError = ''; delete node.poseSourceSignature; delete node.poseFailedSignature; notify(options, node, true);preview?.finish();
                runPose(node, options, true).catch(error => options.toast?.(error.message));
            } catch(error){preview?.finish(true); options.toast?.(error.message); }
            finally { poseFileInput.value = '';poseFileInput.disabled=false; }
        };
        root.querySelectorAll('[data-special-action]').forEach(button => {
            button.addEventListener('pointerdown', e => e.stopPropagation());
            button.addEventListener('click', async e => {
                e.preventDefault(); e.stopPropagation(); const action = button.dataset.specialAction;
                if(action === 'upload-pose'){
                    poseFileInput?.click(); return;
                }
                if(action === 'retry-pose'){ delete node.poseSourceSignature; runPose(node, options, true).catch(error => options.toast?.(error.message)); }
                if(action === 'export-pose'){
                    const item = outputItem(node);
                    if(!item?.url){ options.toast?.('请先完成骨架提取'); return; }
                    if(!options.createOutputNode){ options.toast?.('当前画布不支持创建输出节点'); return; }
                    try {
                        const outputNode = await options.createOutputNode(node, item);
                        if(!outputNode) throw new Error('输出节点创建失败');
                        node.poseOutputNodeId = outputNode.id || '';
                        notify(options, node, false);
                        options.toast?.('骨架参考图已导出到输出节点，可继续连接下一个节点');
                    } catch(error){ options.toast?.(error.message || '骨架图导出失败'); }
                }
            });
        });
        const currentSignature = sourceSignature(poseSource(node, options));
        if(node.poseStatus !== 'failed' || node.poseFailedSignature !== currentSignature) runPose(node, options, false).catch(() => {});
    }

    function poseReplicateInput(node, options, role){
        return poseReplicateManualInput(node, role) || options.getInputImage?.(node, role) || null;
    }
    function uniquePoseReplicateImages(items){
        const seen = new Set();
        return (Array.isArray(items) ? items : []).filter(item => {
            const url = String(item?.url || '');
            if(!url || seen.has(url)) return false;
            seen.add(url);
            return true;
        }).slice(0, POSE_REPLICATE_TARGET_MAX).map(item => ({...item, kind:'image'}));
    }
    function poseReplicateInputs(node, options, role){
        const manual = poseReplicateManualInputList(node, role);
        if(manual.length) return uniquePoseReplicateImages(manual);
        const connected = options.getInputImages?.(node, role);
        if(Array.isArray(connected) && connected.length) return uniquePoseReplicateImages(connected);
        const single = options.getInputImage?.(node, role);
        return single?.url ? [{...single, kind:'image'}] : [];
    }
    function setPoseReplicateManualInput(node, role, item){
        if(!POSE_REPLICATE_INPUT_ROLES.includes(role) || !item?.url) return false;
        node.poseReplicateManualInputs = {...poseReplicateManualInputs(node), [role]:{...item, kind:'image'}};
        return true;
    }
    function setPoseReplicateManualInputs(node, role, items){
        if(role !== 'target-image') return false;
        const normalized = uniquePoseReplicateImages(items);
        const next = {...poseReplicateManualInputs(node)};
        if(normalized.length) next[role] = normalized;
        else delete next[role];
        node.poseReplicateManualInputs = next;
        return true;
    }
    function removePoseReplicateManualInput(node, role, index=-1){
        const current = poseReplicateManualInputs(node);
        if(!current[role]) return false;
        const next = {...current};
        if(role === 'target-image' && Array.isArray(current[role]) && index >= 0){
            const remaining = current[role].filter((_, itemIndex) => itemIndex !== index);
            if(remaining.length) next[role] = remaining;
            else delete next[role];
        } else delete next[role];
        node.poseReplicateManualInputs = next;
        return true;
    }
    function assignPoseReplicateInput(node, role, item){
        const prefixes = {
            'pose-reference':'poseReference',
            'target-image':'targetImage',
            'fabric-detail':'fabricDetail',
            'pattern-detail':'patternDetail',
            'model-subject':'modelSubject',
            'scene':'scene'
        };
        const prefix = prefixes[role];
        if(!prefix) return false;
        const previous = node[`${prefix}Signature`] || '';
        const next = sourceSignature(item);
        node[`${prefix}Signature`] = next;
        node[`${prefix}Url`] = item?.url || '';
        node[`${prefix}Name`] = item?.name || '';
        node[`${prefix}Width`] = item?.natural_w || item?.width || 0;
        node[`${prefix}Height`] = item?.natural_h || item?.height || 0;
        return previous !== next;
    }
    function assignPoseReplicateTargets(node, items){
        const targets = uniquePoseReplicateImages(items);
        const previous = String(node.targetImagesSignature || '');
        const next = targets.map(sourceSignature).join('||');
        node.targetImagesSignature = next;
        node.targetImages = targets;
        assignPoseReplicateInput(node, 'target-image', targets[0] || null);
        return previous !== next;
    }
    function clearPoseReplicateControls(node){
        const editor = poseDepthEditors.get(node);
        if(editor){
            const state = depthMapControlState(editor);
            state.revision += 1;
            clearTimeout(state.timer);
            closeDepthMapControls(editor);
            poseDepthEditors.delete(node);
        }
        node.poseSkeletonUrl = '';
        node.poseSkeletonName = '';
        node.poseSkeletonWidth = 0;
        node.poseSkeletonHeight = 0;
        delete node.poseSourceSignature;
        delete node.poseFailedSignature;
        node.poseStatus = 'idle';
        node.poseError = '';
        node.posePreparing = '';
        node.poseDepthUrl = '';
        node.poseDepthName = '';
        node.poseDepthWidth = 0;
        node.poseDepthHeight = 0;
        node.poseDepthBaseUrl = '';
        node.poseDepthBaseName = '';
        node.poseDepthBaseWidth = 0;
        node.poseDepthBaseHeight = 0;
        delete node.poseDepthAppliedControlSignature;
        delete node.poseDepthSourceSignature;
        delete node.poseDepthFailedSignature;
        node.poseDepthStatus = 'idle';
        node.poseDepthError = '';
    }
    function poseReplicatePoseOptions(options){
        return {
            ...options,
            poseInputRole:'pose-reference',
            getPoseOutput:node => node.poseSkeletonUrl ? {
                url:node.poseSkeletonUrl,
                name:node.poseSkeletonName || 'pose-skeleton.png',
                natural_w:node.poseSkeletonWidth || 0,
                natural_h:node.poseSkeletonHeight || 0,
                kind:'image'
            } : null,
            setPoseOutput:(node, file) => {
                node.poseSkeletonUrl = file.url || '';
                node.poseSkeletonName = file.name || 'pose-skeleton.png';
                node.poseSkeletonWidth = file.natural_w || file.width || 0;
                node.poseSkeletonHeight = file.natural_h || file.height || 0;
            }
        };
    }
    async function generateReferenceDepth(source, options={}){
        // 兼容未提供全局深度设置的版本；始终复用一键复刻的深度推理入口。
        const configured=typeof refreshDepthMapSettings==='function';
        if(configured) await refreshDepthMapSettings(true);
        const professional=configured && activeDepthMapMode()==='professional';
        const controls=configured ? {...depthMapSettings.controls} : {...DEFAULT_DEPTH_MAP_CONTROLS};
        const readStatus=()=>professional ? refreshProfessionalDepthStatus(true) : refreshPersonDepthStatus(true);
        let status=await readStatus();
        if(!professional && !status?.ready && status?.install_available && !PERSON_DEPTH_ACTIVE_STATES.has(status.state)){
            status=await installPersonDepthComponent();
        }
        const deadline=Date.now()+60*60*1000;
        while(!status?.ready){
            if(!PERSON_DEPTH_ACTIVE_STATES.has(status?.state) || Date.now()>deadline){
                throw new Error(status?.message || '深度组件尚未就绪，请在深度设置中检查后重试');
            }
            options.onProgress?.(`${status.message || '正在准备深度组件'}${Number.isFinite(Number(status.progress)) ? ` (${Math.round(Math.max(0,Math.min(1,Number(status.progress)))*100)}%)` : ''}`);
            await new Promise(resolve=>setTimeout(resolve,1500));
            status=await readStatus();
        }
        if(configured && professional !== (activeDepthMapMode()==='professional')) throw new Error('深度模式已更改，请重新生成当前镜头');
        const base=configured
            ? await estimateConfiguredDepthFile(source,options,`storyboard-depth-${Date.now()}.png`)
            : await estimatePersonDepthFile(source,options,`storyboard-depth-${Date.now()}.png`);
        if(typeof adjustDepthFile==='function') return adjustDepthFile(base,controls,options,`storyboard-depth-adjusted-${Date.now()}.png`);
        return base;
    }
    function poseReplicateControlItem(node){
        if(node.poseReplicateMode === 'depth'){
            return node.poseDepthUrl ? {
                url:node.poseDepthUrl,
                name:node.poseDepthName || 'person-depth.png',
                natural_w:node.poseDepthWidth || 0,
                natural_h:node.poseDepthHeight || 0,
                kind:'image'
            } : null;
        }
        return node.poseSkeletonUrl ? {
            url:node.poseSkeletonUrl,
            name:node.poseSkeletonName || 'pose-skeleton.png',
            natural_w:node.poseSkeletonWidth || 0,
            natural_h:node.poseSkeletonHeight || 0,
            kind:'image'
        } : null;
    }
    async function estimateConfiguredDepthFile(source, options, filename='depth-map.png'){
        const professional = activeDepthMapMode() === 'professional';
        const sourceUrl = options.resolveUrl?.(source.url) || source.url;
        const imageResponse = await fetch(sourceUrl);
        if(!imageResponse.ok) throw new Error('输入图片读取失败');
        const form = new FormData();
        form.append('file', await imageResponse.blob(), source.name || 'depth-source.png');
        if(!professional) form.append('bit_depth', '8');
        const response = await fetch(professional ? '/api/depth/estimate' : '/api/person-depth/estimate', {method:'POST', body:form});
        if(!response.ok) throw new Error(await responseError(response, professional ? '完整画面深度图生成失败' : '高精度人物深度图生成失败'));
        const width = Number(response.headers.get(professional ? 'X-Depth-Width' : 'X-Person-Depth-Width') || 0);
        const height = Number(response.headers.get(professional ? 'X-Depth-Height' : 'X-Person-Depth-Height') || 0);
        const file = await uploadBlob(await response.blob(), filename);
        file.natural_w = width || file.natural_w || file.width || source.natural_w || 0;
        file.natural_h = height || file.natural_h || file.height || source.natural_h || 0;
        file.model_label = professional
            ? 'Depth Anything V2 Small ONNX'
            : (response.headers.get('X-Person-Depth-Model') === 'depth-anything-v2-large+birefnet'
                ? 'Depth Anything V2 Large + BiRefNet'
                : 'Depth Anything V2 Small ONNX');
        return file;
    }
    async function adjustDepthFile(file, controls, options, filename='depth-map-adjusted.png'){
        const normalized = normalizeDepthMapControls(controls);
        if(depthMapControlsAreDefault(normalized)) return file;
        const image = await loadImage(file.url, options.resolveUrl);
        const canvas = document.createElement('canvas');
        renderDepthMapControls(image, normalized, canvas);
        const blob = await depthMapCanvasBlob(canvas);
        const adjusted = await uploadBlob(blob, filename);
        adjusted.natural_w = canvas.width;
        adjusted.natural_h = canvas.height;
        return adjusted;
    }
    function poseDepthControls(node){
        return normalizeDepthMapControls(node.poseDepthControls || depthMapSettings.controls);
    }
    const poseDepthEditors = new WeakMap();
    function openPoseDepthControls(node, options, trigger){
        if(node.poseReplicateMode !== 'depth' || !node.poseDepthUrl || node.poseDepthStatus === 'running') return;
        const baseUrl = node.poseDepthBaseUrl || node.poseDepthUrl;
        let editor = poseDepthEditors.get(node);
        if(!editor || editor.depthMapBaseOutputUrl !== baseUrl){
            editor = {type:'depthMap', outputUrl:node.poseDepthUrl, depthMapControls:poseDepthControls(node)};
            setDepthMapBaseOutput(editor, {url:baseUrl, natural_w:node.poseDepthBaseWidth || node.poseDepthWidth, natural_h:node.poseDepthBaseHeight || node.poseDepthHeight});
            poseDepthEditors.set(node, editor);
        }
        editor.depthMapControls = poseDepthControls(node);
        const current = () => poseDepthEditors.get(node) === editor && (node.poseDepthBaseUrl || node.poseDepthUrl) === baseUrl;
        openDepthMapControls(editor, {
            resolveUrl:options.resolveUrl, toast:options.toast,
            getInputImage:() => poseReplicateInput(node, options, 'pose-reference'),
            onChange:(_editor, meta) => {
                if(!current()) return;
                node.poseDepthControls = normalizeDepthMapControls(editor);
                notify(options, node, Boolean(meta?.render));
            },
            onOutput:(_editor, file) => {
                if(!current()) return;
                node.poseDepthBaseUrl = baseUrl;
                node.poseDepthBaseWidth = editor.depthMapBaseOutputWidth;
                node.poseDepthBaseHeight = editor.depthMapBaseOutputHeight;
                node.poseDepthUrl = file.url;
                node.poseDepthName = file.name || 'pose-depth.png';
                node.poseDepthWidth = file.natural_w || file.width || node.poseDepthBaseWidth;
                node.poseDepthHeight = file.natural_h || file.height || node.poseDepthBaseHeight;
                node.poseDepthAppliedControlSignature = `${baseUrl}|${depthMapControlSignature(editor.depthMapControls)}`;
            }
        }, trigger);
    }
    async function applyPoseDepthGlobalControls(node, options){
        if(!node?.poseDepthBaseUrl) return null;
        const controls = poseDepthControls(node);
        const signature = `${node.poseDepthBaseUrl}|${depthMapControlSignature(controls)}`;
        if(node.poseDepthAppliedControlSignature === signature && node.poseDepthUrl) return poseReplicateControlItem(node);
        const baseFile = {
            url:node.poseDepthBaseUrl,
            name:node.poseDepthBaseName || 'depth-base.png',
            natural_w:node.poseDepthBaseWidth || 0,
            natural_h:node.poseDepthBaseHeight || 0,
            kind:'image'
        };
        const file = await adjustDepthFile(baseFile, controls, options, `pose-depth-adjusted-${Date.now()}.png`);
        if(signature !== `${node.poseDepthBaseUrl}|${depthMapControlSignature(poseDepthControls(node))}`) return null;
        node.poseDepthUrl = file.url || '';
        node.poseDepthName = file.name || 'pose-depth.png';
        node.poseDepthWidth = file.natural_w || file.width || baseFile.natural_w || 0;
        node.poseDepthHeight = file.natural_h || file.height || baseFile.natural_h || 0;
        node.poseDepthAppliedControlSignature = signature;
        notify(options, node, true);
        return poseReplicateControlItem(node);
    }
    async function runPersonDepth(node, options, force=false){
        const source = poseReplicateInput(node, options, 'pose-reference');
        const signature = `depth|${depthMapInferenceSignature()}|${sourceSignature(source)}`;
        if(!source?.url) return;
        if(!activeDepthMapStatus()?.ready){
            registerPersonDepthBinding(node, options);
            return;
        }
        if(!force && node.poseDepthSourceSignature === signature && node.poseDepthUrl) return poseReplicateControlItem(node);
        const taskKey = `${options.canvasKey || 'canvas'}:${node.id}:person-depth:${signature}`;
        if(poseTasks.has(taskKey)) return poseTasks.get(taskKey);
        const task = (async () => {
            node.poseDepthStatus = 'running'; node.poseDepthError = ''; notify(options, node, true);
            try {
                const baseFile = await estimateConfiguredDepthFile(source, options, `${activeDepthMapMode()}-depth-base-${Date.now()}.png`);
                if(`depth|${depthMapInferenceSignature()}|${sourceSignature(poseReplicateInput(node, options, 'pose-reference'))}` !== signature) return null;
                node.poseDepthBaseUrl = baseFile.url || '';
                node.poseDepthBaseName = baseFile.name || 'depth-base.png';
                node.poseDepthBaseWidth = baseFile.natural_w || baseFile.width || 0;
                node.poseDepthBaseHeight = baseFile.natural_h || baseFile.height || 0;
                const controls = poseDepthControls(node);
                const file = await adjustDepthFile(baseFile, controls, options, `pose-depth-adjusted-${Date.now()}.png`);
                if(`depth|${depthMapInferenceSignature()}|${sourceSignature(poseReplicateInput(node, options, 'pose-reference'))}` !== signature) return null;
                node.poseDepthUrl = file.url || '';
                node.poseDepthName = file.name || 'person-depth.png';
                node.poseDepthWidth = file.natural_w || file.width || source.natural_w || 0;
                node.poseDepthHeight = file.natural_h || file.height || source.natural_h || 0;
                node.poseDepthAppliedControlSignature = `${baseFile.url}|${depthMapControlSignature(controls)}`;
                node.poseDepthSourceSignature = signature;
                delete node.poseDepthFailedSignature;
                node.poseDepthStatus = 'done'; node.poseDepthError = '';
                notify(options, node, true);
                return poseReplicateControlItem(node);
            } catch(error){
                if(`depth|${depthMapInferenceSignature()}|${sourceSignature(poseReplicateInput(node, options, 'pose-reference'))}` !== signature) return null;
                node.poseDepthStatus = 'failed'; node.poseDepthFailedSignature = signature;
                node.poseDepthError = error.message || '高精度人物深度图生成失败';
                notify(options, node, true); throw error;
            } finally { poseTasks.delete(taskKey); }
        })();
        poseTasks.set(taskKey, task);
        return task;
    }

    async function runDepthMap(node, options, force=false){
        const source = depthMapInput(node, options);
        const signature = `${depthMapInferenceSignature()}|${sourceSignature(source)}`;
        if(!source?.url) return null;
        if(!activeDepthMapStatus()?.ready){
            registerPersonDepthBinding(node, options);
            return null;
        }
        const currentOutput = outputItem(node);
        if(!force && node.depthMapGeneratedSignature === signature && currentOutput?.url) return currentOutput;
        const taskKey = `${options.canvasKey || 'canvas'}:${node.id}:depth-map:${signature}`;
        if(poseTasks.has(taskKey)) return poseTasks.get(taskKey);
        const task = (async () => {
            node.depthMapStatus = 'running';
            node.depthMapError = '';
            notify(options, node, true);
            try {
                const file = await estimateConfiguredDepthFile(source, options, `depth-map-${activeDepthMapMode()}-${Date.now()}.png`);
                if(`${depthMapInferenceSignature()}|${sourceSignature(depthMapInput(node, options))}` !== signature) return null;
                node.depthMapGeneratedSignature = signature;
                delete node.depthMapFailedSignature;
                node.depthMapStatus = 'done';
                node.depthMapError = '';
                node.depthMapControls = normalizeDepthMapControls(node);
                setDepthMapBaseOutput(node, file);
                setOutputItem(node, file, options);
                notify(options, node, true);
                await applyDepthMapControls(node, options, file).catch(error => options.toast?.(error.message || '高级参数应用失败，已保留原始深度图'));
                options.toast?.('深度图已生成，可继续连接下游节点');
                return outputItem(node) || file;
            } catch(error){
                if(`${depthMapInferenceSignature()}|${sourceSignature(depthMapInput(node, options))}` === signature){
                    node.depthMapStatus = 'failed';
                    node.depthMapFailedSignature = signature;
                    node.depthMapError = error.message || '深度图生成失败';
                    notify(options, node, true);
                }
                throw error;
            } finally {
                poseTasks.delete(taskKey);
            }
        })();
        poseTasks.set(taskKey, task);
        return task;
    }

    function bindDepthMap(root, node, options={}){
        if(!root || !node) return;
        registerPersonDepthBinding(node, options);
        let source = depthMapInput(node, options);
        const changed = syncDepthMapInput(node, source);
        if(changed){
            clearDepthMapResult(node, options);
            notify(options, node, true);
        }
        const fileInput = root.querySelector('[data-special-file="depth-map"]');
        const inputCard = root.querySelector('[data-depth-map-input-card]');
        if(fileInput) fileInput.onchange = async () => {
            const preview=window.CanvasUploadPreview?.card(root,'[data-depth-map-input-card]',fileInput.files?.[0]);
            fileInput.disabled=true;
            try {
                const file = await uploadFile(fileInput.files?.[0]);
                await window.CanvasUploadPreview?.preload(file.url);
                node.depthMapManualInput = {...file, kind:'image'};
                source = depthMapInput(node, options);
                syncDepthMapInput(node, source);
                clearDepthMapResult(node, options);
                notify(options, node, true);preview?.finish();
                runDepthMap(node, options, true).catch(error => options.toast?.(error.message));
                options.toast?.('已手动添加输入图片，连线输入暂时忽略');
            } catch(error){preview?.finish(true); options.toast?.(error.message || '图片导入失败'); }
            finally { fileInput.value = '';fileInput.disabled=false; }
        };
        inputCard?.addEventListener('pointerdown', event => event.stopPropagation());
        inputCard?.addEventListener('mousedown', event => event.stopPropagation());
        inputCard?.addEventListener('click', event => {
            if(event.target.closest('[data-depth-map-remove-input]')) return;
            event.preventDefault(); event.stopPropagation(); fileInput?.click();
        });
        inputCard?.addEventListener('keydown', event => {
            if(event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault(); event.stopPropagation(); fileInput?.click();
        });
        fileInput?.addEventListener('click', event => event.stopPropagation());
        root.querySelector('[data-depth-map-remove-input]')?.addEventListener('click', event => {
            event.preventDefault(); event.stopPropagation();
            if(!node.depthMapManualInput?.url) return;
            delete node.depthMapManualInput;
            source = depthMapInput(node, options);
            syncDepthMapInput(node, source);
            clearDepthMapResult(node, options);
            notify(options, node, true);
            if(source?.url) runDepthMap(node, options, true).catch(error => options.toast?.(error.message));
            options.toast?.(source?.url ? '已移除手动输入图片，恢复使用连线输入' : '已移除手动输入图片');
        });
        root.querySelectorAll('[data-special-action]').forEach(button => {
            button.addEventListener('pointerdown', event => event.stopPropagation());
        });
        root.querySelector('[data-special-action="upload-depth-map"]')?.addEventListener('click', event => {
            event.preventDefault(); event.stopPropagation(); fileInput?.click();
        });
        root.querySelector('[data-special-action="retry-depth-map"]')?.addEventListener('click', event => {
            event.preventDefault(); event.stopPropagation();
            delete node.depthMapGeneratedSignature;
            delete node.depthMapFailedSignature;
            runDepthMap(node, options, true).catch(error => options.toast?.(error.message));
        });
        root.querySelector('[data-special-action="open-depth-controls"]')?.addEventListener('click', event => {
            event.preventDefault(); event.stopPropagation(); openDepthMapControls(node, options, event.currentTarget);
        });
        root.querySelector('[data-special-action="export-depth-map"]')?.addEventListener('click', event => {
            event.preventDefault(); event.stopPropagation();
            const output = outputItem(node);
            if(!output?.url){ options.toast?.('请先生成深度图'); return; }
            const outputNode = options.createOutputNode?.(node, {...output, kind:'image'});
            if(!outputNode){ options.toast?.('深度图输出节点创建失败'); return; }
            outputNode.title = '深度图输出';
            node.depthMapExportNodeId = outputNode.id || node.depthMapExportNodeId || '';
            notify(options, node, true);
            options.toast?.('已创建深度图输出节点');
        });
        root.querySelector('[data-special-action="install-person-depth"]')?.addEventListener('click', event => {
            event.preventDefault(); event.stopPropagation(); openPersonDepthDialog(options, false);
        });
        root.querySelector('[data-special-action="reconnect-person-depth"]')?.addEventListener('click', event => {
            event.preventDefault(); event.stopPropagation(); refreshPersonDepthStatus(true).catch(() => {});
        });
        root.querySelector('[data-special-action="retry-person-depth"]')?.addEventListener('click', event => {
            event.preventDefault(); event.stopPropagation(); openPersonDepthDialog(options, true);
        });
        const signature = `${depthMapInferenceSignature()}|${sourceSignature(source)}`;
        if(source?.url && activeDepthMapStatus()?.ready && (node.depthMapStatus !== 'failed' || node.depthMapFailedSignature !== signature)){
            runDepthMap(node, options, false).catch(() => {});
        }
    }
    let activePosePlatformMenu = null;
    function openPosePlatformMenu(trigger, node, options){
        const wasOpen = trigger.getAttribute('aria-expanded') === 'true';
        activePosePlatformMenu?.();
        if(wasOpen) return;
        const providers = JSON.parse(trigger.dataset.poseProviders || '[]');
        const menu = document.createElement('div');
        menu.className = 'pose-replicate-platform-menu';
        menu.setAttribute('role', 'dialog');
        menu.setAttribute('aria-label', '选择平台和模型');
        menu.innerHTML = '<section class="pose-platform-list" aria-label="平台"><small>平台</small><div data-platform-list></div></section><section class="pose-model-list" aria-label="模型"><small data-model-heading>模型</small><div data-model-list></div></section>';
        document.body.append(menu);
        trigger.setAttribute('aria-expanded', 'true');
        const listeners = new AbortController();
        const close = (focus=false) => {
            listeners.abort(); observer.disconnect(); menu.remove();
            trigger.setAttribute('aria-expanded', 'false');
            if(activePosePlatformMenu === close) activePosePlatformMenu = null;
            if(focus && trigger.isConnected) trigger.focus();
        };
        const observer = new MutationObserver(() => { if(!trigger.isConnected) close(); });
        observer.observe(document.body, {childList:true, subtree:true});
        activePosePlatformMenu = close;
        const position = () => {
            const rect = trigger.getBoundingClientRect();
            const bounds = menu.getBoundingClientRect();
            menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - bounds.width - 8))}px`;
            menu.style.top = `${Math.max(8, rect.bottom + bounds.height + 8 <= window.innerHeight ? rect.bottom + 6 : rect.top - bounds.height - 6)}px`;
        };
        const showModels = provider => {
            menu.querySelectorAll('[data-provider-id]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.providerId === provider.id)));
            menu.querySelector('[data-model-heading]').textContent = `${provider.name || provider.id} / 模型`;
            const list = menu.querySelector('[data-model-list]');
            list.replaceChildren();
            (provider.models || []).forEach(model => {
                const button = document.createElement('button'); button.type = 'button';
                const selected = node.poseReplicateProvider === provider.id && node.poseReplicateModel === model;
                button.textContent = `${model}${selected ? ' ✓' : ''}`;
                button.setAttribute('aria-pressed', String(selected));
                button.onclick = event => {
                    event.stopPropagation();
                    node.poseReplicateProvider = provider.id; node.poseReplicateModel = model;
                    close(true); notify(options, node, true);
                };
                list.append(button);
            });
            if(!list.children.length) list.textContent = '该平台尚未配置模型';
            position();
        };
        providers.forEach(provider => {
            const button = document.createElement('button'); button.type = 'button';
            button.dataset.providerId = provider.id; button.textContent = `${provider.name || provider.id} ›`;
            button.onclick = () => showModels(provider);
            button.onpointerenter = () => showModels(provider);
            button.onkeydown = event => { if(event.key === 'ArrowRight'){ event.preventDefault(); showModels(provider); menu.querySelector('[data-model-list] button')?.focus(); } };
            menu.querySelector('[data-platform-list]').append(button);
        });
        if(providers.length) showModels(providers.find(provider => provider.id === node.poseReplicateProvider) || providers[0]);
        else menu.querySelector('[data-model-list]').textContent = (window.StudioRuntime?.providerHint('image', '请先在 API 设置中配置图片平台和模型') || '请先在 API 设置中配置图片平台和模型');
        menu.addEventListener('pointerdown', event => event.stopPropagation());
        document.addEventListener('pointerdown', event => { if(!menu.contains(event.target) && !trigger.contains(event.target)) close(); }, {signal:listeners.signal});
        document.addEventListener('keydown', event => { if(event.key === 'Escape'){event.stopPropagation();close(true);} }, {signal:listeners.signal});
        window.addEventListener('resize', () => close(), {signal:listeners.signal});
        window.addEventListener('pagehide', () => close(), {signal:listeners.signal});
        position(); menu.querySelector('[data-provider-id][aria-pressed="true"]')?.focus();
    }
    function bindPoseReplicate(root, node, options={}){
        if(!root || !node) return;
        poseReplicateManualInputs(node);
        syncPoseReplicateInputLayout(root, node);
        requestAnimationFrame(() => {
            if(!root.isConnected) return;
            syncPoseReplicateInputLayout(root, node);
            options.onInputLayout?.(node);
        });
        root.querySelectorAll('[data-pose-input-mode]').forEach(button => {
            ['pointerdown','mousedown'].forEach(type => button.addEventListener(type, event => event.stopPropagation()));
            button.addEventListener('click', event => {
                event.preventDefault(); event.stopPropagation();
                const mode = button.dataset.poseInputMode;
                if(node.poseReplicateInputMode === mode) return;
                node.poseReplicateInputMode = mode;
                syncPoseReplicateInputLayout(root, node);
                notify(options, node, true);
            });
        });
        if(node.poseReplicateMode === 'depth') registerPersonDepthBinding(node, options);
        const action = poseReplicateInput(node, options, 'pose-reference');
        const targets = poseReplicateInputs(node, options, 'target-image');
        const modelSubject = poseReplicateInput(node, options, 'model-subject');
        const scene = poseReplicateInput(node, options, 'scene');
        const actionChanged = assignPoseReplicateInput(node, 'pose-reference', action);
        const targetChanged = assignPoseReplicateTargets(node, targets);
        const modelChanged = assignPoseReplicateInput(node, 'model-subject', modelSubject);
        const sceneChanged = assignPoseReplicateInput(node, 'scene', scene);
        const patternChanged = assignPoseReplicateInput(node, 'pattern-detail', poseReplicateInput(node, options, 'pattern-detail'));
        const fabricChanged = assignPoseReplicateInput(node, 'fabric-detail', poseReplicateInput(node, options, 'fabric-detail'));
        if(actionChanged) clearPoseReplicateControls(node);
        if(actionChanged || targetChanged || modelChanged || sceneChanged || fabricChanged || patternChanged) notify(options, node, true);

        root.querySelectorAll('[data-pose-replicate-upload-role]').forEach(card => {
            const role = card.dataset.poseReplicateUploadRole;
            const fileInput = root.querySelector(`[data-pose-replicate-file="${role}"]`);
            card.addEventListener('pointerdown', event => event.stopPropagation());
            card.addEventListener('mousedown', event => event.stopPropagation());
            card.addEventListener('click', event => {
                if(event.target.closest('[data-pose-replicate-remove-role]')) return;
                event.preventDefault(); event.stopPropagation(); fileInput?.click();
            });
            card.addEventListener('keydown', event => {
                if(event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault(); event.stopPropagation(); fileInput?.click();
            });
            fileInput?.addEventListener('click', event => event.stopPropagation());
            fileInput?.addEventListener('change', async event => {
                event.stopPropagation();
                const files = [...(event.target.files || [])];
                if(!files.length) return;
                const preview=window.CanvasUploadPreview?.card(root,`[data-pose-replicate-slot="${role}"]`,files[0]);
                fileInput.disabled=true;
                card.classList.add('is-uploading');
                try {
                    if(role === 'target-image'){
                        const existing = poseReplicateManualInputList(node, role);
                        const available = Math.max(0, POSE_REPLICATE_TARGET_MAX - existing.length);
                        if(!available) throw new Error(`服装参考最多上传 ${POSE_REPLICATE_TARGET_MAX} 张`);
                        const selected = files.slice(0, available);
                        const results = await Promise.allSettled(selected.map(uploadFile));
                        const uploaded = results.filter(result => result.status === 'fulfilled').map(result => result.value);
                        if(!uploaded.length) throw results.find(result => result.status === 'rejected')?.reason || new Error('服装参考上传失败');
                        const combined = uniquePoseReplicateImages([...existing, ...uploaded]);
                        setPoseReplicateManualInputs(node, role, combined);
                        assignPoseReplicateTargets(node, combined);
                        const failed = results.length - uploaded.length;
                        notify(options, node, true);preview?.finish();
                        options.toast?.(`已添加 ${uploaded.length} 张服装参考${failed ? `，${failed} 张上传失败` : ''}，生成时将并发处理`);
                        return;
                    }
                    const uploaded = await uploadFile(files[0]);
                    setPoseReplicateManualInput(node, role, uploaded);
                    const changed = assignPoseReplicateInput(node, role, uploaded);
                    if(role === 'pose-reference' && changed) clearPoseReplicateControls(node);
                    notify(options, node, true);preview?.finish();
                    options.toast?.(`已手动添加${POSE_REPLICATE_ROLE_LABELS[role] || '图片'}，该角色将忽略连线输入`);
                } catch(error){preview?.finish(true); options.toast?.(error.message || '图片上传失败'); }
                finally { event.target.value = '';fileInput.disabled=false; card.classList.remove('is-uploading'); }
            });
        });
        root.querySelectorAll('[data-pose-replicate-remove-role]').forEach(button => {
            button.addEventListener('pointerdown', event => event.stopPropagation());
            button.addEventListener('mousedown', event => event.stopPropagation());
        });
        root.addEventListener('click', event => {
            const button = event.target.closest('[data-pose-replicate-remove-role]');
            if(!button || !root.contains(button)) return;
            event.preventDefault(); event.stopPropagation();
            const role = button.dataset.poseReplicateRemoveRole;
            const index = Number(button.dataset.poseReplicateRemoveIndex ?? -1);
            if(!removePoseReplicateManualInput(node, role, Number.isFinite(index) ? index : -1)) return;
            if(role === 'target-image'){
                const manualTargets = poseReplicateManualInputList(node, role);
                const fallbackTargets = manualTargets.length ? manualTargets : (options.getInputImages?.(node, role) || []).filter(item => item?.url);
                assignPoseReplicateTargets(node, fallbackTargets.length ? fallbackTargets : [options.getInputImage?.(node, role)].filter(Boolean));
                notify(options, node, true);
                options.toast?.(manualTargets.length ? `已移除服装参考，剩余 ${manualTargets.length} 张` : fallbackTargets.length ? '已移除手动服装参考，恢复使用连线输入' : '已移除服装参考');
                return;
            }
            const fallback = options.getInputImage?.(node, role) || null;
            const changed = assignPoseReplicateInput(node, role, fallback);
            if(role === 'pose-reference' && changed) clearPoseReplicateControls(node);
            notify(options, node, true);
            options.toast?.(fallback?.url
                ? `已移除手动${POSE_REPLICATE_ROLE_LABELS[role] || '图片'}，恢复使用连线输入`
                : `已移除手动${POSE_REPLICATE_ROLE_LABELS[role] || '图片'}`);
        }, true);

        root.querySelectorAll('[data-pose-replicate-field]').forEach(control => {
            control.addEventListener('pointerdown', event => event.stopPropagation());
            control.addEventListener(control.matches('textarea') ? 'input' : 'change', event => {
                event.stopPropagation();
                const field = control.dataset.poseReplicateField;
                node[field] = control.value;
                if(field === 'poseReplicateMode') node.poseReplicateSchemaVersion = 2;
                if(field === 'poseReplicateProvider'){
                    node.poseReplicateModel = options.imageModels?.(control.value)?.[0] || '';
                }
                notify(options, node, field === 'poseReplicateProvider' || field === 'poseReplicateMode');
            });
        });
        root.querySelector('[data-pose-platform-trigger]')?.addEventListener('click', event => {
            event.preventDefault(); event.stopPropagation(); openPosePlatformMenu(event.currentTarget, node, options);
        });
        root.querySelector('[data-special-action="pose-depth-controls"]')?.addEventListener('click', event => {
            event.preventDefault(); event.stopPropagation(); openPoseDepthControls(node, options, event.currentTarget);
        });
        root.querySelector('[data-special-action="install-person-depth"]')?.addEventListener('click', event => {
            event.preventDefault(); event.stopPropagation();
            openPersonDepthDialog(options, false);
        });
        root.querySelector('[data-special-action="reconnect-person-depth"]')?.addEventListener('click', event => {
            event.preventDefault(); event.stopPropagation(); refreshPersonDepthStatus(true).catch(() => {});
        });
        root.querySelector('[data-special-action="retry-person-depth"]')?.addEventListener('click', event => {
            event.preventDefault(); event.stopPropagation();
            openPersonDepthDialog(options, true);
        });
        root.querySelector('[data-special-action="run-pose-replicate"]')?.addEventListener('click', async event => {
            event.preventDefault(); event.stopPropagation();
            // 点击时冻结实际输入值（包括空字符串），避免深度同步触发重绘后
            // 从旧节点状态取回已经清空的补充要求。
            const promptControl = root.querySelector('[data-pose-replicate-field="poseReplicatePrompt"]');
            const prompt = String(promptControl ? promptControl.value : node.poseReplicatePrompt || '').trim();
            node.poseReplicatePrompt = prompt;
            if(node.poseReplicateMode === 'depth' && node.poseDepthBaseUrl){
                try {
                    const prepared = await applyPoseDepthGlobalControls(node, options);
                    if(!prepared){ options.toast?.('深度参数已变化，请等待同步后再生成'); return; }
                } catch(error){ options.toast?.(error.message || '深度参数同步失败'); return; }
            }
            const currentAction = poseReplicateInput(node, options, 'pose-reference');
            const currentTargets = poseReplicateInputs(node, options, 'target-image');
            const currentModel = poseReplicateInput(node, options, 'model-subject');
            const currentScene = poseReplicateInput(node, options, 'scene');
            const control = poseReplicateControlItem(node);
            if(!currentAction?.url || !currentTargets.length || !control?.url){ options.toast?.(`请等待${node.poseReplicateMode === 'depth' ? '深度图' : '骨架图'}提取完成，并确认服装参考已添加`); return; }
            if(node.poseReplicateMode === 'depth' && !activeDepthMapStatus()?.ready){ options.toast?.(`${activeDepthMapModeLabel()}深度模型尚未就绪`); return; }
            if(!options.generatePoseReplicate){ options.toast?.('当前画布尚未配置一键复刻生成能力'); return; }
            const taskCount = currentTargets.length;
            node.poseReplicateActiveRuns = Math.max(0, Number(node.poseReplicateActiveRuns) || 0) + taskCount;
            notify(options, node, true);
            Promise.resolve(options.generatePoseReplicate(node, {action:currentAction, control, targets:currentTargets, target:currentTargets[0], modelSubject:currentModel, scene:currentScene, patternDetail:currentTargets.length === 1 ? poseReplicateInput(node, options, 'pattern-detail') : null, fabricDetail:currentTargets.length === 1 ? poseReplicateInput(node, options, 'fabric-detail') : null, mode:node.poseReplicateMode}, prompt))
                .catch(error => options.toast?.(error?.message || '一键复刻任务创建失败'))
                .finally(() => {
                    node.poseReplicateActiveRuns = Math.max(0, Number(node.poseReplicateActiveRuns) || 0) - taskCount;
                    notify(options, node, true);
                });
        });

        if(action?.url){
            if(options.previewOnly) return;
            if(node.poseReplicateMode === 'depth'){
                const depthSignature = `depth|${depthMapInferenceSignature()}|${sourceSignature(action)}`;
                if(activeDepthMapStatus()?.ready && (node.poseDepthStatus !== 'failed' || node.poseDepthFailedSignature !== depthSignature)) runPersonDepth(node, options, false).catch(() => {});
            } else {
                const poseOptions = poseReplicatePoseOptions(options);
                const currentSignature = sourceSignature(action);
                if(node.poseStatus !== 'failed' || node.poseFailedSignature !== currentSignature) runPose(node, poseOptions, false).catch(() => {});
            }
        } else if(node.poseSkeletonUrl || node.poseDepthUrl || node.poseStatus !== 'idle' || node.poseDepthStatus !== 'idle'){
            clearPoseReplicateControls(node);
            notify(options, node, true);
        }
    }

    function relightControlSignature(node){
        return [node.relightDirection,node.relightTemperature,node.relightIntensity,node.relightSoftness,node.relightMood,node.relightPreserve,node.relightNotes,node.editResolution,node.editQuality,node.editRatio,node.editModel].join('|');
    }
    function editControlSignature(node, prefix){
        return prefix === 'relight' ? relightControlSignature(normalizeRelight(node)) : angleControlSignature(normalizeAngle(node));
    }
    function editPrompt(node, prefix){ return prefix === 'relight' ? buildRelightPrompt(node) : buildAnglePrompt(node); }
    function updateRelightControls(root, node){
        const overlay = root.querySelector('[data-relight-overlay]');
        if(!overlay) return;
        const temperature = Number(node.relightTemperature || 0);
        const color = temperature < -10 ? '104,166,255' : temperature > 10 ? '255,178,92' : '255,244,222';
        overlay.style.setProperty('--relight-color', color);
        overlay.style.setProperty('--relight-opacity', String(0.12 + clamp(node.relightIntensity, 10, 100) / 220));
        overlay.dataset.direction = node.relightDirection;
        const temp = root.querySelector('[data-relight-temperature]'), intensity = root.querySelector('[data-relight-intensity]');
        if(temp) temp.textContent = relightTemperatureText(node.relightTemperature);
        if(intensity) intensity.textContent = `${Math.round(node.relightIntensity)}%`;
    }
    function updateAnglePreview(root, node){
        const viewport = root.querySelector('[data-angle-orbit]');
        const world = root.querySelector('[data-angle-world]');
        const signedYaw = signedAngleAzimuth(node.angleAzimuth);
        if(viewport){
            viewport.style.setProperty('--angle-yaw', `${signedYaw}deg`);
            viewport.style.setProperty('--angle-pitch', `${Math.round(node.angleElevation)}deg`);
        }
        // 参考图代表冻结的世界主体，不能随摄影机参数旋转或漂移；只更新下方的摄影机标记与轨迹。
        if(world) world.style.transform = 'none';
        const marker = root.querySelector('[data-angle-marker]');
        const sightline = root.querySelector('[data-angle-sightline]');
        if(marker){
            const radians = Number(node.angleAzimuth || 0) * Math.PI / 180;
            const depth = Math.cos(radians);
            const pitchPct = clamp(Number(node.angleElevation || 0), ANGLE_ELEVATION_MIN, ANGLE_ELEVATION_MAX) / 90 * 16;
            const markerX = 50 + Math.sin(radians) * 42;
            const markerY = 50 - Math.max(depth, 0) * 24 - pitchPct;
            marker.style.left = `${markerX}%`;
            marker.style.top = `${markerY}%`;
            marker.style.transform = `translate(-50%,-50%) rotate(${Math.round(node.angleAzimuth)}deg)`;
            const behind = depth < -0.08;
            marker.classList.toggle('is-behind', behind);
            marker.dataset.depth = behind ? 'back' : 'front';
            const depthLabel = marker.querySelector('[data-angle-depth]');
            if(depthLabel) depthLabel.textContent = behind ? '后' : '前';
            if(sightline){ sightline.setAttribute('x2', markerX.toFixed(2)); sightline.setAttribute('y2', markerY.toFixed(2)); }
        }
        const azimuth = nearestAzimuth(node.angleAzimuth), elevation = angleElevationText(node.angleElevation);
        const azimuthEl = root.querySelector('[data-angle-azimuth]'), elevationEl = root.querySelector('[data-angle-elevation]');
        if(azimuthEl) azimuthEl.textContent = `水平 ${angleDirectionText(node.angleYaw)} · ${azimuth[1]}`;
        if(elevationEl) elevationEl.textContent = `俯仰 ${Math.round(node.angleElevation)}° · ${elevation[0]}`;
        root.querySelectorAll('[data-angle-preset]').forEach(button => button.classList.toggle('active', Number(button.dataset.anglePreset) === azimuth[0]));
        updateAngleReferencePreview(root, node);
    }
    function updateAngleReferencePreview(root, node){
        const card = angleReferenceCard(node);
        const image = root.querySelector('[data-angle-reference-image]');
        const label = root.querySelector('[data-angle-reference-label]');
        const status = root.querySelector('[data-angle-geometry-status]');
        if(image && card){ image.src = card.url; image.alt = card.label; }
        if(label && card) label.textContent = card.label;
        if(status && node.angleGeometryMode === 'director3d' && card) status.textContent = `3D参考图已就绪 · ${card.label}`;
        if(status && node.angleGeometryMode === 'none') status.textContent = '当前未携带 3D 参考图';
    }
    function updateEditPreview(root, node, options, prefix, source){
        const output = outputItem(node), item = output || source, image = root.querySelector('[data-edit-preview]');
        if(image){
            if(item?.url){
                const originalUrl = String(item.url);
                let displayUrl = originalUrl;
                try { displayUrl = options.resolveUrl?.(originalUrl) || originalUrl; } catch(_) {}
                image.dataset.originalSrc = originalUrl;
                image.onerror = () => {
                    // 代理地址不可用时回退原始地址，避免节点永久停留在空占位状态。
                    if(image.src && image.src !== originalUrl && image.dataset.previewFallback !== originalUrl){
                        image.dataset.previewFallback = originalUrl;
                        image.src = originalUrl;
                        return;
                    }
                    image.hidden = true;
                };
                image.dataset.previewFallback = '';
                image.src = displayUrl;
                image.hidden = false;
            } else { image.removeAttribute('src'); image.hidden = true; image.onerror = null; }
        }
        root.querySelector('[data-edit-empty]')?.toggleAttribute('hidden', Boolean(item?.url));
        root.querySelector('[data-angle-empty]')?.toggleAttribute('hidden', Boolean(item?.url));
        root.querySelector('[data-edit-stage]')?.classList.toggle('has-source', Boolean(item?.url));
        const relightOverlay = root.querySelector('[data-relight-overlay]');
        if(relightOverlay) relightOverlay.hidden = !source?.url || Boolean(output?.url);
        const badge = root.querySelector('[data-edit-badge]');
        if(badge) badge.textContent = output?.url ? 'API 结果' : '实时灯光示意';
        if(prefix === 'relight') updateRelightControls(root, node); else updateAnglePreview(root, node);
    }
    function markEditChanged(root, node, options, prefix, source){
        if(outputItem(node)?.url) clearOutputItem(node, options);
        const status = root.querySelector('[data-edit-status]');
        if(status) status.textContent = source?.url ? '参数已更新，点击生成后输出新结果' : '请先连接或导入图片';
        updateEditPreview(root, node, options, prefix, source);
        notify(options, node, false);
    }
    function persistEditSource(node, prefix, source){
        if(!node || !prefix || !source?.url) return false;
        const values = {
            [`${prefix}SourceUrl`]:source.url,
            [`${prefix}SourceName`]:source.name || nameFromUrl(source.url, `${prefix}-source.png`),
            [`${prefix}SourceWidth`]:Number(source.natural_w || source.width || 0),
            [`${prefix}SourceHeight`]:Number(source.natural_h || source.height || 0)
        };
        let changed = false;
        Object.entries(values).forEach(([key, value]) => {
            if(node[key] !== value){ node[key] = value; changed = true; }
        });
        return changed;
    }
    function syncDirectorReference(node, options){
        if(node.angleGeometryMode !== 'director3d') return null;
        const reference = angleReferenceForNode(node);
        if(!reference) return null;
        node.angleDirectorCaptureUrl = reference.url;
        node.angleDirectorCaptureName = reference.name;
        node.angleDirectorCaptureWidth = 0;
        node.angleDirectorCaptureHeight = 0;
        return reference;
    }

    function bindEditNode(root, node, options, prefix){
        if(!root || !node) return;
        if(prefix === 'relight') normalizeRelight(node); else normalizeAngle(node);
        normalizeEditGeneration(node);
        if(prefix === 'angle') syncDirectorReference(node, options);
        let source = editSource(node, options, prefix);
        // 上游端口是输入真相；同时把解析到的图片快照写回节点，避免刷新/重绘时只剩空占位。
        if(persistEditSource(node, prefix, source)) notify(options, node, false);
        const sourceSig = sourceSignature(source), controlSig = editControlSignature(node, prefix), output = outputItem(node);
        if(output?.url && ((node.specialGeneratedSourceSignature && node.specialGeneratedSourceSignature !== sourceSig) || (node.specialGeneratedControlSignature && node.specialGeneratedControlSignature !== controlSig))){
            clearOutputItem(node, options);
            notify(options, node, true);
        }
        updateEditPreview(root, node, options, prefix, source);
        const fileInput = root.querySelector(`[data-special-file="${prefix}"]`);
        if(fileInput) fileInput.onchange = async () => {
            const preview=window.CanvasUploadPreview?.image(root,'[data-edit-preview]',fileInput.files?.[0]);
            fileInput.disabled=true;
            try {
                const file = await uploadFile(fileInput.files?.[0]);
                await window.CanvasUploadPreview?.preload(file.url);
                node[`${prefix}SourceUrl`] = file.url; node[`${prefix}SourceName`] = file.name || `${prefix}-source.png`;
                node[`${prefix}SourceWidth`] = file.natural_w || 0; node[`${prefix}SourceHeight`] = file.natural_h || 0;
                clearOutputItem(node, options); source = editSource(node, options, prefix); persistEditSource(node, prefix, source); notify(options, node, true);preview?.finish();
            } catch(error){ preview?.finish(true);options.toast?.(error.message); }
            finally { fileInput.value = '';fileInput.disabled=false; }
        };
        root.querySelectorAll('[data-edit-field]').forEach(control => {
            control.addEventListener('pointerdown', event => event.stopPropagation());
            const eventName = control.matches('textarea,input[type="range"]') ? 'input' : 'change';
            control.addEventListener(eventName, event => {
                event.stopPropagation(); const key = control.dataset.editField;
                let value = control.type === 'checkbox' ? control.checked : control.value;
                if(['relightTemperature','relightIntensity','angleAzimuth','angleYaw','angleElevation'].includes(key)) value = Number(value);
                if(key === 'angleYaw'){
                    value = clamp(value, -180, 180);
                    node.angleYaw = value;
                    node.angleAzimuth = (value + 360) % 360;
                }
                node[key] = value; if(prefix === 'angle') syncDirectorReference(node, options); source = editSource(node, options, prefix); persistEditSource(node, prefix, source); markEditChanged(root, node, options, prefix, source);
            });
        });
        root.querySelectorAll('[data-relight-direction]').forEach(button => {
            button.addEventListener('pointerdown', event => event.stopPropagation());
            button.addEventListener('click', event => {
                event.preventDefault(); event.stopPropagation(); node.relightDirection = button.dataset.relightDirection;
                root.querySelectorAll('[data-relight-direction]').forEach(item => item.classList.toggle('active', item === button));
                source = editSource(node, options, prefix); persistEditSource(node, prefix, source); markEditChanged(root, node, options, prefix, source);
            });
        });
        root.querySelectorAll('[data-angle-preset]').forEach(button => {
            button.addEventListener('pointerdown', event => event.stopPropagation());
            button.addEventListener('click', event => {
                event.preventDefault(); event.stopPropagation(); node.angleAzimuth = Number(button.dataset.anglePreset || 0); node.angleYaw = signedAngleAzimuth(node.angleAzimuth); syncDirectorReference(node, options);
                const slider = root.querySelector('[data-edit-field="angleYaw"]'); if(slider) slider.value = node.angleYaw;
                source = editSource(node, options, prefix); persistEditSource(node, prefix, source); markEditChanged(root, node, options, prefix, source);
            });
        });
        const orbit = root.querySelector('[data-angle-orbit]');
        if(orbit){
            const updateOrbit = (event, initial=false) => {
                if(initial){ orbit.dataset.lastX = String(event.clientX); orbit.dataset.lastY = String(event.clientY); }
                const lastX = Number(orbit.dataset.lastX || event.clientX), lastY = Number(orbit.dataset.lastY || event.clientY);
                const deltaX = event.clientX - lastX, deltaY = event.clientY - lastY;
                if(!initial){
                    node.angleAzimuth = ((Number(node.angleAzimuth || 0) + deltaX * 0.85) % 360 + 360) % 360;
                    node.angleYaw = signedAngleAzimuth(node.angleAzimuth);
                    node.angleElevation = clamp(Number(node.angleElevation || 0) - deltaY * 0.55, ANGLE_ELEVATION_MIN, ANGLE_ELEVATION_MAX); syncDirectorReference(node, options);
                    orbit.dataset.lastX = String(event.clientX); orbit.dataset.lastY = String(event.clientY);
                }
                const slider = root.querySelector('[data-edit-field="angleYaw"]'); if(slider) slider.value = Math.round(node.angleYaw);
                const pitch = root.querySelector('[data-edit-field="angleElevation"]'); if(pitch) pitch.value = Math.round(node.angleElevation);
                source = editSource(node, options, prefix); persistEditSource(node, prefix, source); markEditChanged(root, node, options, prefix, source);
            };
            orbit.addEventListener('pointerdown', event => { if(event.button !== 0) return; event.preventDefault(); event.stopPropagation(); orbit.setPointerCapture?.(event.pointerId); orbit.dataset.dragging = String(event.pointerId); updateOrbit(event, true); });
            orbit.addEventListener('pointermove', event => { if(orbit.dataset.dragging !== String(event.pointerId)) return; event.preventDefault(); event.stopPropagation(); updateOrbit(event); });
            const finish = event => { if(orbit.dataset.dragging !== String(event.pointerId)) return; orbit.releasePointerCapture?.(event.pointerId); delete orbit.dataset.dragging; delete orbit.dataset.lastX; delete orbit.dataset.lastY; event.stopPropagation(); };
            orbit.addEventListener('pointerup', finish); orbit.addEventListener('pointercancel', finish);
        }
        root.querySelectorAll('[data-special-action]').forEach(button => {
            button.addEventListener('pointerdown', event => event.stopPropagation());
            button.addEventListener('click', async event => {
                event.preventDefault(); event.stopPropagation(); const action = button.dataset.specialAction;
                if(action === `upload-${prefix}`){ fileInput?.click(); return; }
                if(action !== `run-${prefix}`) return;
                try {
                    source = editSource(node, options, prefix);
                    persistEditSource(node, prefix, source);
                    if(prefix === 'angle') syncDirectorReference(node, options);
                    if(!source?.url) throw new Error('请先连接或导入一张图片');
                    if(!options.generateImageEdit) throw new Error('当前画布未配置图片 API 生成能力');
                    node.specialRunning = true;
                    // 先创建可恢复的下游占位节点，再等待远端任务；长任务期间用户仍能看到并继续连接输出。
                    if(options.createEditPendingOutputNode){
                        try {
                            const pendingNode = await options.createEditPendingOutputNode(node, prefix);
                            if(pendingNode?.id) node.specialOutputNodeId = pendingNode.id;
                        } catch(error){
                            // 占位节点失败不应阻断 API 生成；生成完成后仍会尝试创建正式输出节点。
                            console.warn('[canvas-special] 创建灯光/角度占位输出失败：', error);
                        }
                    }
                    notify(options, node, true);
                    const generatedSourceSignature = sourceSignature(source), generatedControlSignature = editControlSignature(node, prefix);
                    const file = await options.generateImageEdit(node, editPrompt(node, prefix), source, prefix);
                    if(!file?.url) throw new Error('图片 API 没有返回生成结果');
                    node.specialRunning = false; node.specialGeneratedSourceSignature = generatedSourceSignature; node.specialGeneratedControlSignature = generatedControlSignature;
                    setOutputItem(node, file, options);
                    if(options.createEditOutputNode){
                        const outputNode = await options.createEditOutputNode(node, file, prefix);
                        if(!outputNode) throw new Error('输出节点创建失败');
                        node.specialOutputNodeId = outputNode.id || node.specialOutputNodeId || '';
                    }
                    notify(options, node, true); options.toast?.(prefix === 'relight' ? '灯光重塑已完成，可连接到下游节点' : '新视角已生成，可连接到下游节点');
                } catch(error){ node.specialRunning = false; notify(options, node, true); options.toast?.(error.message || '图片生成失败'); }
            });
        });
    }
    function bindRelight(root, node, options={}){
        if(!root || !node) return;
        normalizeRelight(node);
        normalizeEditGeneration(node);
        let source = editSource(node, options, 'relight');
        if(persistEditSource(node, 'relight', source)) notify(options, node, false);
        const sourceSig = sourceSignature(source), controlSig = relightControlSignature(node), output = outputItem(node);
        if(output?.url && ((node.specialGeneratedSourceSignature && node.specialGeneratedSourceSignature !== sourceSig) || (node.specialGeneratedControlSignature && node.specialGeneratedControlSignature !== controlSig))){
            clearOutputItem(node, options);
            notify(options, node, true);
        }
        updateRelightPreview(root, node, options, source);
        const fileInput = root.querySelector('[data-special-file="relight"]');
        if(fileInput) fileInput.onchange = async () => {
            const preview=window.CanvasUploadPreview?.image(root,'[data-relight-preview]',fileInput.files?.[0]);
            fileInput.disabled=true;
            try {
                const file = await uploadFile(fileInput.files?.[0]);
                await window.CanvasUploadPreview?.preload(file.url);
                node.relightSourceUrl = file.url;
                node.relightSourceName = file.name || 'relight-source.png';
                node.relightSourceWidth = file.natural_w || 0;
                node.relightSourceHeight = file.natural_h || 0;
                clearOutputItem(node, options);
                source = editSource(node, options, 'relight');
                persistEditSource(node, 'relight', source);
                updateRelightPreview(root, node, options, source);
                notify(options, node, true);preview?.finish();
            } catch(error){preview?.finish(true); options.toast?.(error.message); }
            finally { fileInput.value = '';fileInput.disabled=false; }
        };
        root.querySelectorAll('[data-edit-field]').forEach(control => {
            control.addEventListener('pointerdown', event => event.stopPropagation());
            const eventName = control.matches('textarea,input[type="range"]') ? 'input' : 'change';
            control.addEventListener(eventName, event => {
                event.stopPropagation();
                const key = control.dataset.editField;
                let value = control.type === 'checkbox' ? control.checked : control.value;
                if(['relightTemperature','relightIntensity'].includes(key)) value = Number(value);
                node[key] = value;
                source = editSource(node, options, 'relight');
                persistEditSource(node, 'relight', source);
                markRelightChanged(root, node, options, source);
            });
        });
        root.querySelectorAll('[data-relight-direction]').forEach(button => {
            button.addEventListener('pointerdown', event => event.stopPropagation());
            button.addEventListener('click', event => {
                event.preventDefault(); event.stopPropagation();
                node.relightDirection = button.dataset.relightDirection;
                root.querySelectorAll('[data-relight-direction]').forEach(item => item.classList.toggle('active', item === button));
                source = editSource(node, options, 'relight');
                persistEditSource(node, 'relight', source);
                markRelightChanged(root, node, options, source);
            });
        });
        root.querySelectorAll('[data-special-action]').forEach(button => {
            button.addEventListener('pointerdown', event => event.stopPropagation());
            button.addEventListener('click', async event => {
                event.preventDefault();
                event.stopPropagation();
                const action = button.dataset.specialAction;
                if(action === 'upload-relight'){ fileInput?.click(); return; }
                if(action !== 'run-relight') return;
                try {
                    source = editSource(node, options, 'relight');
                    persistEditSource(node, 'relight', source);
                    if(!source?.url) throw new Error('请先连接或导入一张图片');
                    if(!options.generateImageEdit) throw new Error('当前画布未配置图片 API 生成能力');
                    node.specialRunning = true;
                    if(options.createEditPendingOutputNode){
                        try {
                            const pendingNode = await options.createEditPendingOutputNode(node, 'relight');
                            if(pendingNode?.id) node.specialOutputNodeId = pendingNode.id;
                        } catch(error){
                            console.warn('[canvas-special] 创建灯光调整占位输出失败：', error);
                        }
                    }
                    notify(options, node, true);
                    const generatedSourceSignature = sourceSignature(source), generatedControlSignature = relightControlSignature(node);
                    const file = await options.generateImageEdit(node, buildRelightPrompt(node), source, 'relight');
                    if(!file?.url) throw new Error('图片 API 没有返回生成结果');
                    node.specialRunning = false;
                    node.specialGeneratedSourceSignature = generatedSourceSignature;
                    node.specialGeneratedControlSignature = generatedControlSignature;
                    setOutputItem(node, file, options);
                    if(options.createEditOutputNode){
                        const outputNode = await options.createEditOutputNode(node, file, 'relight');
                        if(!outputNode) throw new Error('输出节点创建失败');
                        node.specialOutputNodeId = outputNode.id || node.specialOutputNodeId || '';
                    }
                    updateRelightPreview(root, node, options, source);
                    notify(options, node, true);
                    options.toast?.('灯光重塑已完成，可连接到下游节点');
                } catch(error){
                    node.specialRunning = false;
                    notify(options, node, true);
                    options.toast?.(error.message || '图片生成失败');
                }
            });
        });
    }
    function bindAngle(root, node, options={}){ bindEditNode(root, node, options, 'angle'); }

    function normalizeColorFidelityFit(node){
        const normalizeBox = value => {
            const parts = String(value || '').split(',').map(item => Math.max(0, Math.round(Number(item.trim()) || 0)));
            return parts.length === 4 && parts[2] >= 8 && parts[3] >= 8 ? parts.join(',') : '0,0,256,256';
        };
        node.colorFidelityReferenceRoi = normalizeBox(node.colorFidelityReferenceRoi);
        node.colorFidelityReferenceApplyRoi = String(node.colorFidelityReferenceApplyRoi || '').trim();
        node.colorFidelityGeneratedRoi = normalizeBox(node.colorFidelityGeneratedRoi);
       node.colorFidelityApplyRoi = String(node.colorFidelityApplyRoi || '').trim();
        node.colorFidelityModel = ['quantile','affine'].includes(node.colorFidelityModel) ? node.colorFidelityModel : 'quantile';
        ['Lightness','Contrast','Chroma','AShift','BShift'].forEach(key => { const fallback = key === 'Contrast' || key === 'Chroma' ? 1 : 0; node[`colorFidelity${key}`] = Number.isFinite(Number(node[`colorFidelity${key}`])) ? Number(node[`colorFidelity${key}`]) : fallback; });
        node.colorFidelityStrength = Math.min(1, Math.max(.1, Number(node.colorFidelityStrength) || .82));
        node.colorFidelityStatus = node.colorFidelityStatus || 'idle';
        return node;
    }
    function colorFidelityFitBodyHtml(node){
        normalizeColorFidelityFit(node);
        const result = node.colorFidelityResult;
        const status = node.colorFidelityStatus === 'running' ? '正在拟合并复验商品色彩…' : node.colorFidelityError || (result ? (result.passed ? '复验通过：已生成受限追色结果' : `复验未通过：${result.after?.confidence || '请检查 ROI'}`) : '连接参考商品图和生成结果，再填写同一纯布面 ROI');
        return `<div class="special-node color-fidelity-fit-special" data-special-node="color-fidelity-fit">
            <p class="muted-note">只在生成图的指定商品区域内追色；原始生成图不会被覆盖。ROI 格式：x,y,width,height。</p>
            <div class="special-input-grid"><label>参考商品 ROI<input data-color-fidelity-field="colorFidelityReferenceRoi" value="${esc(node.colorFidelityReferenceRoi)}"></label><label>生成结果 ROI<input data-color-fidelity-field="colorFidelityGeneratedRoi" value="${esc(node.colorFidelityGeneratedRoi)}"></label></div>
            <label>参考图应用区域 ROI（整件同色面料）<input data-color-fidelity-field="colorFidelityReferenceApplyRoi" value="${esc(node.colorFidelityReferenceApplyRoi)}" placeholder="与生成图应用区域一起填写"></label>
            <label>生成图应用区域 ROI（整块同色面料）<input data-color-fidelity-field="colorFidelityApplyRoi" value="${esc(node.colorFidelityApplyRoi)}" placeholder="留空只处理生成结果 ROI"></label>
            <label class="color-fidelity-strength">追色强度 <output data-color-fidelity-strength-value>${Math.round(node.colorFidelityStrength * 100)}%</output><input type="range" min="0.1" max="1" step="0.01" value="${node.colorFidelityStrength}" data-color-fidelity-strength aria-label="追色强度"></label>
            <label>色彩模型<select data-color-fidelity-field="colorFidelityModel"><option value="quantile" ${node.colorFidelityModel === 'quantile' ? 'selected' : ''}>Lab 分位数</option><option value="affine" ${node.colorFidelityModel === 'affine' ? 'selected' : ''}>Lab 仿射</option></select></label>
            ${[['Lightness','亮度 L*',-25,25,.5],['Contrast','对比度',.5,1.5,.01],['Chroma','饱和度',.3,1.8,.01],['AShift','红绿偏移 a*',-30,30,.5],['BShift','黄蓝偏移 b*',-30,30,.5]].map(([key,label,min,max,step]) => `<label>${label} <output data-color-value="colorFidelity${key}">${node['colorFidelity'+key]}</output><input type="range" min="${min}" max="${max}" step="${step}" data-color-fidelity-field="colorFidelity${key}" value="${node['colorFidelity'+key]}"></label>`).join('')}
            <label>面料名称<input data-color-fidelity-field="colorFidelityProfileName" value="${esc(node.colorFidelityProfileName || '')}" placeholder="例如：棕色斜纹裤 / 面料编号"></label>
            <div><button type="button" data-color-profile="save">保存当前参数到面料库</button><button type="button" data-color-profile="load">刷新面料库</button></div>
            <label>复用面料档案<select data-color-profile-select><option value="">选择档案后重新验证</option>${(node.colorFidelityProfiles || []).map((p,i)=>`<option value="${i}">${esc(p.name)}</option>`).join('')}</select></label>
            <p class="muted-note">保存的是参数草稿，不代表色号已稳定。换新生成图后加载档案，重新选择布面区域并验证。</p>
            <p class="pose-status ${node.colorFidelityStatus === 'running' ? 'running' : result?.passed ? 'success' : result ? 'failed' : ''}"><span></span><b>${esc(status)}</b></p>
            ${result ? `<div class="special-output-row"><span>强度 ${Math.round((result.strength || node.colorFidelityStrength) * 100)}% · 前 ${esc(result.before?.delta_e00_mean)} DeltaE00 / 后 ${esc(result.after?.delta_e00_mean)} DeltaE00 / 覆盖度 ${esc(result.after?.palette_overlap)}</span></div>` : ''}
            <div class="special-output-row"><button type="button" class="special-primary" data-special-action="run-color-fidelity-fit"><i data-lucide="palette"></i><span>${result ? '按当前强度重新追色并复验' : '智能追色并复验'}</span></button></div>
        </div>`;
    }
    function bindColorFidelityFit(root, node, options={}){
        normalizeColorFidelityFit(node);
        const profileKeys = {model:'Model',lightness:'Lightness',contrast:'Contrast',chroma:'Chroma',a_shift:'AShift',b_shift:'BShift',strength:'Strength'};
        root.querySelectorAll('[data-color-profile]').forEach(button => button.addEventListener('click', async event => {
            event.stopPropagation();
            try {
                const saving = button.dataset.colorProfile === 'save';
                const name = String(node.colorFidelityProfileName || '').trim();
                if(saving && !name) throw new Error('请填写面料名称');
                const payload = {name, metrics:node.colorFidelityResult?.after || {}};
                Object.entries(profileKeys).forEach(([key,suffix])=>payload[key]=node['colorFidelity'+suffix]);
                const response = await fetch('/api/canvas/color-fidelity-profiles', saving ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)} : {});
                if(!response.ok) throw new Error('面料库操作失败：'+response.status);
                node.colorFidelityProfiles = (await response.json()).profiles || [];
                notify(options,node,true); options.toast?.(saving ? '已保存参数草稿，可在新图上复用验证' : '面料库已刷新');
            } catch(error) { options.toast?.(error.message); }
        }));
        root.querySelector('[data-color-profile-select]')?.addEventListener('change', event => {
            if(event.target.value === '') return;
            const profile = node.colorFidelityProfiles?.[Number(event.target.value)];
            if(!profile) return;
            Object.entries(profileKeys).forEach(([key,suffix])=>{ if(profile[key] != null) node['colorFidelity'+suffix]=profile[key]; });
            node.colorFidelityProfileName=profile.name; node.colorFidelityResult=null;
            normalizeColorFidelityFit(node); notify(options,node,true);
        });
        root.querySelectorAll('[data-color-fidelity-field]').forEach(control => {
            control.addEventListener('pointerdown', event => event.stopPropagation());
            control.addEventListener('input', event => { const key=event.target.dataset.colorFidelityField; node[key]=event.target.value; const value=root.querySelector('[data-color-value="'+key+'"]'); if(value) value.textContent=event.target.value; });
            control.addEventListener('change', event => { node[event.target.dataset.colorFidelityField] = event.target.value; normalizeColorFidelityFit(node); notify(options, node, true); });
        });
        const strength = root.querySelector('[data-color-fidelity-strength]');
        const strengthValue = root.querySelector('[data-color-fidelity-strength-value]');
        strength?.addEventListener('pointerdown', event => event.stopPropagation());
        strength?.addEventListener('input', event => {
            node.colorFidelityStrength = Number(event.target.value);
            if(strengthValue) strengthValue.textContent = `${Math.round(node.colorFidelityStrength * 100)}%`;
            notify(options, node, false);
        });
        strength?.addEventListener('change', event => { node.colorFidelityStrength = Number(event.target.value); normalizeColorFidelityFit(node); notify(options, node, true); });
        root.querySelector('[data-special-action="run-color-fidelity-fit"]')?.addEventListener('click', async event => {
            event.preventDefault(); event.stopPropagation();
            try {
                const inputs = options.getColorFidelityInputs?.(node) || {};
                if(!inputs.reference?.url || !inputs.generated?.url) throw new Error('请连接参考商品图和生成结果');
                node.colorFidelityStatus = 'running'; node.colorFidelityError = ''; notify(options, node, true);
                const result = await options.runColorFidelityFit?.(node, inputs);
                if(!result?.image_url) throw new Error('智能追色没有返回图片');
                node.colorFidelityResult = result;
                node.colorFidelityStatus = 'done';
                setOutputItem(node, {url:result.image_url, name:'color-match-preview.png', kind:'image'}, options);
                notify(options, node, true);
                options.toast?.(result.passed ? '智能追色已通过严格复验' : '智能追色完成，但未通过严格复验');
            } catch(error) {
                node.colorFidelityStatus = 'failed'; node.colorFidelityError = error.message || '智能追色失败'; notify(options, node, true); options.toast?.(node.colorFidelityError);
            }
        });
    }

    window.addEventListener('message', event => {
        if(event.origin && event.origin !== location.origin) return;
        if(event.data?.type === 'depth-map-settings:changed') applyDepthMapSettingsMessage(event.data);
    });
    refreshDepthMapSettings(false).catch(() => {});

    window.CanvasSpecialNodes = {
        DEFAULT_PANORAMA_PROMPT, DEFAULT_ANGLE_PROMPT,
        panoramaBodyHtml, poseBodyHtml, depthMapBodyHtml, depthVideoBodyHtml, director3dBodyHtml, poseReplicateBodyHtml, poseReplicateInputModeHtml, syncPoseReplicateInputLayout, angleBodyHtml, angleReferenceForNode, colorFidelityFitBodyHtml,
        bindPanorama, bindPose, bindDepthMap, bindDepthVideo, bindDirector3d, bindPoseReplicate, bindAngle, bindColorFidelityFit,
        buildAnglePrompt, outputItem, sourceSignature, uploadBlob, normalizePanorama, normalizeAngle, generateReferenceDepth,
        disposePanoramaCanvas, disposePanoramasIn, normalizeEditGeneration,
        refreshDepthMapSettings, activeDepthMapMode
    };
})();
