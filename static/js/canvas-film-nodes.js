(function(){
    'use strict';

    const TYPES = ['film-storyboard','film-video','film-character-sheet'];
    const LINE_ART_TYPE = 'film-line-art';
    const ROLE_ORDER = {
        'film-storyboard': ['actor','outfit','prop','scene','sketch','depth','reference'],
        'film-video': ['storyboard','actor','outfit','prop'],
        'film-line-art': ['source'],
    };
    const TITLES = {
        'film-character-sheet':'角色设定设计器',
        'film-storyboard':'分镜合成',
        'film-video':'生成视频',
        'film-line-art':'生成线稿分镜',
    };
    const SIZES = {
        'film-character-sheet': {w:440,h:0},
        'film-storyboard': {w:520,h:0},
        'film-video': {w:520,h:0},
        'film-line-art': {w:520,h:0},
    };
    const MODEL_RULES = {
        default: {id:'default', name:'通用', prefix:'图', template:'{ref}是{role}', maxImages:20},
        jimeng: {id:'jimeng', name:'即梦', prefix:'图', template:'{ref}是{role}', maxImages:12},
        // 可灵最新 Prompt Syntax 2.0 使用 <<<image_N>>> 等 Omni 引用标签；编号
        // 必须与真实输入端口的上传顺序一致，不能再用脱离端口的自然图号。
        kling: {id:'kling', name:'可灵', prefix:'<<<image_', template:'<<<image_{index}>>>={role}', maxImages:12},
        minimax: {id:'minimax', name:'MiniMax H3', prefix:'Picture ', template:'<Picture {index}> is {role}', maxImages:9},
    };
    const isYouyunH3 = node => node?.apiProvider === 'youyun-h3';
    const YOUYUN_H3_RESOLUTIONS = ['768P','1080P','2K'];
    const H3_DEFAULT_RESOLUTION = '0.2MP 16:9 - 608x352';
    const H3_RESOLUTION_PRESETS = [
        '0.2MP 21:9 - 672x288','0.3MP 21:9 - 896x384','0.5MP 21:9 - 1120x480',
        '0.2MP 16:9 - 608x352','0.3MP 16:9 - 736x416','0.4MP 16:9 - 864x480','0.5MP 16:9 - 960x544','0.6MP 16:9 - 1056x608',
        '0.2MP 4:3 - 512x384','0.3MP 4:3 - 640x480','0.4MP 4:3 - 768x576','Square 512x512',
        '0.2MP 3:4 - 384x512','0.3MP 3:4 - 480x640','0.4MP 3:4 - 576x768',
        '0.2MP 9:16 - 352x608','0.3MP 9:16 - 416x736','0.4MP 9:16 - 480x864'
    ];
    function h3AspectForResolution(resolution=''){
        const value=String(resolution || '').trim();
        if(value === 'Square 512x512') return '1:1';
        return value.match(/\b(21:9|16:9|4:3|3:4|9:16)\b/)?.[1] || '';
    }
    function h3ResolutionForAspect(aspectRatio='', resolution=''){
        const target=['21:9','16:9','4:3','1:1','3:4','9:16'].includes(aspectRatio) ? aspectRatio : '16:9';
        const candidates=H3_RESOLUTION_PRESETS.filter(value=>h3AspectForResolution(value) === target);
        const megapixels=String(resolution || '').match(/^(\d+(?:\.\d+)?)MP\b/i)?.[1] || '';
        return candidates.find(value=>megapixels && value.startsWith(`${megapixels}MP `)) || candidates[0] || H3_DEFAULT_RESOLUTION;
    }
    function syncH3Dimensions(node, changedField='aspectRatio'){
        if(isYouyunH3(node)){
            node.aspectRatio=['21:9','16:9','4:3','1:1','3:4','9:16','adaptive'].includes(node.aspectRatio) ? node.aspectRatio : '16:9';
            node.resolution=YOUYUN_H3_RESOLUTIONS.includes(node.resolution) ? node.resolution : '768P';
            node.duration=clamp(node.duration || 5,4,30);
            return node;
        }
        if(!node) return node;
        if(changedField === 'resolution') node.aspectRatio=h3AspectForResolution(node.resolution) || node.aspectRatio || '16:9';
        else {
            node.aspectRatio=['21:9','16:9','4:3','1:1','3:4','9:16'].includes(node.aspectRatio) ? node.aspectRatio : '16:9';
            node.resolution=h3ResolutionForAspect(node.aspectRatio,node.resolution);
        }
        return node;
    }
    const LINE_ART_PROMPT = '这是导演审阅用的专业黑白线稿分镜转换任务。请把参考视频帧重绘为标准电影分镜线稿，不是照片滤镜，也不是简单边缘检测。必须保留景别、机位、透视、主体位置与大小、人物数量、人物距离与朝向、肢体动作、视线方向、必要道具和场景空间关系。人物统一替换为无身份、无外貌、无服装特征的中性分镜人偶：光滑空白椭圆头部、完全留白的脸、简洁几何体块和圆柱四肢，只用外轮廓、关节转折和少量结构线表达动作；禁止脸部、发型、肤色、服装、配饰和写实人体细节。背景只保留机位、景别、主体位置、前中后景、主要灯架、摄影机和遮挡关系所必需的长轮廓与几何形状，使用白底细黑线和少量排线，移除颜色、照片纹理、品牌、水印、字幕和无关杂物。禁止添加分镜编号、镜头参数、对白框、箭头、边框、表格或任何文字，只输出单张纯黑白分镜画面。';

    function esc(value){
        return String(value == null ? '' : value)
            .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
            .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
    }
    function clamp(value,min,max){ return Math.max(min,Math.min(max,Number(value) || min)); }
    function isType(type){ return TYPES.includes(type) || type === LINE_ART_TYPE; }
    function title(type){ return TITLES[type] || ''; }
    function size(type){ return SIZES[type] || null; }
    function isGenerator(type){ return isType(type); }
    function canOutput(type){ return isType(type); }

    function actorLabel(index, noun='演员'){
        return `${noun}${String.fromCharCode(65 + Math.max(0, Number(index) || 0))}`;
    }
    function normalize(node){
        if(!node || !isType(node.type)) return node;
        if(node.type === 'film-character-sheet') return window.CanvasCharacterSheet.normalize(node);
        node.actorCount = clamp(node.actorCount || 1, 1, 8);
        node.prompt = String(node.prompt || '');
        node.running = Boolean(node.running);
        node.runError = String(node.runError || '');
        node.generatedOutputs = Array.isArray(node.generatedOutputs) ? node.generatedOutputs : [];
        node.visionProvider = String(node.visionProvider || '');
        node.visionModel = String(node.visionModel || '');
        node.promptWebSearch = node.promptWebSearch === true;
        if(node.type === 'film-storyboard'){
            node.storyboardMode = node.storyboardMode === 'batch' ? 'batch' : 'single';
            node.storyboardBatchAspectRatio = node.storyboardBatchAspectRatio || 'source';
            node.storyboardGrain = Number.isFinite(Number(node.storyboardGrain)) ? Math.round(Math.max(0,Math.min(10,Number(node.storyboardGrain)))) : 0;
            node.aspectRatio = node.aspectRatio || '16:9';
            node.resolution = node.resolution || '2k';
            node.quality = node.quality || 'high';
            node.count = clamp(node.count || 1, 1, 4);
        } else if(node.type === LINE_ART_TYPE){
            node.apiProvider = String(node.apiProvider || '');
            node.model = String(node.model || '');
            node.aspectRatio = node.aspectRatio || 'source';
            node.resolution = node.resolution || '2k';
            node.quality = node.quality || 'high';
            node.batchStatus = String(node.batchStatus || 'idle');
            node.batchError = String(node.batchError || '');
            node.batchCompleted = Math.max(0, Number(node.batchCompleted) || 0);
        } else {
            const h3 = modelRule(node.apiProvider, node.model).id === 'minimax';
            node.duration = clamp(node.duration || 5, isYouyunH3(node) ? 4 : 1, isYouyunH3(node) ? 30 : h3 ? 15 : 60);
            node.aspectRatio = node.aspectRatio || '16:9';
            // H3 使用 MP/像素预设；其他影视模型保留原有 1080P 默认值。
            node.resolution = String(node.resolution || (h3 ? H3_DEFAULT_RESOLUTION : '1080p'));
            if(h3 && !isYouyunH3(node) && !H3_RESOLUTION_PRESETS.includes(node.resolution)) node.resolution = H3_DEFAULT_RESOLUTION;
            if(h3) syncH3Dimensions(node,'aspectRatio');
            const rawSteps = Number(node.steps);
            node.steps = h3
                ? (Number.isFinite(rawSteps) ? rawSteps : 12)
                : clamp(node.steps || 12, 4, 30);
            node.apiProvider = String(node.apiProvider || '');
            node.model = String(node.model || '');
            node.enhancePrompt = node.enhancePrompt !== false;
            node.multimodal = Boolean(node.multimodal);
            node.useFrameRoles = Boolean(node.useFrameRoles);
        }
        return node;
    }
    function createNode(type, point={}, defaults={}){
        if(!isType(type)) return null;
        const node = normalize({
            id:'', type, x:Number(point.x || 0), y:Number(point.y || 0), actorCount:1,
            prompt:'', inputs:[], generatedOutputs:[], running:false, runError:'', ...defaults,
        });
        return node;
    }
    function effectiveActorCount(node){
        const explicit = clamp(node?.actorCount || 1, 1, 8);
        const inherited = clamp(node?.autoActorCount || 0, 0, 8);
        return Math.max(explicit, inherited);
    }
    function actorAssetPorts(i, noun='演员'){
        const actor = actorLabel(i,noun);
        return [
            {role:`actor-${i}`,label:actorLabel(i,'演员'),title:`连接${actor}主体参考图`},
            {role:`outfit-${i}`,label:`服装${String.fromCharCode(65+i)}`,title:`连接${actor}服装参考图`},
            {role:`prop-${i}`,label:`道具${String.fromCharCode(65+i)}`,title:`连接${actor}道具参考图`},
        ];
    }
    function inputPorts(nodeOrType){
        const node = typeof nodeOrType === 'string' ? {type:nodeOrType,actorCount:1} : normalize(nodeOrType || {});
        if(node.type === 'film-character-sheet') return window.CanvasCharacterSheet.inputPorts();
        const count = effectiveActorCount(node);
        if(node.type === 'film-storyboard'){
            return [
                ...Array.from({length:count}, (_,i) => actorAssetPorts(i,'演员')).flat(),
                {role:'scene',label:'场景',title:'连接一张或多张用户背景图；AI 按镜头匹配场景与取景位置，参考图色光应用到选定场景'},
                {role:'sketch',label:'线稿分镜',title:'连接线稿图片或编组输出；批量时每张生成一个镜头'},
                {role:'depth',label:'深度图',title:'连接已有深度图，直接控制姿势与空间，不再提取深度'},
                {role:'reference',label:'参考图',title:'连接原始照片或编组输出，自动提取深度并参考原图色彩光线'},
            ];
        }
        if(node.type === 'film-video'){
            return [
                {role:'storyboard',label:'分镜图',title:'连接分镜图或首帧参考'},
                {role:'prompt',label:'提示词',title:'连接外部提示词、提示词组或 AI 输出'},
                ...Array.from({length:count}, (_,i) => actorAssetPorts(i,'演员')).flat(),
                {role:'reference-video',label:'视频参考',title:'连接深度视频或其他参考视频，用于动作与空间位置关系；润色/解析只登记标签，不把视频发送给 AI 助手'},
                ...(modelRule(node.apiProvider, node.model).id === 'minimax' ? [
                    {role:'reference-audio',label:'参考音频',title:'最多 3 个参考音频，需同时连接参考图片或参考视频'},
                ] : []),
            ];
        }
        if(node.type === LINE_ART_TYPE){
            return [{role:'source',label:'视频帧 / 分镜组',title:'连接视频帧组、分镜图组或图像输出'}];
        }
        return [];
    }
    function roleLabel(node, role, asset={}){
        const match = String(role || '').match(/^(actor|outfit|prop)-(\d+)$/);
        const isProductDetail = String(asset?.sourceRole || asset?.reference_type || '').toLowerCase() === 'detail'
            || asset?.isProductDetail === true;
        const withProductDetail = label => isProductDetail ? `${label}产品细节` : label;
        if(match){
            const index = Number(match[2]);
            if(match[1] === 'actor') return withProductDetail(actorLabel(index,'演员'));
            if(match[1] === 'outfit') return withProductDetail(`服装${String.fromCharCode(65 + index)}`);
            return withProductDetail(`道具${String.fromCharCode(65 + index)}`);
        }
        return withProductDetail(node.type === 'film-storyboard'
            ? ({scene:'场景',sketch:'线稿分镜',depth:'深度图',reference:'参考图（构图与色光）'}[role] || role)
                : node.type === LINE_ART_TYPE
                    ? ({source:'视频帧 / 分镜组'}[role] || role)
                : ({storyboard:'分镜图',prompt:'提示词','reference-video':'视频参考','reference-audio':'参考音频'}[role] || role));
    }
    function modelRule(provider='', model=''){
        if(provider === 'kling-cli' && model === 'kling-video-v4_0_flash') return {...MODEL_RULES.default,name:'可灵4.0 Flash',maxImages:10};
        if(provider === 'youyun-h3' || provider === 'minimax-h3') return MODEL_RULES.minimax;
        if(provider === 'linkfox') return {...MODEL_RULES.default,name:'LinkFox'};
        const text = `${provider} ${model}`.toLowerCase();
        if(text.includes('minimax') || text.includes('h3')) return MODEL_RULES.minimax;
        if(text.includes('kling') || text.includes('可灵')) return MODEL_RULES.kling;
        if(text.includes('jimeng') || text.includes('即梦') || text.includes('seedance')) return MODEL_RULES.jimeng;
        return MODEL_RULES.default;
    }
    function assetList(node, assets=[]){
        normalize(node);
        const refs = [];
        const byRole = new Map();
        (assets || []).forEach(item => {
            const role = String(item?.role || item?.inputRole || '');
            const list = byRole.get(role) || [];
            const ref = item?.ref || item;
            if(ref?.url) list.push({...ref, role, sourceRole:String(item?.sourceRole || ref?.sourceRole || ref?.role || ref?.reference_type || '')});
            byRole.set(role, list);
        });
        inputPorts(node).forEach(port => {
            // 同一输入端口允许挂接多张参考图；保持端口顺序，再保持同一端口
            // 内的真实连线/上传顺序，后续由 mapping() 统一分配 1-n 编号。
            const roleRefs = byRole.get(port.role) || [];
            roleRefs.forEach(ref => refs.push({...ref, inputRole:port.role, roleLabel:roleLabel(node, port.role, ref)}));
        });
        const mentioned=window.CanvasPromptReferences?.compile(node.prompt||'',refs,{video:node.type==='film-video',provider:node.apiProvider,model:node.model});
        return mentioned?mentioned.refs.map(ref=>ref.inputRole?ref:{...ref,inputRole:'reference',roleLabel:ref.name||'提示词引用'}):refs;
    }
    function mapping(node, assets=[], options={}){
        const rule = modelRule(node.apiProvider || options.provider, node.model || options.model);
        const assetRefs = assetList(node, assets).filter(ref => (ref.kind || 'image') === 'image');
        const refs = (node.type === LINE_ART_TYPE || isYouyunH3(node) ? assetRefs : assetRefs.slice(0, rule.maxImages)).map((ref,index) => ({
            ...ref,
            assetIndex:index + 1,
            asset_index:index + 1,
            input_role:ref.inputRole || '',
            role_label:ref.roleLabel || roleLabel(node, ref.inputRole),
        }));
        const lines = refs.map((ref,index) => {
            const n = index + 1;
            const refLabel = rule.id === 'minimax' ? `${n}` : `${rule.prefix}${n}`;
            return rule.template.replace('{index}',String(n)).replace('{ref}',refLabel).replace('{role}',ref.roleLabel || roleLabel(node,ref.inputRole));
        });
        return {rule, refs, lines, text:lines.join(rule.id === 'minimax' ? '; ' : '，')};
    }
    function externalPromptText(node, options={}){
        const value = typeof options.promptText === 'function' ? options.promptText(node) : options.promptText;
        return String(value || '').trim();
    }
    function submissionExternalPromptText(node, options={}){
        const text=externalPromptText(node, options);
        const consumed=String(node?._videoPromptExternalSnapshot || '').trim();
        return consumed && text === consumed ? '' : text;
    }
    function effectivePrompt(node, options={}){
        const prompt=[externalPromptText(node, options), String(node?.prompt || '').trim()].filter(Boolean).join('\n\n');
        return window.CanvasPromptReferences?.compile(prompt,assetList(node,options.assets?.(node)||[]),{video:node.type==='film-video',provider:node.apiProvider,model:node.model}).prompt||prompt;
    }
    function rememberExternalPromptSnapshot(node, options={}){
        if(!node || node.type !== 'film-video') return;
        const text=externalPromptText(node, options);
        if(text) node._videoPromptExternalSnapshot=text;
        else delete node._videoPromptExternalSnapshot;
    }
    function resetVideoPromptTask(node, currentPrompt){
        const current=String(currentPrompt || '');
        const previous=node.videoPromptTaskResult;
        const source=previous && current===previous.result ? previous.source : current;
        delete node.videoPromptTaskResult;
        delete node.videoPromptLastResult;
        delete node._videoPromptExternalSnapshot;
        node.prompt=source;
        return source;
    }
    function buildPrompt(node, assets=[], options={}){
        const media = assetList(node,assets);
        const motionRefs = node.type === 'film-video' ? media.filter(ref => ref.kind === 'video' || ref.kind === 'audio') : [];
        const map = mapping(node, motionRefs.length ? assets.filter(item => !['video','audio'].includes((item?.ref || item)?.kind)) : assets, options);
        const rawPrompt=[externalPromptText(node, options),String(node.prompt||'').trim()].filter(Boolean).join('\n\n');
        const compiled=window.CanvasPromptReferences?.compile(rawPrompt,[...map.refs,...motionRefs],{video:node.type==='film-video',provider:node.apiProvider,model:node.model});
        const prompt = compiled?.prompt||rawPrompt;
        const hasProductDetail = map.refs.some(ref => ref.sourceRole === 'detail' || ref.isProductDetail === true);
        const prefix = map.text ? `资产映射：${map.text}。${hasProductDetail ? '产品主图与产品细节均为同一产品的证据，生成时必须优先保持产品结构、材质、颜色、Logo和文字真实一致。' : ''}` : '';
        const refs=compiled?.refs||[...map.refs,...motionRefs];
        if(String(node.prompt||'').includes('⟦ref:')&&!isYouyunH3(node)&&refs.filter(ref=>(ref.kind||'image')==='image').length>map.rule.maxImages)throw new Error(`当前模型最多接受 ${map.rule.maxImages} 张图片，请减少引用`);
        return {prompt:[prefix,prompt].filter(Boolean).join('\n'), refs, map};
    }
    function promptOriginKey(payload){
        const original=String(payload.prompt || '').trim().replace(/^资产映射：[^\n]*(?:\n|$)/, '');
        const value=JSON.stringify([original,(payload.images || []).map(ref=>[ref.url,ref.role || '',ref.input_role || '']),payload.videos || [],payload.audios || []]);
        let hash=2166136261;
        for(let i=0;i<value.length;i++) hash=Math.imul(hash ^ value.charCodeAt(i),16777619);
        return `${value.length}:${hash >>> 0}`;
    }
    function promptSettingsKey(payload){
        return JSON.stringify([payload.duration,payload.aspect_ratio || '',payload.resolution || '',Boolean(payload.generate_audio),payload.model_parameters || {},Boolean(payload.multimodal),payload.linkfox_mode || 'reference',payload.linkfox_camera || 'single']);
    }
    function rememberVideoPromptResult(node,request){
        if(!node || !request?.prompt_origin_key || !request?.prompt) return;
        node.videoPromptLastResult={originKey:request.prompt_origin_key,prompt:request.prompt,
            provider:request.provider_id,model:request.model,settingsKey:promptSettingsKey(request),
            imageSources:(request.image_mapping || []).map(item=>({url:item.url,role:item.frame_role || ''}))};
    }
    function videoPromptSubmission(node, payload){
        Object.assign(payload,window.CanvasPromptReferences?.prepare(payload,{video:true})||payload);
        // 直接使用上一模型真正采用的提示词，不经过H3中转，也不重新读取图片。
        const original=String(payload.prompt || '').trim().replace(/^资产映射：[^\n]*(?:\n|$)/, '');
        const originKey=promptOriginKey(payload);
        const previous=node?.videoPromptLastResult;
        const reuse=previous?.originKey===originKey;
        const history=node?.videoPromptSources || (node?.videoPromptSource ? [node.videoPromptSource] : []);
        const source=history.find(item=>item.prompt===original);
        const sourceModel=reuse ? previous.model : (source?.model || '');
        const sourceProvider=reuse ? previous.provider : (source?.provider || '');
        if(node && !source){
            node.videoPromptSource={prompt:original,model:payload.model || '',provider:payload.provider_id || ''};
            node.videoPromptSources=[node.videoPromptSource,...history].slice(0,4);
        }
        const sameTarget=reuse && previous.provider===payload.provider_id && previous.model===payload.model
            && previous.settingsKey===promptSettingsKey(payload);
        let images=payload.images;
        if(reuse && previous.imageSources?.length===images?.length){
            const remaining=[...images];
            const ordered=previous.imageSources.map(source=>{
                const index=remaining.findIndex(ref=>ref.url===source.url && (ref.role || '')===source.role);
                return index>=0 ? remaining.splice(index,1)[0] : null;
            });
            if(ordered.every(Boolean)) images=ordered;
        }
        return {...payload,images,prompt:reuse ? previous.prompt : payload.prompt,
            auto_adapt_prompt:!sameTarget,auto_parse_media:!original && !reuse,prompt_origin_key:originKey,
            prompt_source_model:sourceModel,prompt_source_provider:sourceProvider,
            linkfox_mode:node?.linkfoxMode || payload.linkfox_mode || 'reference',
            linkfox_is_pro:Boolean(node?.linkfoxIsPro || payload.linkfox_is_pro),
            linkfox_camera:node?.linkfoxCamera || payload.linkfox_camera || 'single',
            prompt_optimizer_provider:node?.visionProvider || '',prompt_optimizer_model:node?.visionModel || ''};
    }
    function videoGenerationOutputs(items, request){
        if(!request?.prompt_adaptation && !request?.prompt_origin_key) return items;
        return items.map(item => ({...(typeof item === 'string' ? {url:item,kind:'video'} : item),
            generation_request:request}));
    }
    function lineArtPrompt(node){
        return [LINE_ART_PROMPT,String(node?.prompt || '').trim()].filter(Boolean).join('\n');
    }
    function itemPreview(item){
        if(!item?.url) return '<i data-lucide="image"></i>';
        if(typeof window.canvasPreviewImgHtml === 'function') return window.canvasPreviewImgHtml(item.url, 256, 'alt=""');
        return `<img src="${esc(item.url)}" alt="" loading="lazy">`;
    }
    function depthPreviewHtml(node,ref){
        if(ref.inputRole!=='reference') return '';
        const state=(node.storyboardDepthPreviews || []).find(item=>item.sourceUrl===ref.url);
        if(!state) return '';
        if(state.status==='ready' && state.url){
            const preview = typeof window.canvasPreviewImgHtml === 'function'
                ? window.canvasPreviewImgHtml(state.url, 256, 'alt="对应深度图"')
                : `<img src="${esc(state.url)}" alt="对应深度图" loading="lazy">`;
            return `<span class="film-depth-preview is-ready" title="参考图对应深度图已提取">${preview}<small>深度</small></span>`;
        }
        const failed=state.status==='error';
        return `<span class="film-depth-preview is-${failed ? 'error' : state.status}" title="${esc(failed ? (state.error || '深度图提取失败') : state.status==='running' ? (state.message || '正在提取深度图') : '等待提取深度图')}"><i data-lucide="${failed ? 'circle-alert' : 'loader-circle'}"></i><small>${failed ? '失败' : state.status==='running' ? '提取中' : '等待'}</small></span>`;
    }
    function mappingHtml(node, assets=[], options={}){
        const map = mapping(node, assets, options);
        if(!map.refs.length) return '<div class="film-empty-note">连接资产后会自动建立图像映射</div>';
        return `<div class="film-mapping-list">${map.refs.map((ref,index) => `<span class="film-mapping-chip"><b>${index + 1}. ${esc(ref.roleLabel || '参考资产')}</b><i>${itemPreview(ref)}</i><em>${esc(ref.name || '已连接')}</em>${depthPreviewHtml(node,ref)}</span>`).join('')}</div>`;
    }
    function promptHtml(node, options={}){
        const refs = (options.assets?.(node) || []).filter(item => (item?.ref || item)?.url);
        const kinds = refs.map(item => String((item?.ref || item)?.kind || 'image').toLowerCase());
        const hasPrompt = Boolean(effectivePrompt(node, options) || options.promptConnected?.(node));
        const autoParse = node.type === 'film-video' && !hasPrompt && kinds.some(kind=>['image','video','audio'].includes(kind)) && kinds.every(kind=>['image','video','audio'].includes(kind));
        const polish = node.type === 'film-video' ? `<button type="button" class="prompt-polish-btn film-prompt-polish${autoParse ? ' auto-parse' : ''}" data-film-action="polish" data-film-prompt-mode="${autoParse ? 'auto-parse' : 'polish'}" title="${autoParse ? '按图片顺序分析画面并生成视频提示词' : '按当前视频模型规范润色提示词'}"><i data-lucide="${autoParse ? 'scan-eye' : 'wand-sparkles'}"></i><span>${autoParse ? '自动解析' : '润色'}</span></button>` : '';
        const searchToggle = node.type === 'film-video' ? `<label class="video-prompt-search-toggle"><input type="checkbox" data-video-prompt-search ${node.promptWebSearch === true ? 'checked' : ''}>联网案例增强（可选）</label>` : '';
        return `<label class="film-prompt-field"><span>生成需求</span><div class="film-prompt-editor-wrap"><textarea data-film-field="prompt" rows="5" placeholder="${node.type==='film-storyboard' ? (node.storyboardMode==='batch' ? '填写所有镜头共用的补充要求；每镜构图、动作与色光自动参照对应图片' : '填写画面、服化道和光线要求；输入 @ 可引用资产') : '输入镜头、动作、镜头运动、节奏和声音要求；输入 @ 可引用映射资产'}">${esc(node.prompt)}</textarea>${polish}</div></label>${searchToggle}`;
    }
    function inputSlotHtml(node, port, options={}){
        const assets = options.assets?.(node) || [];
        const count = assets.filter(item => String(item?.role || item?.inputRole || '') === port.role && (item?.ref || item)?.url).length;
        const connected = Boolean(count || options.connected?.(node, port.role));
        const state = connected ? '已连接' : '可选输入';
        const stateHtml = connected ? '<span class="film-input-status-dot" aria-hidden="true"></span>已连接' + (count ? ` ${count} 张` : '') : state;
        return `<div class="film-input-row" data-input-role="${esc(port.role)}" data-port-index="${Number(options.index || 0)}"><span><i data-lucide="${connected ? 'circle-check' : 'circle-dashed'}"></i><strong>${esc(port.label)}</strong></span><b class="${connected ? 'has-input' : ''}">${stateHtml}</b></div>`;
    }
    function h3ResolutionOptions(selected){
        const value = H3_RESOLUTION_PRESETS.includes(String(selected || '')) ? String(selected) : H3_DEFAULT_RESOLUTION;
        return H3_RESOLUTION_PRESETS.map(item => `<option value="${esc(item)}" ${item === value ? 'selected' : ''}>${esc(item)}</option>`).join('');
    }
    function youyunH3VideoSettingsHtml(node, providerOptions='', modelOptions=''){
        return `<div class="film-video-settings film-video-settings-h3">
            <div class="gen-settings-row film-video-provider-grid"><select class="select-lite" data-film-field="apiProvider">${providerOptions}</select><select class="select-lite" data-film-field="model">${modelOptions}</select></div>
            <div class="muted-note film-video-h3-note">优云智算H3 参数</div>
            <div class="gen-settings-row film-video-primary-grid">
                <label class="field"><div class="setting-title">时长（4–30 秒）</div><input class="setting-input" data-film-field="duration" type="number" min="4" max="30" step="1" value="${Number(node.duration || 5)}"></label>
                <label class="field"><div class="setting-title">画幅比例</div><select class="select-lite" data-film-field="aspectRatio">${['21:9','16:9','4:3','1:1','3:4','9:16','adaptive'].map(value => `<option value="${value}" ${value === (node.aspectRatio || '16:9') ? 'selected' : ''}>${value}</option>`).join('')}</select></label>
                <label class="field"><div class="setting-title">分辨率</div><select class="select-lite" data-film-field="resolution">${YOUYUN_H3_RESOLUTIONS.map(value => `<option value="${value}" ${value === node.resolution ? 'selected' : ''}>${value}</option>`).join('')}</select></label>
            </div>
            <div class="gen-settings-row film-video-secondary-grid">
                <div class="field film-video-reference-field"><div class="setting-title">参考能力</div><div class="film-video-field-note">最多 9 图、3 视频、3 音频，素材合计不超过 12 个</div></div>
            </div>
            <div class="gen-settings-row film-video-toggle-grid">
                <button type="button" class="setting-check ${node.multimodal ? 'active' : ''}" data-film-toggle="multimodal"><span class="check-dot"></span>全能参考</button>
                <button type="button" class="setting-check ${node.useFrameRoles ? 'active' : ''}" data-film-toggle="useFrameRoles"><span class="check-dot"></span>首尾帧模式</button>
                <button type="button" class="setting-check ${node.muteAudio ? 'active' : ''}" data-film-toggle="muteAudio"><span class="check-dot"></span>移除音轨</button>
                <button type="button" class="setting-check ${node.watermark ? 'active' : ''}" data-film-toggle="watermark"><span class="check-dot"></span>添加水印</button>
            </div>
        </div>`;
    }
    function h3VideoSettingsHtml(node, providerOptions='', modelOptions=''){
        if(isYouyunH3(node)) return youyunH3VideoSettingsHtml(node, providerOptions, modelOptions);
        return `<div class="film-video-settings film-video-settings-h3">
            <div class="gen-settings-row film-video-provider-grid"><select class="select-lite" data-film-field="apiProvider">${providerOptions}</select><select class="select-lite" data-film-field="model">${modelOptions}</select></div>
            <div class="muted-note film-video-h3-note">MiniMax H3 参数</div>
            <div class="gen-settings-row film-video-primary-grid">
                <label class="field"><div class="setting-title">时长（1–15 秒）</div><input class="setting-input" data-film-field="duration" type="number" min="1" max="15" step="1" value="${Number(node.duration || 5)}"></label>
                <label class="field"><div class="setting-title">画幅比例</div><select class="select-lite" data-film-field="aspectRatio">${['21:9','16:9','4:3','1:1','3:4','9:16'].map(value => `<option value="${value}" ${value === (node.aspectRatio || '16:9') ? 'selected' : ''}>${value}</option>`).join('')}</select></label>
                <label class="field"><div class="setting-title">分辨率</div><select class="select-lite" data-film-field="resolution">${h3ResolutionOptions(node.resolution)}</select></label>
            </div>
            <div class="gen-settings-row film-video-secondary-grid">
                <label class="field"><div class="setting-title">采样步数</div><input class="setting-input" data-film-field="steps" type="number" step="1" value="${Number(node.steps || 12)}"></label>
                <div class="field film-video-reference-field"><div class="setting-title">参考能力</div><div class="film-video-field-note">全能参考最多 9 图 + 3 视频 + 3 音频，合计最多 12 个；关键帧模式使用前两张图</div></div>
            </div>
            <div class="gen-settings-row film-video-toggle-grid">
                <button type="button" class="setting-check ${node.multimodal ? 'active' : ''}" data-film-toggle="multimodal"><span class="check-dot"></span>全能参考</button>
                <button type="button" class="setting-check ${node.useFrameRoles ? 'active' : ''}" data-film-toggle="useFrameRoles"><span class="check-dot"></span>首尾帧模式</button>
            </div>
        </div>`;
    }
    function genericVideoSettingsHtml(node, providerOptions, modelOptions){
        return `<div class="film-video-settings">
            <div class="gen-settings-row film-video-provider-grid"><select class="select-lite" data-film-field="apiProvider">${providerOptions}</select><select class="select-lite" data-film-field="model">${modelOptions}</select></div>
            <div class="gen-settings-row film-video-primary-grid"><label class="field"><div class="setting-title">时长</div><input class="setting-input" data-film-field="duration" type="number" min="1" max="60" value="${node.duration}"></label><label class="field"><div class="setting-title">画幅</div><select class="select-lite" data-film-field="aspectRatio">${['16:9','9:16','1:1','4:3'].map(value => `<option value="${value}" ${node.aspectRatio===value?'selected':''}>${value}</option>`).join('')}</select></label><label class="field"><div class="setting-title">分辨率</div><select class="select-lite" data-film-field="resolution"><option value="480p" ${node.resolution==='480p'?'selected':''}>480P</option><option value="720p" ${node.resolution==='720p'?'selected':''}>720P</option><option value="1080p" ${node.resolution==='1080p'?'selected':''}>1080P（推荐）</option><option value="4k" ${node.resolution==='4k'?'selected':''}>4K</option></select></label></div>
        </div>`;
    }
    function sceneMatchesHtml(node){
        const groups=new Map();
        (node.storyboardSceneMatches || []).forEach(match=>{
            if(!match.sceneUrl) return;
            const group=groups.get(match.sceneUrl) || {name:match.sceneName || '用户场景',items:[]};
            group.items.push(match);groups.set(match.sceneUrl,group);
        });
        if(!groups.size) return '';
        return `<details class="film-scene-matches" ${node.storyboardSceneMatchesOpen ? 'open' : ''}><summary>最近场景匹配 · ${groups.size} 个任务组</summary>${[...groups.values()].map(group=>`<div><strong>${esc(group.name)} → 镜头 ${group.items.map(match=>Number(match.index)+1).join('、')}</strong>${group.items.map(match=>`<small>镜头 ${Number(match.index)+1}：${esc(match.location)}</small>`).join('')}</div>`).join('')}</details>`;
    }
    function bodyHtml(node, options={}){
        normalize(node);
        if(node.type === 'film-character-sheet') return window.CanvasCharacterSheet.bodyHtml(node);
        const isLineArt = node.type === LINE_ART_TYPE;
        const action = isLineArt ? '生成线稿分镜' : node.type === 'film-storyboard' ? '生成分镜图' : '生成视频';
        const parseText = node.type === 'film-storyboard' ? '解析画面' : '解析动作';
        const providerOptions = ['film-storyboard',LINE_ART_TYPE].includes(node.type)
            ? (options.imageProviderOptions || options.providerOptions)?.(node) || ''
            : options.providerOptions?.(node) || '';
        const modelOptions = ['film-storyboard',LINE_ART_TYPE].includes(node.type)
            ? (options.imageModelOptions || options.modelOptions)?.(node) || ''
            : options.modelOptions?.(node) || '';
        const videoIsH3 = node.type === 'film-video' && modelRule(node.apiProvider, node.model).id === 'minimax';
        const videoSettings = node.type === 'film-video'
            ? (node.apiProvider === 'linkfox'
                ? `<div class="film-video-settings film-video-settings-linkfox"><div class="gen-settings-row film-video-provider-grid"><select class="select-lite" data-film-field="apiProvider">${providerOptions}</select><select class="select-lite" data-film-field="model">${modelOptions}</select></div>${window.CanvasLinkfoxVideo.unifiedSettingsHtml(node)}</div>`
                : node.apiProvider === 'kling-cli' && node.model === 'kling-video-v4_0_flash' && options.klingSettingsHtml
                    ? `<div class="film-video-settings"><div class="gen-settings-row film-video-provider-grid"><select class="select-lite" data-film-field="apiProvider">${providerOptions}</select><select class="select-lite" data-film-field="model">${modelOptions}</select></div>${options.klingSettingsHtml(node)}</div>`
                    : videoIsH3 ? h3VideoSettingsHtml(node, providerOptions, modelOptions) : genericVideoSettingsHtml(node, providerOptions, modelOptions))
            : '';
        const lineArtAssets = isLineArt ? (options.assets?.(node) || []).filter(item => (item?.ref || item)?.url) : [];
        const lineArtStatus = node.batchStatus === 'running'
            ? `正在并行提交 ${lineArtAssets.length} 张图片…`
            : node.batchStatus === 'error'
                ? (node.batchError || '部分图片处理失败，可在输出节点重试')
                : node.batchStatus === 'done'
                    ? `已完成 ${Number(node.batchCompleted || lineArtAssets.length)} 张图片`
                    : (lineArtAssets.length ? `已连接 ${lineArtAssets.length} 张图片` : '可输入任意数量图片');
        return `<div class="film-node-panel ${node.type}">
            <div class="film-node-scroll">
                <div class="film-node-toolbar"><span class="film-node-kicker">影视制作</span>${node.type === 'film-storyboard' ? `<div class="film-storyboard-mode" role="group" aria-label="分镜生成模式">${['single','batch'].map(mode=>`<button type="button" data-film-mode="${mode}" aria-pressed="${node.storyboardMode===mode}" class="${node.storyboardMode===mode ? 'active' : ''}">${mode==='single' ? '单图' : '批量模式'}</button>`).join('')}</div>` : ''}${isLineArt ? '<span class="film-line-art-badge">逐帧转换</span>' : '<button type="button" class="film-add-actor" data-film-action="add-actor"><i data-lucide="user-round-plus"></i>添加演员</button>'}</div>
                <div class="film-input-list">${inputPorts(node).map((port,index) => inputSlotHtml(node, port, {...options,index})).join('')}</div>
                ${node.type === 'film-storyboard' ? `<div class="film-storyboard-summary" role="status"><strong>${esc(window.CanvasFilmStoryboard?.summary(node,options.assets?.(node)||[]) || '')}</strong><small>线稿 / 深度图控制姿势与机位；连接场景后，AI 自动匹配背景位置，并将参考图色光应用到用户场景。多张背景作为候选，不混合生成。</small>${node.storyboardProgress ? `<small>${esc(node.storyboardProgress)}</small>` : ''}${sceneMatchesHtml(node)}</div>` : ''}
                ${isLineArt ? `<div class="film-line-art-batch-summary"><strong>${esc(lineArtStatus)}</strong><small>每张图片独立提交，批量并行生成</small></div>` : ''}
                <div class="film-mapping-title">资产映射 <small data-film-model-rule></small></div><div data-film-mapping>${mappingHtml(node, options.assets?.(node) || [], options)}</div>
                ${promptHtml(node, options)}
                ${node.type === 'film-video' ? videoSettings : isLineArt ? `<div class="film-image-settings film-line-art-settings"><select data-film-field="apiProvider">${providerOptions}</select><select data-film-field="model">${modelOptions}</select><label>画幅<select data-film-field="aspectRatio"><option value="source" ${node.aspectRatio==='source'?'selected':''}>源画幅</option><option value="16:9" ${node.aspectRatio==='16:9'?'selected':''}>16:9</option><option value="1:1" ${node.aspectRatio==='1:1'?'selected':''}>1:1</option><option value="9:16" ${node.aspectRatio==='9:16'?'selected':''}>9:16</option><option value="3:2" ${node.aspectRatio==='3:2'?'selected':''}>3:2</option><option value="2:3" ${node.aspectRatio==='2:3'?'selected':''}>2:3</option><option value="4:5" ${node.aspectRatio==='4:5'?'selected':''}>4:5</option></select></label><label>分辨率<select data-film-field="resolution"><option value="1k" ${node.resolution==='1k'?'selected':''}>1K</option><option value="2k" ${node.resolution==='2k'?'selected':''}>2K</option><option value="4k" ${node.resolution==='4k'?'selected':''}>4K</option></select></label><label>质量<select data-film-field="quality"><option value="auto" ${node.quality==='auto'?'selected':''}>自动</option><option value="medium" ${node.quality==='medium'?'selected':''}>标准</option><option value="high" ${node.quality==='high'?'selected':''}>高质量</option></select></label></div>` : `<div class="film-image-settings"><select data-film-field="apiProvider">${providerOptions}</select><select data-film-field="model">${modelOptions}</select><label>画幅<select data-film-field="${node.storyboardMode==='batch' ? 'storyboardBatchAspectRatio' : 'aspectRatio'}">${(node.storyboardMode==='batch' ? ['source','16:9','9:16','1:1','3:4','4:5'] : ['16:9','9:16','1:1','3:4','4:5']).map(ratio=>`<option value="${ratio}" ${(node.storyboardMode==='batch' ? node.storyboardBatchAspectRatio : node.aspectRatio)===ratio?'selected':''}>${ratio==='source' ? '源画幅' : ratio}</option>`).join('')}</select></label><label>分辨率<select data-film-field="resolution"><option ${node.resolution==='1k'?'selected':''}>1k</option><option ${node.resolution==='2k'?'selected':''}>2k</option><option ${node.resolution==='4k'?'selected':''}>4k</option></select></label><label>${node.storyboardMode==='batch' ? '每镜数量' : '生成数量'}<select data-film-field="count" ${node.storyboardMode==='batch' ? 'disabled' : ''}>${[1,2,3,4].map(count => `<option value="${count}" ${(node.storyboardMode==='batch' ? 1 : node.count)===count?'selected':''}>${count} 张</option>`).join('')}</select></label><label class="film-grain-control" title="0 不额外添加，保留参考图已有颗粒；1–10 逐级增强不规则胶片颗粒"><span>胶片颗粒 <output data-film-grain-value>${node.storyboardGrain}</output></span><input type="range" min="0" max="10" step="1" value="${node.storyboardGrain}" data-film-field="storyboardGrain" aria-label="胶片颗粒"></label></div>`}
                ${node.runError ? `<div class="film-error">${esc(node.runError)}</div>` : ''}
            </div>
            <div class="film-node-actions">${isLineArt || (node.type==='film-storyboard' && node.storyboardMode==='batch') ? '' : `<button type="button" class="film-parse-button" data-film-action="parse"><i data-lucide="scan-eye"></i>${parseText}</button>`}<button type="button" class="film-run-button" data-film-action="run" title="${node.type === 'film-video' ? '生成前自动解析素材并适配所选模型；保留原始创意' : action}"><i data-lucide="${node.type === 'film-video' ? 'clapperboard' : 'wand-sparkles'}"></i>${node.running ? '生成中（可继续）' : action}</button></div>
        </div>`;
    }
    function notify(options,node,render=false){ options.onChange?.(node,{render}); }
    function insertAtCursor(input,text){
        const start=Number.isFinite(input.selectionStart)?input.selectionStart:input.value.length;
        const end=Number.isFinite(input.selectionEnd)?input.selectionEnd:start;
        input.value=input.value.slice(0,start)+text+input.value.slice(end);
        const cursor=start+text.length;
        input.setSelectionRange(cursor,cursor);
        input.dispatchEvent(new Event('input',{bubbles:true}));
    }
    function bindMentionMenu(root,input,node,options){
        let menu=root.querySelector('.film-mention-menu');
        let mentionStart=-1;
        let activeIndex=0;
        let currentRefs=[];
        if(!menu){ menu=document.createElement('div'); menu.className='film-mention-menu'; root.appendChild(menu); }
        const close=()=>{menu.classList.remove('open');menu.innerHTML='';mentionStart=-1;currentRefs=[];activeIndex=0;};
        const mentionState=()=>{
            const cursor=Number.isFinite(input.selectionStart) ? input.selectionStart : input.value.length;
            const before=input.value.slice(0,cursor);
            const match=before.match(/@([^\s@]*)$/);
            if(!match) return null;
            return {start:cursor-match[0].length,query:match[1] || ''};
        };
        const choose=index=>{
            const ref=currentRefs[index];
            if(!ref) return;
            const start=mentionStart >= 0 ? mentionStart : input.selectionStart;
            const end=Number.isFinite(input.selectionStart) ? input.selectionStart : input.value.length;
            input.setSelectionRange(start,end);
            const built=buildPrompt(node,options.assets?.(node)||[],options);
            const kind=String(ref.kind || 'image').toLowerCase();
            const kindRefs=built.refs.filter(item=>String(item.kind || 'image').toLowerCase()===kind);
            const refIndex=Math.max(1,kindRefs.findIndex(item=>item.url===ref.url)+1);
            const mention = kind === 'image'
                ? (built.map.rule.id === 'kling' ? `<<<image_${ref.assetIndex || (built.map.refs.indexOf(ref) + 1)}>>>` : built.map.rule.id === 'minimax' ? `<Picture ${ref.assetIndex || (built.map.refs.indexOf(ref) + 1)}>` : `图片${ref.assetIndex || (built.map.refs.indexOf(ref) + 1)}`)
                : built.map.rule.id === 'minimax'
                    ? `<${kind === 'video' ? 'Video' : 'Audio'} ${refIndex}>`
                    : built.map.rule.id === 'kling' && kind === 'video'
                        ? `<<<video_${refIndex}>>>`
                        : `${kind === 'video' ? '视频' : '音频'}${refIndex}`;
            insertAtCursor(input,mention);
            close();
        };
        const renderMenu=()=>{
            const built=buildPrompt(node,options.assets?.(node)||[],options);
            const state=mentionState();
            if(!state || !built.refs.length){ close(); return; }
            mentionStart=state.start;
            const query=state.query.toLocaleLowerCase();
            currentRefs=built.refs.filter(ref=>{
                const haystack=`${ref.roleLabel || ''} ${ref.name || ''}`.toLocaleLowerCase();
                return !query || haystack.includes(query);
            });
            if(!currentRefs.length){ close(); return; }
            activeIndex=Math.min(activeIndex,currentRefs.length-1);
            menu.innerHTML=currentRefs.map((ref,index)=>`<button type="button" class="${index===activeIndex?'is-active':''}" data-film-mention-index="${index}"><b>${esc(ref.roleLabel || '参考资产')}</b><span>${esc(ref.name || '已连接')}</span></button>`).join('');
            menu.classList.add('open');
            menu.querySelectorAll('[data-film-mention-index]').forEach(button=>button.addEventListener('mousedown',event=>{
                event.preventDefault(); event.stopPropagation();
                choose(Number(button.dataset.filmMentionIndex));
            }));
        };
        input.addEventListener('input',()=>{
            node.prompt=input.value; notify(options,node,false);
            if(mentionState()) renderMenu(); else close();
        });
        input.addEventListener('keydown',event=>{
            if(!menu.classList.contains('open')){ if(event.key==='Escape') close(); return; }
            if(event.key==='ArrowDown' || event.key==='ArrowUp'){
                event.preventDefault();
                activeIndex=(activeIndex + (event.key==='ArrowDown' ? 1 : currentRefs.length - 1)) % currentRefs.length;
                renderMenu();
            } else if(event.key==='Enter'){
                event.preventDefault(); choose(activeIndex);
            } else if(event.key==='Escape'){
                event.preventDefault(); close();
            }
        });
        root.addEventListener('mousedown',event=>{ if(!event.target.closest('.film-mention-menu') && event.target!==input) close(); });
    }
    function normalizeKlingPrompt(text, refs=[]){
        let output=String(text || '').trim();
        if(!output) return output;
        // 将旧版 @图N、图N/图片N 以及自然语言主体编号统一为 Kling
        // Prompt Syntax 2.0 的 Omni 标签。
        output=output
            .replace(/<<<\s*image_(\d+)\s*>>>/gi, '<<<image_$1>>>')
            .replace(/@图片(\d+)/g, '<<<image_$1>>>')
            .replace(/@图(\d+)/g, '<<<image_$1>>>')
            .replace(/(^|[^@\w])(?:图片|图)(\d+)/g, '$1<<<image_$2>>>')
            .replace(/<<<\s*element_(\d+)\s*>>>/gi, '<<<element_$1>>>')
            .replace(/(^|[^@\w])(?:主体|人物)(\d+)/g, '$1<<<element_$2>>>');
        const actors=refs.filter(ref=>/^actor-\d+$/.test(String(ref.inputRole || ''))).map(ref=>ref.roleLabel).filter(Boolean);
        if(actors.length){
            const generic=/一位年轻女性|年轻女性|一名女性|女性角色|女主角|女孩|女生|女子|一位年轻男性|年轻男性|一名男性|男性角色|男主角|男孩|男生|模特|人物/g;
            output=output.replace(generic, actors[0]);
            if(!output.includes(actors[0])) output=`${actors[0]}：${output}`;
        }
        return output;
    }
    async function parseScene(node, options={}, onPromptCleared=null){
        if(node.type === 'film-video'){
            const source=resetVideoPromptTask(node,node.prompt);
            const taskPrompt=effectivePrompt(node,options);
            node.prompt='';
            onPromptCleared?.();
            try {
                node.prompt=await autoParseVideoPrompt(node,options.assets?.(node) || [],options,null,taskPrompt);
                node.videoPromptTaskResult={source,result:node.prompt};
                rememberExternalPromptSnapshot(node, options);
            } catch(error){ node.prompt=source; throw error; }
            return node.prompt;
        }
        const assets=options.assets?.(node)||[];
        const map=mapping(node,assets,options);
        const mappedRefs=map.refs.filter(item=>item.url && (item.kind || 'image') === 'image').slice(0,20);
        const refs=mappedRefs.map(item=>item.url);
        if(!refs.length) throw new Error(node.type==='film-video'?'请先连接分镜图或演员参考图':'请先连接线稿分镜');
        const isKling=node.type==='film-video' && map.rule.id==='kling';
        // 只有锁定到“分镜图”输入端口的图片才是视频镜头参考。演员、服装、
        // 道具仍须传给模型以保持资产一致性，但它们的数量不能决定镜头数量。
        const storyboardRefs=mappedRefs.filter(item=>item.inputRole === 'storyboard');
        const shouldParseMultipleShots=node.type === 'film-video' && storyboardRefs.length > 1;
        const manifest=mappedRefs.map((item,index)=>`${isKling ? `<<<image_${index+1}>>>` : `图${index+1}`}=${item.roleLabel || '参考资产'}`).join('；');
        const promptText=effectivePrompt(node, options);
        const duration=Number(node.duration || 0) || 0;
        const videoModel=String(node.model || options.model || '').trim();
        const durationGuide=duration ? `目标视频总时长为 ${duration} 秒（视频模型：${videoModel || '当前节点模型'}），所有镜头时长、动作节奏和转场必须规划在这一总时长内，禁止超出总时长。` : '';
        const promptGuide=promptText ? `外部/手动提示词要求：${promptText}。请保留其核心意图并结合参考资产进行规划。` : '';
        const message=node.type==='film-video'
            ? (isKling
                ? `${durationGuide}${promptGuide}你将收到按真实影视制作输入端顺序排列的参考资产：${manifest}。${shouldParseMultipleShots ? '分镜图输入端已连接多张参考图，请仅按这些分镜图的端口内顺序解析多镜头，并按“镜头1、镜头2……”组织连续动作。' : '分镜图输入端未连接多张参考图，请只解析一个连续镜头；演员、服装和道具仅用于资产一致性绑定，不得因其数量拆分多镜头。'}请按可灵 VIDEO 3.0 Omni 最新官方提示词规范输出可直接生成的视频提示词：先交代场景与主体；${shouldParseMultipleShots ? '每个镜头' : '该镜头'}写明时长、景别/视角、主体动作与动作先后、身体朝向和视线、镜头运动及速度、光线/环境和必要声音。图片引用必须使用 <<<image_N>>>；画面中可复用的演员、服装、道具或产品主体按首次出现顺序使用 <<<element_N>>>，并说明其来自哪个 <<<image_N>>>。只输出提示词，不解释分析过程。`
                : `${durationGuide}${promptGuide}你将收到一组已按顺序编号的影视资产（${manifest}）。${shouldParseMultipleShots ? '请仅按分镜图输入端中多张参考图的顺序解析多镜头。' : '请仅解析一个连续镜头；演员、服装和道具仅用于资产一致性绑定，不得因其数量拆分多镜头。'}再结合演员、服装和道具参考，预测镜头运镜、人物动作先后、身体朝向、视线、节奏与互动关系。输出一段可直接用于视频生成的中文动作描述，明确镜头运动和关键动作触发时机；不要解释分析过程。`)
            : `你将收到一组已按顺序编号的影视资产（${manifest}），其中演员、场景和线稿分镜必须在同一次综合解析中互相校验。请输出一段可直接用于图像生成的中文画面描述：明确每张图对应的角色/场景/分镜关系、人物身份与动作、道具位置、构图角度、光线和环境，并要求画面构图严格参照线稿分镜图；不要解释分析过程。`;
        const provider=options.visionProvider?.(node) || node.visionProvider || '';
        const model=options.visionModel?.(node) || node.visionModel || '';
        const response=await fetch('/api/canvas-llm',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message,images:refs.slice(0,20),image_labels:mappedRefs.map((item,index)=>`${isKling ? `<<<image_${index+1}>>>` : `图${index+1}`}=${item.roleLabel || '参考资产'}`),videos:[],provider,model,video_provider:node.apiProvider || '',video_model:videoModel,duration:duration || null,aspect_ratio:node.aspectRatio || '',resolution:node.resolution || '',system_prompt:isKling ? `你是可灵 VIDEO 3.0 Omni 提示词导演。${durationGuide}${promptGuide}严格使用 <<<image_N>>> 引用图片，按首次出现顺序使用 <<<element_N>>> 绑定从画面解析出的稳定主体；每个主体必须说明来自哪个 <<<image_N>>>，不能把没有视觉证据的主体写入提示词。${shouldParseMultipleShots ? '只按分镜图输入端的多张参考图解析镜头编号、时长、景别、动作、运镜和声音。' : '只输出一个连续镜头；演员、服装和道具图片均为资产绑定，不得因其数量拆分多镜头。'}预测连续运动而不是静态画面。` : `你是影视分镜与动作分析助手。${durationGuide}${promptGuide}${shouldParseMultipleShots ? '只按分镜图输入端的多张参考图解析多镜头。' : '只输出一个连续镜头；演员、服装和道具图片均为资产绑定，不得因其数量拆分多镜头。'}输出简洁、准确、可执行的中文生成提示词。必须保留并正确使用图号与资产映射关系。`})});
        const data=await response.json().catch(()=>({}));
        if(!response.ok) throw new Error(data.detail || '视觉解析失败');
        node.prompt=isKling ? normalizeKlingPrompt(data.text,mappedRefs) : String(data.text || '').trim();
        rememberExternalPromptSnapshot(node, options);
        return node.prompt;
    }
    async function autoParseVideoPrompt(node, assets=[], options={}, onProgress=null, promptOverride=null){
        const refs = mapping(node, assets, options).refs.filter(item => item.url && (item.kind || 'image') === 'image').slice(0,20);
        const media=assetList(node,assets);
        const videoRefs=media.filter(item=>item.kind==='video');
        const audioRefs=media.filter(item=>item.kind==='audio');
        const videos=videoRefs.map(item=>item.url);
        const audios=audioRefs.map(item=>item.url);
        if(!refs.length && !videos.length && !audios.length) throw new Error('自动解析至少需要图片、视频或音频');
        const provider = options.visionProvider?.(node) || node.visionProvider || '';
        const model = options.visionModel?.(node) || node.visionModel || '';
        const data = await submitFilmPromptTask('/api/canvas-video-auto-parse-tasks', {
            provider, model, video_provider:node.apiProvider || '', video_model:node.model || '',
            prompt:promptOverride===null ? effectivePrompt(node, options) : promptOverride,
            videos, video_labels:videoRefs.map((item,index)=>`视频参考${index + 1}：${item.roleLabel || item.name || '动作与空间关系参考'}`),
            audios, audio_labels:audioRefs.map((item,index)=>`音频参考${index + 1}：${item.roleLabel || item.name || '声音与说话人参考'}`),
            images:refs.map(item=>item.url), image_labels:refs.map((item,index)=>`参考素材${index + 1}：${item.roleLabel || '参考资产'}`),
            web_search:node.promptWebSearch === true,
            duration:Number(node.duration || 0) || null, aspect_ratio:node.aspectRatio || '', resolution:node.resolution || ''
        }, '自动解析', onProgress);
        const text=String(data.text || '').trim();
        if(!text) throw new Error('自动解析未返回视频提示词');
        return text;
    }
    async function submitFilmPromptTask(endpoint,payload,label='提示词任务',onProgress=null){
        const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
        const created=await response.json().catch(()=>({}));
        if(!response.ok) throw new Error(created.detail || `${label}提交失败`);
        const taskId=String(created.task_id || '').trim();
        if(!taskId) throw new Error(`${label}未返回任务编号`);
        const deadline=Date.now()+30*60*1000;
        while(Date.now()<deadline){
            await new Promise(resolve=>setTimeout(resolve,1200));
            const statusResponse=await fetch(`/api/canvas-prompt-tasks/${encodeURIComponent(taskId)}`,{cache:'no-store'});
            const task=await statusResponse.json().catch(()=>({}));
            if(!statusResponse.ok) throw new Error(task.detail || `${label}状态查询失败`);
            onProgress?.(task);
            if(task.status==='succeeded') return task.result || {};
            if(task.status==='failed') throw new Error(task.error || `${label}失败`);
        }
        throw new Error(`${label}等待超时（超过 30 分钟）`);
    }
    function bind(root,node,options={}){
        if(node.type === 'film-character-sheet') return window.CanvasCharacterSheet.bind(root,node,{
            assets:options.assets,providerOptions:options.imageProviderOptions,modelOptions:options.imageModelOptions,
            defaultModel:options.defaultImageModel,upload:options.uploadReference,resolveUrl:options.resolveUrl,
            run:options.run,onChange:options.onChange,
        });
        if(node.apiProvider === 'linkfox') window.CanvasLinkfoxVideo.bindUnified(root,node,()=>notify(options,node,true));
        normalize(node);
        const sceneDetails=root.querySelector('.film-scene-matches');
        if(sceneDetails){
            ['pointerdown','mousedown','click'].forEach(type=>sceneDetails.addEventListener(type,event=>event.stopPropagation()));
            sceneDetails.addEventListener('toggle',()=>{ node.storyboardSceneMatchesOpen=sceneDetails.open; notify(options,node); });
        }
        root.querySelectorAll('[data-film-mode]').forEach(button=>{
            button.addEventListener('pointerdown',event=>event.stopPropagation());
            button.addEventListener('click',event=>{
                event.stopPropagation();
                node.storyboardMode=button.dataset.filmMode;
                notify(options,node,true);
            });
        });
        const searchToggle = root.querySelector('[data-video-prompt-search]');
        if(searchToggle){
            searchToggle.addEventListener('mousedown', event => event.stopPropagation());
            searchToggle.addEventListener('change', () => { node.promptWebSearch = searchToggle.checked; notify(options,node); });
        }
        const prompt=root.querySelector('[data-film-field="prompt"]');
        if(prompt){
            bindMentionMenu(root,prompt,node,options);
            window.CanvasPromptReferences?.mount(prompt,node,{video:node.type==='film-video',refs:()=>assetList(node,options.assets?.(node)||[]),save:()=>notify(options,node,false)});
            // 影视提示词编辑区必须截断滚轮事件，避免触发无限画布缩放。
            if(typeof options.bindScrollableText === 'function') options.bindScrollableText(prompt);
            else prompt.addEventListener('wheel', event => event.stopPropagation(), {passive:true});
            // 视频模型面板高度差异很大，提示词只在自身编辑器内滚动，不能再把
            // 节点写成固定高度，否则切换到较短模型时会保留上一面板的空白。
            const fitPrompt = () => node.type === 'film-video' ? false : options.fitPrompt?.(prompt,node,root);
            prompt.addEventListener('input', fitPrompt);
            requestAnimationFrame(fitPrompt);
            prompt.addEventListener('keydown', event => {
                if((event.ctrlKey || event.metaKey) && event.key === 'Enter'){
                    event.preventDefault();
                    event.stopPropagation();
                    options.run?.(node);
                }
            });
        }
        const polishButton=root.querySelector('[data-film-action="polish"]');
        if(polishButton && prompt && options.polishPrompt){
            const syncAction=()=>{
                const refs=(options.assets?.(node)||[]).filter(item=>(item?.ref||item)?.url);
                const kinds=refs.map(item=>String((item?.ref||item)?.kind||'image').toLowerCase());
                const hasPrompt=Boolean(effectivePrompt(node, options) || options.promptConnected?.(node));
                const autoParse=!hasPrompt && kinds.some(kind=>['image','video','audio'].includes(kind)) && kinds.every(kind=>['image','video','audio'].includes(kind));
                polishButton.dataset.filmPromptMode=autoParse?'auto-parse':'polish';
                polishButton.classList.toggle('auto-parse',autoParse);
                polishButton.title=autoParse?'按图片顺序分析画面并生成视频提示词':'按当前视频模型规范润色提示词';
                const label=polishButton.querySelector('span'); if(label && !polishButton.disabled) label.textContent=autoParse?'自动解析':'润色';
                const icon=polishButton.querySelector('[data-lucide]'); if(icon) icon.setAttribute('data-lucide',autoParse?'scan-eye':'wand-sparkles');
            };
            prompt.addEventListener('input',syncAction);
            syncAction();
            polishButton.addEventListener('mousedown',event=>event.stopPropagation());
            polishButton.addEventListener('click',async event=>{
                event.preventDefault(); event.stopPropagation();
                if(polishButton.disabled) return;
                polishButton.disabled=true; polishButton.classList.add('is-loading');
                const source=resetVideoPromptTask(node,prompt.value);
                // 连接关系和输入框可能在重绘间隙尚未反映到按钮 data 属性；
                // 点击时再次判断，避免空提示词误走润色接口。
                const currentPrompt=[String(source || '').trim(), externalPromptText(node, options)].filter(Boolean).join('\n\n');
                const taskPrompt=[String(source || '').trim(), submissionExternalPromptText(node, options)].filter(Boolean).join('\n\n');
                const currentAssets=options.assets?.(node)||[];
                const currentRefs=currentAssets
                    .map(item=>item?.ref||item)
                    .filter(item=>item?.url);
                const autoParseNow=!currentPrompt && currentRefs.length>0
                    && currentRefs.every(item=>['image','video','audio'].includes(String(item?.kind || 'image').toLowerCase()));
                const mode=autoParseNow ? 'auto-parse' : 'polish';
                const label=polishButton.querySelector('span'); if(label) label.textContent=mode === 'auto-parse' ? '解析中…' : '润色中…';
                prompt.value='';
                node.prompt='';
                prompt.dispatchEvent(new Event('input',{bubbles:true}));
                try {
                    const showProgress=task=>{
                        const draft=String(task?.progress_text || '');
                        const status=String(task?.progress_status || '').trim();
                        const next=draft || status;
                        if(next && prompt.value!==next){ prompt.value=next; prompt.dispatchEvent(new Event('input',{bubbles:true})); }
                    };
                    prompt.value=mode === 'auto-parse'
                        ? await (options.autoParsePrompt ? options.autoParsePrompt(node,options.assets?.(node)||[],showProgress,currentPrompt) : autoParseVideoPrompt(node,options.assets?.(node)||[],options,showProgress,currentPrompt))
                        : await options.polishPrompt(node,taskPrompt,options.assets?.(node)||[],showProgress);
                    node.videoPromptTaskResult={source,result:prompt.value};
                    rememberExternalPromptSnapshot(node, options);
                    prompt.dispatchEvent(new Event('input',{bubbles:true}));
                } catch(error){ prompt.value=source; prompt.dispatchEvent(new Event('input',{bubbles:true})); options.toast?.(error.message || (mode === 'auto-parse' ? '自动解析失败' : '提示词润色失败')); }
                finally { polishButton.disabled=false; polishButton.classList.remove('is-loading'); syncAction(); }
            });
        }
        root.querySelectorAll('[data-film-field]').forEach(control=>{
            if(control===prompt) return;
            const eventName=control.matches('input')?'input':'change';
            control.addEventListener(eventName,event=>{
                const key=control.dataset.filmField;
                const previousRule = modelRule(node.apiProvider, node.model);
                node[key]=key==='duration'
                    ? clamp(control.value,isYouyunH3(node) ? 4 : 1,isYouyunH3(node) ? 30 : modelRule(node.apiProvider,node.model).id === 'minimax' ? 15 : 60)
                    : key==='steps' && previousRule.id === 'minimax' ? (Number.isFinite(Number(control.value)) ? Number(control.value) : 12)
                    : key==='steps' ? clamp(control.value,4,30)
                    : key==='storyboardGrain' ? Math.round(Math.max(0,Math.min(10,Number(control.value)||0)))
                    : key==='count' ? clamp(control.value,1,4) : control.value;
                if(key==='storyboardGrain'){
                    control.value=node.storyboardGrain;
                    const output=root.querySelector('[data-film-grain-value]');
                    if(output) output.textContent=String(node.storyboardGrain);
                }
                if(key==='apiProvider'){
                    const getDefault=['film-storyboard',LINE_ART_TYPE].includes(node.type) ? options.defaultImageModel : options.defaultModel;
                    node.model=getDefault?.(control.value,node) || '';
                    if(node.type==='film-video' && node.apiProvider==='linkfox') void window.CanvasLinkfoxVideo?.ensureKeySetup?.();
                }
                const nextRule = modelRule(node.apiProvider, node.model);
                if(node.type === 'film-video' && nextRule.id === 'minimax'){
                    node.duration=clamp(node.duration,isYouyunH3(node) ? 4 : 1,isYouyunH3(node) ? 30 : 15);
                    const h3Steps = Number(node.steps);
                    node.steps=Number.isFinite(h3Steps) ? h3Steps : 12;
                    if(!(isYouyunH3(node) ? YOUYUN_H3_RESOLUTIONS : H3_RESOLUTION_PRESETS).includes(node.resolution)) node.resolution=isYouyunH3(node) ? '768P' : H3_DEFAULT_RESOLUTION;
                    if(key==='resolution') syncH3Dimensions(node,'resolution');
                    else syncH3Dimensions(node,'aspectRatio');
                    if(previousRule.id !== 'minimax'){
                        node.multimodal=true;
                        node.useFrameRoles=false;
                    }
                } else if(node.type === 'film-video' && previousRule.id === 'minimax'){
                    node.duration=clamp(node.duration,1,60);
                    node.resolution='1080p';
                    node.multimodal=false;
                    node.useFrameRoles=false;
                }
                notify(options,node,key==='apiProvider' || key==='model' || (nextRule.id === 'minimax' && ['aspectRatio','resolution'].includes(key)));
                event.stopPropagation();
            });
        });
        root.querySelectorAll('[data-film-toggle]').forEach(button=>{
            button.addEventListener('mousedown',event=>event.stopPropagation());
            button.addEventListener('click',event=>{
                event.preventDefault(); event.stopPropagation();
                const field=button.dataset.filmToggle;
                node[field]=!node[field];
                if(field==='multimodal' && node.multimodal) node.useFrameRoles=false;
                if(field==='useFrameRoles' && node.useFrameRoles) node.multimodal=false;
                notify(options,node,true);
            });
        });
        root.querySelector('[data-film-action="add-actor"]')?.addEventListener('click',event=>{
            event.preventDefault(); event.stopPropagation();
            node.actorCount=clamp((node.actorCount||1)+1,1,8); notify(options,node,true);
        });
        root.querySelector('[data-film-action="parse"]')?.addEventListener('click',async event=>{
            event.preventDefault(); event.stopPropagation();
            const button=event.currentTarget; button.disabled=true;
            try { await parseScene(node,options,()=>{
                if(prompt){ prompt.value=''; prompt.dispatchEvent(new Event('input',{bubbles:true})); }
            }); notify(options,node,true); }
            catch(error){ node.runError=error.message || '视觉解析失败'; options.toast?.(node.runError); notify(options,node,true); }
            finally { button.disabled=false; }
        });
        root.querySelector('[data-film-action="run"]')?.addEventListener('click',event=>{
            event.preventDefault(); event.stopPropagation(); options.run?.(node);
        });
        const rule=modelRule(node.apiProvider || options.provider,node.model || options.model);
        const ruleEl=root.querySelector('[data-film-model-rule]'); if(ruleEl) ruleEl.textContent=`当前规则：${rule.name}`;
    }

    window.CanvasFilmNodes={TYPES,LINE_ART_TYPE,LINE_ART_PROMPT,MODEL_RULES,H3_RESOLUTION_PRESETS,h3AspectForResolution,h3ResolutionForAspect,syncH3Dimensions,isType,isGenerator,canOutput,title,size,normalize,createNode,effectiveActorCount,inputPorts,roleLabel,modelRule,assetList,mapping,buildPrompt,videoPromptSubmission,rememberVideoPromptResult,videoGenerationOutputs,lineArtPrompt,h3VideoSettingsHtml,bodyHtml,bind,parseScene,autoParseVideoPrompt};
})();
