(function(){
    'use strict';
    const TYPE = 'lookbook';
    const composingNodes = new WeakSet();
    const DEFAULT_STYLE_ID = 'fashion-advertising';
    const WORKFLOW_VERSION = 'editorial-default-v1';
    const DEFAULT_GRAIN_STRENGTH = 0.095;
    const LAYOUT_PRESETS = [
        {id:'auto',name:'自动识别',rows:1,columns:1},
        {id:'single-frame',name:'独立成片',rows:1,columns:1},
        {id:'row-3',name:'单排三张',rows:1,columns:3},
        {id:'column-3',name:'单列三张',rows:3,columns:1},
        {id:'grid-2x2',name:'四宫格',rows:2,columns:2},
        {id:'grid-3x3',name:'九宫格',rows:3,columns:3},
    ];
    const LAYOUT_GAP_LABELS = ['无间距','窄间距','标准间距','宽间距'];
    const LAYOUT_OUTPUT_RATIOS = ['9:16','2:3','3:4','1:1','4:5','5:4','4:3','3:2','16:9','21:9'];
    const normalizeGrainStrength = value => {
        const numeric = Number(value);
        return Number.isFinite(numeric) ? Math.max(0, Math.min(0.2, numeric)) : DEFAULT_GRAIN_STRENGTH;
    };
    const ratioValue = value => { const match=String(value||'').match(/^(\d+)\s*:\s*(\d+)$/); return match&&Number(match[2])>0?Number(match[1])/Number(match[2]):1; };
    function normalizeLayoutSelection(value){
        const raw=value&&typeof value==='object'?value:{};
        let presetId=String(raw.preset_id||raw.presetId||'auto').trim().toLowerCase();
        const preset=LAYOUT_PRESETS.find(item=>item.id===presetId);
        if(!preset&&presetId!=='custom')presetId='custom';
        let rows=preset?preset.rows:clamp(raw.rows||1,1,5);
        let columns=preset?preset.columns:clamp(raw.columns||raw.cols||1,1,5);
        if(rows*columns>20)columns=Math.max(1,Math.floor(20/rows));
        const gap=clamp(Number(raw.gap??1),0,3);
        return {preset_id:presetId,rows,columns,panel_count:rows*columns,gap};
    }
    function layoutOutputAspectRatio(node){
        const selection=normalizeLayoutSelection(node?.lookbookLayoutSelection);
        if(['auto','single-frame'].includes(selection.preset_id))return String(node?.aspectRatio||'16:9');
        const target=ratioValue(node?.aspectRatio||'16:9')*selection.columns/selection.rows;
        return LAYOUT_OUTPUT_RATIOS.reduce((best,ratio)=>Math.abs(Math.log(target/ratioValue(ratio)))<Math.abs(Math.log(target/ratioValue(best)))?ratio:best,LAYOUT_OUTPUT_RATIOS[0]);
    }
    function layoutSummary(node){
        const selection=normalizeLayoutSelection(node?.lookbookLayoutSelection);
        if(selection.preset_id==='auto')return '按需求自动';
        if(selection.preset_id==='single-frame')return '独立成片';
        return `${selection.rows}×${selection.columns} · ${LAYOUT_GAP_LABELS[selection.gap]}`;
    }
    const LEVIS_ADAPTIVE_PROMPT = 'Heritage denim adaptive fashion campaign visual system, translated into an original editorial treatment for the supplied person, garment, product and location: documentary fashion photography with lived-in human presence, tactile denim construction, honest skin and imperfect real-world detail. Read the supplied scene first and preserve its geometry, materials, signs and recognizable colors. Classify the visible environment as interior or exterior, then infer the actual weather and time from the scene; select one motivated light branch and keep its direction consistent: clear sun uses directional hard-edged light with controlled shadow lift and warm highlights, overcast uses broad cool skylight with soft contrast, rain or wet ground uses gray ambient light plus restrained specular reflections and damp fabric response, blue hour uses cool ambient exposure with practical lights warming the face, night uses motivated street, window or room practicals with readable shadow detail, and interior window light combines daylight direction with the existing fixtures instead of a generic studio wash. Grade each scene from its own colors using 60% environment and denim midtones, 25% skin and neutral clothing, and 15% controlled accent sampled from the supplied image; keep indigo, washed blue, charcoal, off-white and muted earth colors natural, with red or saturated color only when visible or explicitly requested. Preserve the supplied person identity, face shape, skin tone, pores, hairline, hair texture, body proportions, visible makeup and wardrobe exactly; styling may adapt only when explicitly requested. Use believable editorial grooming: tactile hair strands, clean but human skin, minimal corrective makeup, weather-appropriate hair movement and makeup behavior, never a new face or beauty filter. Photograph an observed moment with an eye-level or waist-level handheld camera, moving between a wide environmental view, a human-distance action view and an intimate emotion or material detail; vary horizon, distance, crop and foreground occlusion with purpose. Give every frame one external objective belonging to the scene—arriving, selecting or paying for a paper item, reacting to an off-frame person or sound, leaving or sheltering from weather. Eyes follow that objective, fingers form a functional grip, shoulders and hips counterbalance, weight transfers between feet and clothing responds to momentum. Emotion is an involuntary reaction inside the task; hands stay occupied by the object, bag or environment rather than touching hair, chest or face. Keep the set lived-in with only scene-owned furniture, street furniture, tools, plants, vehicles or practical lights; do not invent a showroom. Preserve denim weave, seam, stitch, rivet, abrasion, fold, drape, skin pores, flyaway hair, dust, rain beads and contact shadows. Finish with restrained organic film texture, natural motion softness, gentle highlight roll-off and subtle halation only on bright edges. One full-bleed photograph per output, never a grid or collage; across four separate outputs use environmental establish, observed action, emotional close view and tactile garment/product proof. Extract methods only: do not copy any source person, slogan, logo, exact location or distinctive composition.';
    const STANDARD_AD_PROMPT = 'Standard advertising visual system: translate the supplied person, garment, product and scene into a polished but believable premium advertisement. Preserve identity, wardrobe, product geometry and scene architecture exactly. Use neutral cinematic contrast with balanced highlights and shadows, open midtones, a protected true black point, creamy highlight roll-off and pleasing warm-neutral skin; no crushed blacks, clipped whites, teal-orange cast or muddy gray wash. Light from the actual scene with one coherent key direction and restrained bounce, keeping faces, denim and background readable. Photograph a confident, relaxed person in a useful moment—walking with purpose, leaning into the environment, exchanging an object or reacting to someone nearby—not a stiff catalog pose. Keep hands, gaze, weight shift and clothing movement physically motivated. Use clean editorial composition, subtle depth and restrained organic grain. Four separate outputs form an advertising sequence: establish the place, catch an action, hold a confident human beat, then prove material/contact. One full-bleed photograph per output, never a grid, collage or storyboard.';
    const LEVIS_HIGH_KEY_PROMPT = 'High-key bright-color denim advertising visual system: create a luminous, optimistic campaign from the supplied person, garment, product and scene. Preserve scene geometry and identity, then expose for open whites, bright skin and readable denim with broad daylight or the scene\'s motivated soft key; keep a small structured black point and gentle creamy highlight shoulder. Build a clear color script from the actual scene: one bright dominant field (ivory, sunlit blue, pale green, warm yellow or another visible hue), one supporting color and one restrained accent; colors are saturated and clean but never candy-like or neon. Use airy atmosphere, crisp but natural fabric detail, soft contact shadows and subtle organic grain. Direct confident, free, effortless movement—long stride, shoulders open, jacket or shirt catching wind, turning toward a friend, stepping over a threshold, reaching for a real object—so the actor feels self-possessed and unforced. Avoid hands-on-hips, mannequin stance, beauty gestures and sterile studio backgrounds. Four independent full-bleed images share one small scene story and the same high-key color/light script: environmental arrival, moving interaction, confident close beat, tactile denim detail; never a grid or collage.';
    const LEVIS_BLACK_WHITE_PROMPT = 'Black-and-white documentary denim advertising visual system: convert the supplied person, garment, product and scene into an original monochrome campaign while preserving identity, wardrobe, geometry and material facts. Remove hue, not texture: use a rich neutral grayscale with luminous whites, deliberate midtone separation and deep but readable blacks; keep skin, denim weave, seams, hair and background structure visible. Shape contrast from the real light direction—hard side light for graphic moments or broad window light for intimate moments—with restrained fill and a soft highlight roll-off. Direct the actor with confident, easy freedom inside a real task: walking, opening a door, exchanging an object, leaning into wind, listening, laughing mid-action or turning away with purpose. Hands and gaze must follow the objective; no frozen fashion pose, no fake film scratches, no text cards and no colored accents. Keep one coherent scene story and camera grammar across four separate full-bleed outputs: establish, action, human pause, tactile contact. Never render a grid, split screen or collage.';
    const LEVIS_HUMAN_PERFORMANCE_PROMPT = 'Levi’s brand personality and human performance lock: treat the brand as an unofficial uniform of progress—rugged individuality, authentic self-expression, optimism, inclusion, utility and a restless pioneering spirit—not as a static denim catalog. Every frame shows a person living in the clothes while pursuing one concrete objective in the supplied world: moving toward something, making a choice, handling an object, meeting or responding to someone, taking a risk, recovering from a surprise, or claiming space with purpose. Build a visible performance chain in each still: attention leads the body (eyes and head orient first), preparation changes breath and weight, one decisive action changes the spatial relationship, then a half-beat reaction leaves an emotional after-image. Choose an emotion that belongs to the story rather than default happiness—curiosity/anticipation, playful ease, connection, defiant focus, surprise, relief, joy, quiet pride, tenderness or reflective calm—and show it through eyelids, gaze direction, mouth asymmetry, jaw release, breath, shoulder tone, hand tension and posture, never through a pasted smile. Use asymmetrical, anatomically grounded body language: one leg bears weight while the other prepares or recovers, pelvis and shoulders counter-rotate, hands have a task or believable relaxed consequence, fabric and hair follow inertia, and feet make contact with the ground. Vary movement across the series (stride, turn, reach, sit-to-rise, lean, dance-like release, exchange, pause after effort) while keeping one recognizable person and emotional progression. Puppet-posing hard ban: never use a mannequin stance, locked knees, squared shoulders, mirrored arms, frozen hands, dead forward stare, generic closed-mouth smile, hands-on-hips, hand-to-face beauty gesture, idle hair touch, or a character who appears to wait for the camera. If a still moment is necessary, capture the instant before or after an action with residual momentum and a specific off-frame cause.';
    const STYLES = [
        {id:'fw-cream-cyan-film',name:'2026 FW 奶油青蓝胶片抓拍',description:'自然直射阳光、空气透亮、奶油黄与青蓝互补色、不规则粗颗粒和真实人物微动作',prompt:'2026 FW fashion-film visual system derived from the supplied reference images: real unfiltered afternoon sunlight with clear airy transparency, warm directional highlights, translucent hair and fabric, natural specular glints and soft-edged cast shadows opened by cool sky bounce. Expose as a luminous high-key daylight photograph: keep faces, white garments and sunlit pavement open and readable, lift dark green interiors enough to retain texture while preserving a small true black point, and never underexpose the whole frame. Use warm ivory, cream and pale lemon-yellow as the dominant palette, turquoise and faded cyan architectural accents as the controlled complement, warm-neutral truthful skin, lifted but structured blacks, open midtones and creamy highlight roll-off. Use the supplied scene as the exact set—preserve its recognizable geometry, dominant paint colors, storefront or kiosk details and printed graphics; change only camera position, crop and natural exposure, never relocate to a beach, cafe, generic street or studio. Use the USER-SUPPLIED MODEL as the sole identity source and preserve the supplied face, skin tone, visible pores, marks, hairline and natural asymmetries exactly; do not add freckles, moles, scars, wrinkles, makeup or other facial traits that are not visible in the user image. Photograph the supplied person, product and scene as one lived-in world with tilted or rotated off-axis framing, non-centered composition, human eye or waist-height handheld viewpoint, foreground rails/doorframes/fabric occlusion, occasional environmental wide shot alternating with intimate medium and tactile detail. Direct relaxed micro-actions—reclining, leaning, turning, looking down, eyes briefly closed, soft smile, resting a hand, adjusting knit or touching the environment—so emotion reads through breath, gaze, fingers and weight shift instead of a catalog pose. Finish with a fine-to-medium, point-like and emulsional 16mm/35mm film grain: irregular individual grains with random spacing, tiny density variation and subtle non-uniform RGB response, stronger in midtones/shadows and gentler in highlights. Keep the grains separate and organic; never create large connected blotches, cloudy patches, dirty stains, mottled islands, regular grid, checkerboard, repeating dots or uniform digital noise. Add restrained print-scan texture and barely perceptible warm halation only on bright edges. Keep sharpening low and motion softness natural. Each generated output is one full-bleed photograph only; never a contact sheet, grid, split screen, storyboard or collage. Keep a four-image arc across separate outputs: sunlit establishing place, observed gesture, private pause, tactile fabric/product proof; change distance and decisive moment while maintaining the same light and color script.'},
        {id:'levis-adaptive-campaign',name:'李维斯广告·环境自适应纪实',description:'室内外、晴雨昼夜自动适配；丹宁材质、人物情绪和真实动作优先的广告影像',prompt:LEVIS_ADAPTIVE_PROMPT + LEVIS_HUMAN_PERFORMANCE_PROMPT},
        {id:'standard-advertising',name:'标准广告·均衡电影质感',description:'已验证的中性电影对比、讨喜色调与均衡高光暗部，适合通用广告组图',prompt:STANDARD_AD_PROMPT},
        {id:'levis-high-key-color',name:'李维斯广告·高调亮色主题',description:'明亮开放的高调曝光、干净饱和色彩与自信洒脱的场景化动作',prompt:LEVIS_HIGH_KEY_PROMPT + LEVIS_HUMAN_PERFORMANCE_PROMPT},
        {id:'levis-black-white',name:'李维斯广告·黑白纪实',description:'去色但保留织物与皮肤纹理，深黑可读、白位有层次的黑白广告影像',prompt:LEVIS_BLACK_WHITE_PROMPT + LEVIS_HUMAN_PERFORMANCE_PROMPT},
        {id:'fashion-advertising',name:'时尚广告',description:'真实肤质与环境光、鲜明镜头观点、事件驱动的连续时尚大片',prompt:'Fashion Editorial Sequence Director v1.2 / EDITORIAL_B: route references by role; separate identity from source exposure and retouching; derive physical light and skin response from the environment; choose intentional varied lenses, perspective and composition; track wardrobe, props, event progression and screen axis; include campaign hero frames. User brief, count, aspect ratio and layout take priority. Plan the series jointly; render a contact sheet only when requested. Avoid catalog posing, CG skin, forced sunny filters and repeated camera positions.'},
    ];
    const esc = value => String(value == null ? '' : value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
    const clamp = (value,min,max) => Math.max(min,Math.min(max,Number(value)||min));
    const outputUrl = item => typeof item === 'string' ? item : String(item?.url || item?.path || item?.src || '');
    let serverStyles = null, builtinMetadata = [], stylesLoading = null, coverSaving = false;
    const legacyStyles = () => { try { const value = JSON.parse(localStorage.getItem('lookbook_styles') || '[]'); return Array.isArray(value) ? value.filter(item=>item?.id) : []; } catch(_) { return []; } };
    const stored = () => serverStyles === null ? legacyStyles() : serverStyles;
    const defaultCover = id => `/static/img/lookbook-covers/${id}.webp`;
    const styles = () => {
        const saved = stored();
        return [...STYLES.map(base=>{
            const metadata=builtinMetadata.find(item=>item.id===base.id)||{};
            const override=saved.find(item=>item.id===base.id);
            // 内置提示词随版本更新，用户封面始终优先。
            return {...base,...metadata,source:'builtin',cover:override?.cover||defaultCover(base.id)};
        }),...saved.filter(item=>!STYLES.some(base=>base.id===item.id))];
    };
    async function saveStored(value,onlyMissing=false){
        const response=await fetch('/api/lookbook/styles',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({styles:value,only_missing:onlyMissing})});
        const data=await response.json().catch(()=>({}));
        if(!response.ok)throw new Error(data.detail||'风格保存失败，请重试');
        serverStyles=data.styles||[];
    }
    async function loadStyles(refresh=false){
        if(stylesLoading)return stylesLoading;
        if(serverStyles!==null&&!refresh)return;
        stylesLoading=(async()=>{
            const response=await fetch('/api/lookbook/styles');
            const data=await response.json().catch(()=>({}));
            if(!response.ok)throw new Error(data.detail||'风格读取失败，请重试');
            builtinMetadata=data.builtin_styles||[];
            const legacy=legacyStyles();
            // 使用服务端的 only_missing 合并，旧浏览器缓存不能覆盖新封面。
            if(legacy.length)await saveStored(legacy,true);
            else serverStyles=data.styles||[];
            try{localStorage.removeItem('lookbook_styles');}catch(_){}
        })();
        try{await stylesLoading;}finally{stylesLoading=null;}
    }
    function syncPickerCover(style){
        if(pickerNode?.lookbookStyleId===style.id){
            pickerNode.lookbookStyleCover=style.cover;
            pickerOptions?.onChange?.(pickerNode,{render:true});
        }
    }
    function imageProviders(){ return typeof window.imageApiProviders === 'function' ? window.imageApiProviders() : []; }
    function imageModels(providerId){ return typeof window.allImageModels === 'function' ? window.allImageModels(providerId) : []; }
    function syncGenerationSelection(node){
        const defaults = typeof window.defaultImageGenerationSelection === 'function' ? window.defaultImageGenerationSelection() : {};
        const resolveProvider = typeof window.resolveImageProviderId === 'function' ? window.resolveImageProviderId : value => String(value || '');
        const providers = imageProviders();
        const requestedProvider = String(node.apiProvider || defaults.providerId || providers[0]?.id || '').trim();
        node.apiProvider = resolveProvider(requestedProvider);
        const models = imageModels(node.apiProvider);
        if(!node.model || (models.length && !models.includes(node.model))) node.model = models[0] || String(node.model || '');
        return {providerId:node.apiProvider,model:node.model,providers,models};
    }
    function choiceProviderLabel(providerId,providers){ const provider=(providers||[]).find(item=>item.id===providerId); return provider?.name || provider?.id || providerId || '暂无平台'; }
    function choiceModelLabel(model){ return model || '暂无模型'; }
    function generationChoicesHtml(node){
        const selected = syncGenerationSelection(node);
        const providerItems = selected.providers.length ? selected.providers.map(provider => `<button type="button" class="image-quick-choice-item ${provider.id===selected.providerId?'active':''}" role="menuitem" data-lookbook-provider-value="${esc(provider.id)}"><span>${esc(provider.name||provider.id)}</span>${provider.id===selected.providerId?'<i data-lucide="check"></i>':''}</button>`).join('') : '<button type="button" class="image-quick-choice-item empty" disabled>暂无图片平台</button>';
        const modelItems = selected.models.length ? selected.models.map(model => `<button type="button" class="image-quick-choice-item ${model===selected.model?'active':''}" role="menuitem" data-lookbook-model-value="${esc(model)}"><span>${esc(model)}</span>${model===selected.model?'<i data-lucide="check"></i>':''}</button>`).join('') : '<button type="button" class="image-quick-choice-item empty" disabled>暂无图片模型</button>';
        return `<div class="lookbook-generation-settings" data-lookbook-generation-settings><div class="image-quick-choice image-quick-choice-provider" data-lookbook-choice="provider"><input type="hidden" data-lookbook-provider value="${esc(selected.providerId)}"><button type="button" class="image-quick-select image-quick-choice-trigger" data-lookbook-choice-trigger="provider" aria-haspopup="menu" aria-expanded="false" title="图片生成平台"><span>${esc(choiceProviderLabel(selected.providerId,selected.providers))}</span><i data-lucide="chevron-down"></i></button><div class="image-quick-choice-panel" data-lookbook-choice-panel="provider" role="menu">${providerItems}</div></div><div class="image-quick-choice image-quick-choice-model image-quick-model" data-lookbook-choice="model"><input type="hidden" data-lookbook-model value="${esc(selected.model)}"><button type="button" class="image-quick-select image-quick-choice-trigger" data-lookbook-choice-trigger="model" aria-haspopup="menu" aria-expanded="false" title="图片生成模型"><span>${esc(choiceModelLabel(selected.model))}</span><i data-lucide="chevron-down"></i></button><div class="image-quick-choice-panel" data-lookbook-choice-panel="model" role="menu">${modelItems}</div></div></div>`;
    }
    function generationSummary(node){ const selected=syncGenerationSelection(node); return `${choiceProviderLabel(selected.providerId,selected.providers)} · ${choiceModelLabel(selected.model)} · ${node.aspectRatio} · ${String(node.resolution).toUpperCase()} · ${String(node.quality).toUpperCase()} · ${node.count}张`; }
    let pickerNode = null, pickerOptions = null;
    let layoutPickerNode = null, layoutPickerOptions = null, layoutDraft = null;
    const actionBindings = new WeakMap();
    let actionDelegationInstalled = false;
    function activateAction(event){
        // 生成动作只接受 click。pointerdown/mousedown/pointerup 同时绑定会在
        // 节点重绘或长按时重复提交同一个 Lookbook 任务。
        if(event.type !== 'click') return;
        const button = event.target?.closest?.('[data-lookbook-choose],[data-lookbook-layout],[data-lookbook-reimagine],[data-lookbook-run]');
        const binding = button ? actionBindings.get(button) : null;
        if(!button || !binding) return;
        const now = Date.now();
        if(now - Number(button.dataset.lookbookLastActionAt || 0) < 250) return;
        button.dataset.lookbookLastActionAt = String(now);
        event.preventDefault();
        event.stopPropagation();
        if(button.hasAttribute('data-lookbook-choose')) openPicker(binding.node,{onChange:binding.options.onChange});
        else if(button.hasAttribute('data-lookbook-layout')) openLayoutPicker(binding.node,{onChange:binding.options.onChange});
        else if(button.hasAttribute('data-lookbook-reimagine')) { reimagine(binding.node); binding.options.onChange?.(binding.node,{render:true}); }
        else binding.options.run?.(binding.node);
    }
    function installActionDelegation(){
        if(actionDelegationInstalled || !document?.addEventListener) return;
        actionDelegationInstalled = true;
        document.addEventListener('click', activateAction, true);
    }
    async function uploadCover(file){ const form = new FormData(); form.append('files',file); const response = await fetch('/api/ai/upload',{method:'POST',body:form}); const data = await response.json().catch(()=>({})); if(!response.ok) throw new Error(data.detail || '封面上传失败'); const url=data.files?.[0]?.url;if(!url)throw new Error('上传未返回有效封面地址');return url; }
    function ensureModal(){
        let modal = document.getElementById('lookbookStyleModal'); if(modal) return modal;
        modal = document.createElement('dialog'); modal.id='lookbookStyleModal'; modal.className='lookbook-style-modal'; modal.setAttribute('aria-hidden','true');
        modal.innerHTML='<div class="lookbook-style-dialog" role="dialog" aria-modal="true"><header><div><small>LOOKBOOK SKILLS</small><h2>选择创作类型预设</h2><p class="lookbook-style-attribution">本地视觉预设：参考图优先 · 动作/情绪先行 · 真实环境融合 · 系列化输出</p></div><button type="button" class="lookbook-modal-close" data-lookbook-close>×</button></header><div class="lookbook-github-install"><input type="url" data-lookbook-github-url placeholder="粘贴 GitHub Skill 地址"><button type="button" data-lookbook-install>安装 Skill</button><span data-lookbook-status></span></div><div class="lookbook-style-grid" data-lookbook-grid></div></div>';
        document.body.appendChild(modal);
        modal.addEventListener('click',event => { if(event.target===modal || event.target.closest('[data-lookbook-close]')) closePicker(); });
        modal.addEventListener('cancel',event => { event.preventDefault(); closePicker(); });
        modal.querySelector('[data-lookbook-install]').addEventListener('click',async()=>{ const input=modal.querySelector('[data-lookbook-github-url]'),status=modal.querySelector('[data-lookbook-status]'); const url=String(input.value||'').trim(); if(!url){status.textContent='请先输入 GitHub 地址';return;} status.textContent='正在解析 Skill…'; try{const response=await fetch('/api/lookbook/skills/install',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url})}); const data=await response.json().catch(()=>({})); if(!response.ok) throw new Error(data.detail||'Skill 安装失败'); await loadStyles(); await saveStored(data.skills||[],true); status.textContent=(data.skills||[]).length>1?'已发现多个 Skill，请勾选所需风格':'Skill 已安装'; renderModal();}catch(error){status.textContent=error.message||'Skill 安装失败';} });
        return modal;
    }
    function closePicker(){ const modal=document.getElementById('lookbookStyleModal'); if(modal?.open && typeof modal.close === 'function') modal.close(); modal?.classList.remove('open'); if(modal) modal.style.display='none'; modal?.setAttribute('aria-hidden','true'); pickerNode=null; pickerOptions=null; }
    function resetDerivedResearch(node){ node.lookbookInputRevision=Number(node.lookbookInputRevision||0)+1; Object.assign(node,{lookbookPlan:'',lookbookResearch:'',lookbookReferenceAnalysis:'',lookbookVisualSystem:{},lookbookAutoDecision:{},lookbookBible:{},lookbookShotCards:[],lookbookStorySummary:'',lookbookContextSignature:'',lookbookResearchSources:[],lookbookResearchImages:[],lookbookResearchQueries:[],lookbookResearchDirection:{},lookbookResearchShots:[],lookbookStoryCasePatterns:[],lookbookNarrativeMethods:[],lookbookLayoutIntent:{},lookbookResearchEvidenceStatus:'',lookbookResearchStatus:'idle',lookbookAgentStage:''}); }
    function sourceInstruction(node){
        return node.lookbookStory?.ad_brief === node.lookbookPrompt ? String(node.lookbookStoryInput || '') : String(node.lookbookPrompt || '');
    }
    function reimagine(node){
        if(node.running)return;
        const instruction=sourceInstruction(node);
        const previous=node.lookbookStory?.creative_concept?.premise || node.lookbookStory?.camera_intent || '';
        resetDerivedResearch(node);
        node.lookbookPreviousConcept=String(previous).slice(0,1600);
        node.lookbookCreativeRevision=Number(node.lookbookCreativeRevision||0)+1;
        node.lookbookStory=null;
        node.lookbookPrompt=instruction;
        node.lookbookStoryInput=instruction;
        node.lookbookAgentStage='已保留原始需求，下次生成将探索新的创意方向';
        node.runError='';
    }
    function applyPlanningCheckpoint(node,options){
        let changed=false;
        const fields={lookbookReferenceAnalysis:'lookbook_reference_analysis',lookbookPlan:'lookbook_plan',lookbookBible:'lookbook_bible',lookbookShotCards:'lookbook_shot_cards',lookbookLayoutIntent:'lookbook_layout_intent'};
        for(const [field,key] of Object.entries(fields)){
            const value=options[key];
            if(value==null || value==='' || (Array.isArray(value)&&!value.length))continue;
            if(JSON.stringify(node[field])===JSON.stringify(value))continue;
            node[field]=value;changed=true;
        }
        return changed;
    }
    function applyStoryResult(node,taskId,task,pending){
        const options=task?.options?.lookbook_story ? task.options : (task?.request?.options || {});
        const story=options.lookbook_story;
        // 后端版本号也用于创作缓存失效；同一故事显示契约不应随版本递增而被前端拒绝。
        if(typeof story?.ad_brief!=='string' || !story.ad_brief.trim() || typeof story.source_signature!=='string' || !story.source_signature.trim()
            || !/^lookbook-(?:wardrobe|editorial)-story-v[1-9]\d*$/.test(story.version||''))return false;
        if(node.lookbookActiveRunId!==pending?.lookbookGroupId || node.ecomTaskId!==taskId)return false;
        if(composingNodes.has(node))return false;
        const alreadyApplied=node.lookbookStoryAppliedTaskId===taskId;
        const expectedPrompt=alreadyApplied?String(story.ad_brief):pending.lookbookPromptAtStart;
        if(Number(node.lookbookInputRevision||0)!==Number(pending.lookbookInputRevision) || node.lookbookPrompt!==expectedPrompt){
            const notice='本次故事已保存在任务中；你已修改输入，当前需求未被覆盖。';
            if(node.lookbookStoryNotice===notice)return false;
            node.lookbookStoryNotice=notice; return true;
        }
        // 分镜完成就保存检查点；后续生图失败也可复用，不等最终成功。
        if(alreadyApplied)return applyPlanningCheckpoint(node,options);
        node.lookbookStory=story;
        node.lookbookAutoDecision=options.lookbook_auto_decision || {};
        node.lookbookStoryInput=String(options.instruction||'');
        node.lookbookPrompt=String(story.ad_brief);
        node.lookbookContextSignature=String(options.lookbook_context_signature||story.source_signature);
        node.lookbookStoryAppliedTaskId=taskId;
        node.lookbookStoryNotice='';
        const request=task.request||{};
        if(options.lookbook_cell_aspect_ratio||request.aspect_ratio)node.aspectRatio=String(options.lookbook_cell_aspect_ratio||request.aspect_ratio);
        if(request.resolution)node.resolution=String(request.resolution);
        if(request.quality)node.quality=String(request.quality);
        applyPlanningCheckpoint(node,options);
        return true;
    }
    async function choose(style){
        if(!pickerNode||!style)return;
        resetDerivedResearch(pickerNode); Object.assign(pickerNode,{lookbookStyleId:style.id,lookbookStyleName:style.name,lookbookStylePrompt:style.prompt||style.description||'',lookbookStyleCover:style.cover||'',lookbookStyleSource:style.source||'builtin'});
        pickerOptions?.onChange?.(pickerNode,{render:true});closePicker();
    }
    async function changeCover(style,file){
        if(coverSaving||!style)return;
        coverSaving=true;
        const modal=ensureModal(),status=modal.querySelector('[data-lookbook-status]');
        const controls=modal.querySelectorAll('[data-lookbook-cover],[data-lookbook-generate-cover]');
        controls.forEach(control=>control.disabled=true);
        status.textContent=file?'正在上传并保存封面…':'正在使用拾影生成封面…';
        const card=[...modal.querySelectorAll('[data-lookbook-cover]')].find(input=>input.dataset.lookbookCover===style.id)?.closest('.lookbook-card-cover');
        const preview=file&&card?window.CanvasUploadPreview?.image(card,'img',file):null;
        try{
            await loadStyles();
            let cover;
            if(file)cover=await uploadCover(file);
            else{
                const response=await fetch('/api/lookbook/skills/cover',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({prompt:style.prompt||style.description||style.name,aspect_ratio:'3:4',resolution:'1k',quality:'high'})});
                const data=await response.json().catch(()=>({}));
                if(!response.ok)throw new Error(data.detail||'封面生成失败');
                cover=data.image?.url;
                if(!cover)throw new Error('封面生成没有返回图片');
            }
            await window.CanvasUploadPreview?.preload(cover);
            // 成功写盘后才更新持久数据；本机预览不进入风格或节点模型。
            const record=style.source==='github'?{...style,cover}:{id:style.id,cover};
            await saveStored([record]);
            syncPickerCover({...style,cover});renderModal();preview?.finish();
            status.textContent='封面已自动保存';
        }catch(error){preview?.finish(true);status.textContent=error.message||'封面保存失败，请重试';}
        finally{coverSaving=false;controls.forEach(control=>control.disabled=false);}
    }
    function renderModal(){ const modal=ensureModal(), grid=modal.querySelector('[data-lookbook-grid]'), list=styles(); modal.querySelector('.lookbook-style-batch-actions')?.remove(); grid.innerHTML=list.map(style=>`<article class="lookbook-style-card"><div class="lookbook-card-cover">${style.cover?`<img src="${esc(style.cover)}" alt="${esc(style.name)}">`:'<i data-lucide="image"></i>'}<label title="上传封面"><i data-lucide="upload"></i><input type="file" accept="image/*" data-lookbook-cover="${esc(style.id)}"></label></div><div class="lookbook-card-body"><div class="lookbook-card-title"><strong>${esc(style.name)}</strong>${style.source==='github'?`<label class="lookbook-skill-check"><input type="checkbox" data-lookbook-check="${esc(style.id)}">勾选</label>`:''}</div><p>${esc(style.description||'')}</p><small>${style.source==='github'?'GitHub Skill':'内置 Skill'}</small><div class="lookbook-card-actions"><button type="button" data-lookbook-select="${esc(style.id)}">使用此风格</button><button type="button" data-lookbook-generate-cover="${esc(style.id)}" title="使用拾影平台生成并保存封面">生成封面</button></div></div></article>`).join('');
        if(list.some(item=>item.source==='github')){ const footer=document.createElement('div'); footer.className='lookbook-style-batch-actions'; footer.innerHTML='<span>安装多个 Skill 后可勾选所需风格</span><button type="button" data-lookbook-apply>应用所选</button>'; modal.querySelector('.lookbook-style-dialog').appendChild(footer); footer.querySelector('[data-lookbook-apply]').onclick=()=>{const checked=modal.querySelector('[data-lookbook-check]:checked'); if(checked) choose(list.find(item=>item.id===checked.dataset.lookbookCheck));}; }
        grid.querySelectorAll('[data-lookbook-select]').forEach(button=>button.onclick=event=>{event.preventDefault();event.stopPropagation();choose(list.find(item=>item.id===button.dataset.lookbookSelect));});
        grid.querySelectorAll('[data-lookbook-cover]').forEach(input=>input.onchange=async event=>{
            const style=list.find(item=>item.id===event.target.dataset.lookbookCover),file=event.target.files?.[0];
            if(style&&file)await changeCover(style,file);
            event.target.value='';
        });
        grid.querySelectorAll('[data-lookbook-generate-cover]').forEach(button=>button.onclick=()=>changeCover(list.find(item=>item.id===button.dataset.lookbookGenerateCover)));
        window.lucide?.createIcons?.();
    }
    async function openPicker(node,options){
        pickerNode=node;pickerOptions=options||{};renderModal();
        const modal=ensureModal();modal.classList.add('open');modal.style.display='flex';modal.style.pointerEvents='auto';modal.setAttribute('aria-hidden','false');
        if(typeof modal.showModal==='function'&&!modal.open){try{modal.showModal();}catch(_){modal.setAttribute('open','');}}else modal.setAttribute('open','');
        const status=modal.querySelector('[data-lookbook-status]');status.textContent='正在读取已保存风格…';
        try{
            await loadStyles(true);
            if(pickerNode!==node)return;
            const selected=styles().find(item=>item.id===node.lookbookStyleId);
            if(selected)syncPickerCover(selected);
            renderModal();status.textContent='封面自动保存，可上传替换或使用拾影重新生成';
        }catch(error){status.textContent=error.message||'风格读取失败，请重新打开';}
    }
    function layoutCells(rows,columns){ return Array.from({length:Math.min(20,Math.max(1,rows*columns))},(_,index)=>`<span>${index+1}</span>`).join(''); }
    function layoutThumbnail(rows,columns){ return `<span class="lookbook-layout-thumb" style="--layout-rows:${rows};--layout-columns:${columns}">${layoutCells(rows,columns)}</span>`; }
    function ensureLayoutModal(){
        let modal=document.getElementById('lookbookLayoutModal'); if(modal)return modal;
        modal=document.createElement('dialog'); modal.id='lookbookLayoutModal'; modal.className='lookbook-layout-modal'; modal.setAttribute('aria-hidden','true');
        modal.innerHTML='<div class="lookbook-layout-dialog" role="dialog" aria-modal="true"><header><div><small>LOOKBOOK LAYOUT</small><h2>拼图版式</h2><p>子画面比例继承节点生成参数</p></div><button type="button" class="lookbook-modal-close" data-lookbook-layout-close aria-label="关闭">×</button></header><div class="lookbook-layout-body"><div class="lookbook-layout-presets" data-lookbook-layout-presets></div><section class="lookbook-layout-editor"><div class="lookbook-layout-preview-wrap"><div class="lookbook-layout-preview-meta"><span>布局预览</span><strong data-lookbook-layout-ratio></strong></div><div class="lookbook-layout-preview-stage"><div class="lookbook-layout-preview" data-lookbook-layout-preview></div></div></div><div class="lookbook-layout-controls"><label><span>行</span><input type="number" min="1" max="5" step="1" data-lookbook-layout-rows></label><label><span>列</span><input type="number" min="1" max="5" step="1" data-lookbook-layout-columns></label><label class="lookbook-layout-gap"><span>图片间距 <output data-lookbook-layout-gap-label></output></span><input type="range" min="0" max="3" step="1" data-lookbook-layout-gap></label></div><p class="lookbook-layout-warning" data-lookbook-layout-warning></p></section></div><footer><button type="button" data-lookbook-layout-cancel>取消</button><button type="button" class="primary" data-lookbook-layout-apply>应用版式</button></footer></div>';
        document.body.appendChild(modal);
        modal.addEventListener('click',event=>{if(event.target===modal||event.target.closest('[data-lookbook-layout-close],[data-lookbook-layout-cancel]'))closeLayoutPicker();});
        modal.addEventListener('cancel',event=>{event.preventDefault();closeLayoutPicker();});
        modal.querySelector('[data-lookbook-layout-apply]').addEventListener('click',applyLayoutSelection);
        modal.querySelectorAll('[data-lookbook-layout-rows],[data-lookbook-layout-columns],[data-lookbook-layout-gap]').forEach(control=>control.addEventListener('input',syncLayoutDraftFromControls));
        return modal;
    }
    function closeLayoutPicker(){ const modal=document.getElementById('lookbookLayoutModal'); if(modal?.open&&typeof modal.close==='function')modal.close(); modal?.classList.remove('open'); if(modal)modal.style.display='none'; modal?.setAttribute('aria-hidden','true'); layoutPickerNode=null;layoutPickerOptions=null;layoutDraft=null; }
    function renderLayoutEditor(){
        const modal=ensureLayoutModal(); if(!layoutDraft)return;
        const rows=Math.max(1,Math.min(5,Number(layoutDraft.rows)||1));
        const columns=Math.max(1,Math.min(5,Number(layoutDraft.columns)||1));
        const gap=Math.max(0,Math.min(3,Number(layoutDraft.gap)||0));
        const panelCount=rows*columns;
        const preview=modal.querySelector('[data-lookbook-layout-preview]');
        preview.style.setProperty('--layout-rows',String(rows));
        preview.style.setProperty('--layout-columns',String(columns));
        preview.style.setProperty('--layout-gap',`${[0,3,7,12][gap]}px`);
        preview.style.setProperty('--layout-cell-ratio',String(ratioValue(layoutPickerNode?.aspectRatio||'16:9')));
        preview.innerHTML=layoutCells(rows,columns);
        modal.querySelector('[data-lookbook-layout-rows]').value=String(rows);
        modal.querySelector('[data-lookbook-layout-columns]').value=String(columns);
        modal.querySelector('[data-lookbook-layout-gap]').value=String(gap);
        modal.querySelector('[data-lookbook-layout-gap-label]').textContent=LAYOUT_GAP_LABELS[gap];
        const cellRatio=String(layoutPickerNode?.aspectRatio||'16:9');
        const outputRatio=layoutOutputAspectRatio({...layoutPickerNode,lookbookLayoutSelection:{preset_id:'custom',rows,columns,gap}});
        modal.querySelector('[data-lookbook-layout-ratio]').textContent=`${rows}×${columns} · 子图 ${cellRatio} · 输出 ${outputRatio}`;
        const warning=modal.querySelector('[data-lookbook-layout-warning]');
        const invalid=panelCount>20;
        warning.textContent=invalid?'单张拼图最多包含 20 个画面':(rows===columns?'':'非等行列布局会按图片 API 支持的最近画幅生成');
        warning.classList.toggle('error',invalid);
        modal.querySelector('[data-lookbook-layout-apply]').disabled=invalid;
        modal.querySelectorAll('[data-lookbook-layout-preset]').forEach(button=>button.classList.toggle('active',button.dataset.lookbookLayoutPreset===layoutDraft.preset_id));
        window.lucide?.createIcons?.();
    }
    function renderLayoutModal(){
        const modal=ensureLayoutModal();
        modal.querySelector('[data-lookbook-layout-presets]').innerHTML=LAYOUT_PRESETS.map(item=>`<button type="button" class="lookbook-layout-preset ${layoutDraft?.preset_id===item.id?'active':''}" data-lookbook-layout-preset="${item.id}">${layoutThumbnail(item.rows,item.columns)}<strong>${item.name}</strong><small>${item.id==='auto'?'按文案判断':item.id==='single-frame'?'不使用拼图':`${item.rows} 行 × ${item.columns} 列`}</small></button>`).join('');
        modal.querySelectorAll('[data-lookbook-layout-preset]').forEach(button=>button.onclick=()=>{const preset=LAYOUT_PRESETS.find(item=>item.id===button.dataset.lookbookLayoutPreset);if(!preset)return;layoutDraft={preset_id:preset.id,rows:preset.rows,columns:preset.columns,gap:layoutDraft?.gap??1};renderLayoutEditor();});
        renderLayoutEditor();
    }
    function syncLayoutDraftFromControls(){
        const modal=ensureLayoutModal();
        layoutDraft={preset_id:'custom',rows:Number(modal.querySelector('[data-lookbook-layout-rows]').value)||1,columns:Number(modal.querySelector('[data-lookbook-layout-columns]').value)||1,gap:Number(modal.querySelector('[data-lookbook-layout-gap]').value)||0};
        renderLayoutEditor();
    }
    function applyLayoutSelection(){
        if(!layoutPickerNode||!layoutDraft||Number(layoutDraft.rows)*Number(layoutDraft.columns)>20)return;
        resetDerivedResearch(layoutPickerNode);
        layoutPickerNode.lookbookLayoutSelection=normalizeLayoutSelection(layoutDraft);
        layoutPickerOptions?.onChange?.(layoutPickerNode,{render:true});
        closeLayoutPicker();
    }
    function openLayoutPicker(node,options){
        layoutPickerNode=node;layoutPickerOptions=options||{};layoutDraft={...normalizeLayoutSelection(node.lookbookLayoutSelection)};renderLayoutModal();
        const modal=ensureLayoutModal();modal.classList.add('open');modal.style.display='flex';modal.style.pointerEvents='auto';modal.setAttribute('aria-hidden','false');
        if(typeof modal.showModal==='function'&&!modal.open){try{modal.showModal();}catch(_){modal.setAttribute('open','');}}else modal.setAttribute('open','');
    }
    function normalize(node){
        if(!node||node.type!==TYPE)return node;
        const defaultStyle=STYLES.find(item=>item.id===DEFAULT_STYLE_ID)||STYLES[0];
        node.lookbookPrompt=String(node.lookbookPrompt||'');
        node.lookbookInputRevision=Number(node.lookbookInputRevision||0);
        node.lookbookStory=node.lookbookStory&&typeof node.lookbookStory==='object'&&!Array.isArray(node.lookbookStory)?node.lookbookStory:null;
        node.lookbookStoryInput=String(node.lookbookStoryInput||'');
        node.lookbookStoryNotice=String(node.lookbookStoryNotice||'');
        node.lookbookMode=String(node.lookbookMode||'story-campaign');
        node.lookbookManualOverrides=node.lookbookManualOverrides&&typeof node.lookbookManualOverrides==='object'?node.lookbookManualOverrides:{};
        node.lookbookBible=node.lookbookBible&&typeof node.lookbookBible==='object'?node.lookbookBible:{};
        node.lookbookShotCards=Array.isArray(node.lookbookShotCards)?node.lookbookShotCards:[];
        node.lookbookStorySummary=String(node.lookbookStorySummary||'');
        node.lookbookStyleId=String(node.lookbookStyleId||DEFAULT_STYLE_ID);
        node.lookbookStyleSource=String(node.lookbookStyleSource||'builtin');
        const removedBuiltinStyle=node.lookbookStyleSource==='builtin'&&!STYLES.some(item=>item.id===node.lookbookStyleId);
        if(removedBuiltinStyle){
            node.lookbookStyleId=defaultStyle.id;
            node.lookbookStyleName=defaultStyle.name;
            node.lookbookStylePrompt=defaultStyle.prompt;
            node.lookbookStyleCover='';
            node.lookbookPlan='';
            node.lookbookResearch='';
            node.lookbookAutoDecision={};
        }
        const selectedStyle=STYLES.find(item=>item.id===node.lookbookStyleId)||defaultStyle;
        const restoreBuiltinFw=node.lookbookStyleSource==='builtin'&&node.lookbookStyleId==='fw-cream-cyan-film'&&node.lookbookFwStyleRevision!=='original-v1';
        if(restoreBuiltinFw){
            node.lookbookStyleName=selectedStyle.name;
            node.lookbookStylePrompt=selectedStyle.prompt;
            node.lookbookFwStyleRevision='original-v1';
            resetDerivedResearch(node);
        }else{
            node.lookbookStyleName=String(node.lookbookStyleName||selectedStyle.name);
            node.lookbookStylePrompt=String(node.lookbookStylePrompt||selectedStyle.prompt);
        }
        const savedStyle=styles().find(item=>item.id===node.lookbookStyleId);
        node.lookbookStyleCover=String((serverStyles!==null?savedStyle?.cover:'')||node.lookbookStyleCover||savedStyle?.cover||'');
        // 联网研究是可选增强项；缺省值必须关闭，但保留用户显式勾选的 true。
        node.lookbookSearch=node.lookbookSearch===true;
        // 将已验证的完整流程一次性迁移到旧节点；之后尊重用户主动关闭。
        if(node.lookbookWorkflowVersion!==WORKFLOW_VERSION){
            node.lookbookQualityGate=true;
            node.lookbookWorkflowVersion=WORKFLOW_VERSION;
        }
        node.lookbookBoldEditorial=node.lookbookBoldEditorial!==false;
        node.lookbookQualityGate=node.lookbookQualityGate===true;
        // 兼容旧画布字段；弱图修复已移除，始终关闭。
        node.lookbookAutoRepair=false;
        node.lookbookResearchStatus=String(node.lookbookResearchStatus||'idle');
        node.lookbookAgentStage=String(node.lookbookAgentStage||'');
        node.lookbookResearch=String(node.lookbookResearch||'');
        node.lookbookReferenceAnalysis=String(node.lookbookReferenceAnalysis||'');
        node.lookbookVisualSystem=node.lookbookVisualSystem&&typeof node.lookbookVisualSystem==='object'?node.lookbookVisualSystem:{};
        node.lookbookAutoDecision=node.lookbookAutoDecision&&typeof node.lookbookAutoDecision==='object'?node.lookbookAutoDecision:{};
        node.lookbookContextSignature=String(node.lookbookContextSignature||'');
        node.lookbookResearchSources=Array.isArray(node.lookbookResearchSources)?node.lookbookResearchSources:[];
        node.lookbookResearchImages=Array.isArray(node.lookbookResearchImages)?node.lookbookResearchImages:[];
        node.lookbookResearchQueries=Array.isArray(node.lookbookResearchQueries)?node.lookbookResearchQueries:[];
        node.lookbookResearchDirection=node.lookbookResearchDirection&&typeof node.lookbookResearchDirection==='object'?node.lookbookResearchDirection:{};
        node.lookbookResearchShots=Array.isArray(node.lookbookResearchShots)?node.lookbookResearchShots:[];
        node.lookbookStoryCasePatterns=Array.isArray(node.lookbookStoryCasePatterns)?node.lookbookStoryCasePatterns:[];
        node.lookbookNarrativeMethods=Array.isArray(node.lookbookNarrativeMethods)?node.lookbookNarrativeMethods:[];
        node.lookbookLayoutIntent=node.lookbookLayoutIntent&&typeof node.lookbookLayoutIntent==='object'?node.lookbookLayoutIntent:{};
        node.lookbookLayoutSelection=normalizeLayoutSelection(node.lookbookLayoutSelection);
        node.lookbookGenerationExpanded=node.lookbookGenerationExpanded===true;
        node.lookbookResearchEvidenceStatus=String(node.lookbookResearchEvidenceStatus||'');
        node.apiProvider=String(node.apiProvider||'');
        node.model=String(node.model||'');
        node.aspectRatio=node.aspectRatio||'16:9';
        node.resolution=node.resolution||'2k';
        node.quality=node.quality||'high';
        node.count=clamp(node.count||4,1,20);
        node.lookbookGrainStrength=normalizeGrainStrength(node.lookbookGrainStrength);
        node.generatedOutputs=Array.isArray(node.generatedOutputs)?node.generatedOutputs:[];
        node.running=Boolean(node.running);
        node.runError=String(node.runError||'');
        return node;
    }
    function createNode(point={}){ const defaultStyle=STYLES.find(item=>item.id===DEFAULT_STYLE_ID)||STYLES[0]; return normalize({id:'',type:TYPE,x:Number(point.x||0),y:Number(point.y||0),w:430,lookbookPrompt:'',lookbookMode:'story-campaign',lookbookManualOverrides:{},lookbookStyleId:DEFAULT_STYLE_ID,lookbookStyleName:defaultStyle.name,lookbookStylePrompt:defaultStyle.prompt,lookbookStyleCover:'',lookbookStyleSource:'builtin',lookbookFwStyleRevision:'original-v1',lookbookSearch:false,lookbookBoldEditorial:true,lookbookQualityGate:true,lookbookAutoRepair:false,lookbookResearchStatus:'idle',lookbookAgentStage:'',lookbookAutoDecision:{},lookbookContextSignature:'',lookbookResearchSources:[],lookbookResearchImages:[],lookbookResearchQueries:[],lookbookResearchDirection:{},lookbookResearchShots:[],lookbookStoryCasePatterns:[],lookbookNarrativeMethods:[],lookbookLayoutIntent:{},lookbookLayoutSelection:{preset_id:'auto',rows:1,columns:1,gap:1},lookbookGenerationExpanded:false,lookbookResearchEvidenceStatus:'',lookbookGrainStrength:DEFAULT_GRAIN_STRENGTH,aspectRatio:'16:9',resolution:'2k',quality:'high',count:4,generatedOutputs:[],inputs:[],running:false,runError:''}); }
    function bodyHtml(node){
        normalize(node);
        const researchStatus=node.lookbookAgentStage || (node.lookbookResearchStatus==='running'?'正在执行当前 Skill':'等待生成');
        const quality=node.lookbookQualityResult?.final || {};
        const qualityDetails=node.lookbookQualityResult ? `<details class="lookbook-quality-result"><summary>质检结果${Number.isFinite(quality.score)?` · ${quality.score} 分`:''}</summary><p>${esc(quality.summary || quality.reason || '')}</p>${(Array.isArray(quality.issues)?quality.issues:[]).map(issue=>`<p>${esc(issue)}</p>`).join('')}</details>` : '';
        const ratios=['1:1','2:3','3:2','3:4','4:3','4:5','5:4','9:16','16:9'];
        return `<div class="ecom-node-panel lookbook-node-panel">
            <div class="lookbook-style-row"><div class="lookbook-style-cover ${node.lookbookStyleCover?'has-cover':''}">${node.lookbookStyleCover?`<img src="${esc(node.lookbookStyleCover)}" alt="${esc(node.lookbookStyleName)}">`:'<i data-lucide="palette"></i>'}</div><div class="lookbook-style-copy"><span>智能故事大片</span><strong>${esc(node.lookbookStyleName)}</strong><small>AI 自动理解故事、拆解连续分镜并生成组图</small></div><button type="button" class="lookbook-style-button" data-lookbook-choose><i data-lucide="sparkles"></i>选择风格</button></div>
            <label class="ecom-node-field"><span>故事 / 广告需求</span><textarea data-lookbook-field="lookbookPrompt" rows="5" spellcheck="false" autocomplete="off" autocorrect="off" autocapitalize="off" placeholder="可留空：AI 先综合参考图，生成以服装为主的自然情境与立意，再编写多机位提示词">${esc(node.lookbookPrompt)}</textarea></label>
            ${node.lookbookStoryNotice&&node.lookbookStoryNotice!=='AI 已根据参考图生成服装展示故事，可继续编辑。'?`<p class="lookbook-brief-hint" data-lookbook-story-notice>${esc(node.lookbookStoryNotice)}</p>`:''}
            ${node.lookbookStory?`<details class="lookbook-brief-hint" data-lookbook-original ${node.lookbookOriginalExpanded?'open':''}><summary>查看原始需求<button type="button" class="lookbook-original-copy" data-lookbook-copy-brief title="${node.lookbookStoryInput?'复制原始需求':'未填写原始需求'}" aria-label="复制原始需求" ${node.lookbookStoryInput?'':'disabled'}><i data-lucide="clipboard" aria-hidden="true"></i></button><span class="lookbook-original-copy-status" data-lookbook-copy-status role="status" aria-live="polite"></span></summary><p style="white-space:pre-wrap">${esc(node.lookbookStoryInput||'未填写，依据参考图创作')}</p><button type="button" data-lookbook-restore-brief>恢复原始需求</button></details>`:''}
            <label class="lookbook-search-toggle"><input type="checkbox" data-lookbook-field="lookbookSearch" ${node.lookbookSearch?'checked':''}><span>联网研究杂志与品牌时尚大片（可选，最多30秒，优先执行已选风格）</span></label>${node.lookbookSearch&&node.lookbookResearchNote?`<p class="lookbook-brief-hint">${esc(node.lookbookResearchNote)}</p>`:''}
            <button type="button" class="lookbook-layout-button" data-lookbook-layout><i data-lucide="layout-grid"></i><span><small>拼图版式</small><strong>${esc(layoutSummary(node))}</strong></span><em>子图 ${esc(node.aspectRatio)} · 输出 ${esc(layoutOutputAspectRatio(node))}</em><i data-lucide="chevron-right"></i></button>
            <section class="lookbook-settings ${node.lookbookGenerationExpanded?'expanded':''}" data-lookbook-settings>
                <button type="button" class="lookbook-settings-toggle" data-lookbook-settings-toggle aria-expanded="${node.lookbookGenerationExpanded?'true':'false'}"><i data-lucide="settings-2"></i><span><strong>生成参数</strong><small>${esc(generationSummary(node))}</small></span><i data-lucide="chevron-down"></i></button>
                <div class="lookbook-settings-content" data-lookbook-settings-content ${node.lookbookGenerationExpanded?'':'hidden'}>${generationChoicesHtml(node)}<div class="ecom-node-params"><select data-lookbook-field="aspectRatio">${ratios.map(value=>`<option value="${value}" ${node.aspectRatio===value?'selected':''}>${value}</option>`).join('')}</select><select data-lookbook-field="resolution">${['1k','2k','4k'].map(value=>`<option value="${value}" ${node.resolution===value?'selected':''}>${value.toUpperCase()}</option>`).join('')}</select><select data-lookbook-field="quality">${['auto','medium','high'].map(value=>`<option value="${value}" ${node.quality===value?'selected':''}>${value.toUpperCase()}</option>`).join('')}</select><label class="ecom-count">成品数量<input type="number" min="1" max="20" value="${node.count}" data-lookbook-field="count"></label></div><label class="lookbook-grain-control"><span>颗粒强度 <output data-lookbook-grain-value>${node.lookbookGrainStrength.toFixed(3)}</output></span><input type="range" min="0" max="0.2" step="0.005" value="${node.lookbookGrainStrength}" data-lookbook-field="lookbookGrainStrength" aria-label="颗粒强度"></label><label class="lookbook-search-toggle"><input type="checkbox" data-lookbook-field="lookbookBoldEditorial" ${node.lookbookBoldEditorial?'checked':''}><span>大胆时尚创作（依参考自主设计摄影，用户明确要求优先）</span></label><label class="lookbook-search-toggle"><input type="checkbox" data-lookbook-field="lookbookQualityGate" ${node.lookbookQualityGate?'checked':''}><span>时尚张力与商品保真质检（增加等待）</span></label></div>
            </section>
            <button class="ecom-node-run lookbook-reimagine" type="button" data-lookbook-reimagine ${node.running?'disabled':''} title="保留参考和生成参数，下次生成探索新方向">换个创意</button><button class="ecom-node-run lookbook-run" type="button" data-lookbook-run aria-busy="${node.running?'true':'false'}"><i data-lucide="wand-sparkles"></i>${node.running?'生成中…':'生成 Lookbook'}</button>${node.runError?`<div class="ecom-node-status failed"><span></span>${esc(node.runError)}</div>`:''}<div class="lookbook-research-status"><i data-lucide="sparkles"></i>${esc(researchStatus)}</div>${qualityDetails}
        </div>`;
    }
    function bindGenerationChoices(root,node,options={}){
        const choiceRoot=root.querySelector('[data-lookbook-generation-settings]'); if(!choiceRoot) return;
        const closeChoices=except=>choiceRoot.querySelectorAll('[data-lookbook-choice]').forEach(menu=>{const open=menu===except; menu.classList.toggle('open',open); menu.querySelector('[data-lookbook-choice-trigger]')?.setAttribute('aria-expanded',String(open));});
        choiceRoot.querySelectorAll('[data-lookbook-choice]').forEach(menu=>{
            const trigger=menu.querySelector('[data-lookbook-choice-trigger]');
            // Lookbook 平台/模型菜单只由点击控制，避免鼠标移入节点时意外展开。
            trigger?.addEventListener('focus',()=>closeChoices(null));
            trigger?.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();closeChoices(menu.classList.contains('open')?null:menu);});
        });
        const update=()=>{refreshInlineSummaries(root,node);options.onChange?.(node,{render:false});};
        const bindModels=()=>choiceRoot.querySelectorAll('[data-lookbook-model-value]').forEach(button=>button.onclick=event=>{event.preventDefault();event.stopPropagation();node.model=button.dataset.lookbookModelValue||'';const modelInput=choiceRoot.querySelector('[data-lookbook-model]');if(modelInput)modelInput.value=node.model;const menu=choiceRoot.querySelector('[data-lookbook-choice="model"]');menu?.querySelector('.image-quick-choice-trigger span')&&(menu.querySelector('.image-quick-choice-trigger span').textContent=choiceModelLabel(node.model));choiceRoot.querySelectorAll('[data-lookbook-model-value]').forEach(item=>item.classList.toggle('active',item===button));closeChoices(null);update();});
        choiceRoot.querySelectorAll('[data-lookbook-provider-value]').forEach(button=>button.onclick=event=>{event.preventDefault();event.stopPropagation();const resolveProvider=typeof window.resolveImageProviderId==='function'?window.resolveImageProviderId:value=>String(value||'');node.apiProvider=resolveProvider(button.dataset.lookbookProviderValue||'');const models=imageModels(node.apiProvider);node.model=models[0]||'';const providerMenu=choiceRoot.querySelector('[data-lookbook-choice="provider"]');providerMenu?.querySelector('.image-quick-choice-trigger span')&&(providerMenu.querySelector('.image-quick-choice-trigger span').textContent=choiceProviderLabel(node.apiProvider,imageProviders()));choiceRoot.querySelectorAll('[data-lookbook-provider-value]').forEach(item=>item.classList.toggle('active',item===button));const modelMenu=choiceRoot.querySelector('[data-lookbook-choice="model"]');if(modelMenu){modelMenu.querySelector('.image-quick-choice-trigger span').textContent=choiceModelLabel(node.model);const panel=modelMenu.querySelector('[data-lookbook-choice-panel="model"]');panel.innerHTML=models.length?models.map(model=>`<button type="button" class="image-quick-choice-item ${model===node.model?'active':''}" role="menuitem" data-lookbook-model-value="${esc(model)}"><span>${esc(model)}</span>${model===node.model?'<i data-lucide="check"></i>':''}</button>`).join(''):'<button type="button" class="image-quick-choice-item empty" disabled>暂无图片模型</button>';window.lucide?.createIcons?.();bindModels();}closeChoices(null);update();});
        bindModels();
    }
    function refreshInlineSummaries(root,node){
        const settingsSummary=root.querySelector('[data-lookbook-settings-toggle] small');
        if(settingsSummary)settingsSummary.textContent=generationSummary(node);
        const layoutMeta=root.querySelector('[data-lookbook-layout] em');
        if(layoutMeta)layoutMeta.textContent=`子图 ${node.aspectRatio} · 输出 ${layoutOutputAspectRatio(node)}`;
    }
    function bind(root,node,options={}){
        loadStyles().then(()=>{
            const cover=styles().find(item=>item.id===node.lookbookStyleId)?.cover||'';
            if(cover&&cover!==node.lookbookStyleCover){node.lookbookStyleCover=cover;options.onChange?.(node,{render:true});}
        }).catch(error=>{root.querySelector('[data-lookbook-choose]')?.setAttribute('title',error.message||'风格读取失败');});
        normalize(node);
        installActionDelegation();
        const composingControls=new WeakSet();
        const pendingPromptControls=new WeakSet();
        const commitPromptChange=control=>{
            if(!pendingPromptControls.has(control)) return;
            pendingPromptControls.delete(control);
            resetDerivedResearch(node);
            options.onChange?.(node,{render:false});
        };
        root.querySelectorAll('[data-lookbook-field]').forEach(control=>{
            const key=control.dataset.lookbookField;
            if(key==='lookbookPrompt'){
                // 文本选择和滚动条拖动都必须留在编辑框内，不能传给无限画布。
                if(typeof options.bindScrollableText==='function') options.bindScrollableText(control);
                else control.addEventListener('wheel',event=>event.stopPropagation(),{passive:true});
            }
            control.addEventListener('compositionstart',()=>{composingControls.add(control);if(key==='lookbookPrompt')composingNodes.add(node);});
            control.addEventListener('compositionend',()=>{
                composingControls.delete(control);
                if(key==='lookbookPrompt')composingNodes.delete(node);
                if(key==='lookbookPrompt') commitPromptChange(control);
            });
            control.addEventListener(control.type==='checkbox'?'change':'input',event=>{
                if(key==='lookbookPrompt')node.lookbookInputRevision=Number(node.lookbookInputRevision||0)+1;
                node[key]=key==='count'
                    ? clamp(control.value,1,20)
                    : key==='lookbookGrainStrength' ? normalizeGrainStrength(control.value)
                    : control.type==='checkbox' ? Boolean(control.checked) : control.value;

                if(key==='lookbookGrainStrength'){
                    const output=root.querySelector('[data-lookbook-grain-value]');
                    if(output) output.value = node.lookbookGrainStrength.toFixed(3);
                    if(output) output.textContent = node.lookbookGrainStrength.toFixed(3);
                }
                const composing=key==='lookbookPrompt' && (
                    composingControls.has(control)
                    || event.isComposing
                    || window.StudioFocusGuard?.isComposing?.()
                );
                if(composing){
                    pendingPromptControls.add(control);
                } else {
                    if(['count','aspectRatio','resolution','quality'].includes(key)){
                        const optionKey=key==='aspectRatio'?'aspect_ratio':key;
                        node.lookbookManualOverrides[optionKey]=node[key];
                        resetDerivedResearch(node);
                    }
                    if(key==='lookbookPrompt'||key==='lookbookSearch'||key==='lookbookBoldEditorial')resetDerivedResearch(node);
                    refreshInlineSummaries(root,node);
                    options.onChange?.(node,{render:false});
                }
                event.stopPropagation();
            });
        });
        bindGenerationChoices(root,node,options);
        const originalDetails=root.querySelector('[data-lookbook-original]');
        ['pointerdown','mousedown','dblclick'].forEach(type=>originalDetails?.addEventListener(type,event=>event.stopPropagation()));
        const copyBrief=root.querySelector('[data-lookbook-copy-brief]');
        let copyStatusTimer;
        copyBrief?.addEventListener('click',async event=>{
            event.preventDefault();event.stopPropagation();
            const text=String(node.lookbookStoryInput||'');
            if(!text)return;
            let copied=false;
            try{copied=await window.copyTextToClipboard(text);}catch(_){}
            const status=root.querySelector('[data-lookbook-copy-status]');
            if(status){
                clearTimeout(copyStatusTimer);
                status.textContent=copied?'已复制':'复制失败，请重试';
                copyStatusTimer=setTimeout(()=>{status.textContent='';},2000);
            }
        });
        originalDetails?.querySelector('summary')?.addEventListener('click',event=>{
            event.preventDefault();event.stopPropagation();
            originalDetails.open=!originalDetails.open;
            node.lookbookOriginalExpanded=originalDetails.open;
            options.onChange?.(node,{render:false});
        });
        root.querySelector('[data-lookbook-restore-brief]')?.addEventListener('click',event=>{
            event.preventDefault();event.stopPropagation();
            node.lookbookPrompt=String(node.lookbookStoryInput||'');node.lookbookStory=null;node.lookbookStoryInput='';node.lookbookStoryNotice='';
            const promptControl=root.querySelector('[data-lookbook-field="lookbookPrompt"]');
            if(promptControl)promptControl.value=node.lookbookPrompt;
            resetDerivedResearch(node);options.onChange?.(node,{render:true});
        });
        const settingsToggle=root.querySelector('[data-lookbook-settings-toggle]');
        settingsToggle?.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();node.lookbookGenerationExpanded=!node.lookbookGenerationExpanded;const section=root.querySelector('[data-lookbook-settings]');const content=root.querySelector('[data-lookbook-settings-content]');section?.classList.toggle('expanded',node.lookbookGenerationExpanded);if(content)content.hidden=!node.lookbookGenerationExpanded;settingsToggle.setAttribute('aria-expanded',String(node.lookbookGenerationExpanded));options.onChange?.(node,{render:false});});
        const handleAction=event=>{if(event.type !== 'click') return; const button=event.target.closest?.('[data-lookbook-choose],[data-lookbook-layout],[data-lookbook-reimagine],[data-lookbook-run]'); if(!button||!root.contains(button)) return; const now=Date.now(); if(now-Number(button.dataset.lookbookLastActionAt||0)<250) return; button.dataset.lookbookLastActionAt=String(now); event.preventDefault(); event.stopPropagation(); if(button.hasAttribute('data-lookbook-choose')) openPicker(node,{onChange:options.onChange}); else if(button.hasAttribute('data-lookbook-layout')) openLayoutPicker(node,{onChange:options.onChange}); else if(button.hasAttribute('data-lookbook-reimagine')){reimagine(node);options.onChange?.(node,{render:true});} else options.run?.(node);};
        const chooseButton=root.querySelector('[data-lookbook-choose]');
        const layoutButton=root.querySelector('[data-lookbook-layout]');
        const runButton=root.querySelector('[data-lookbook-run]');
        const reimagineButton=root.querySelector('[data-lookbook-reimagine]');
        [chooseButton,layoutButton,reimagineButton,runButton].filter(Boolean).forEach(button=>{ actionBindings.set(button,{node,options}); button.onclick=handleAction; });
        root.addEventListener('click',handleAction,true);
    }
    function mediaRefs(node){ return (node.generatedOutputs||[]).map((item,index)=>({url:outputUrl(item),name:`lookbook-${index+1}.png`,kind:'image'})).filter(item=>item.url); }
    const INPUT_PORTS=[
        {role:'lookbook-person',label:'人物',title:'连接人物、模特或人物身份参考图'},
        {role:'lookbook-product',label:'商品',title:'连接商品、服装、配饰或包装参考图'},
        {role:'lookbook-scene',label:'场景',title:'连接场景、空间或背景参考图'},
        {role:'lookbook-material',label:'材质',title:'连接面料、纹理、工艺或材质细节图'},
        {role:'lookbook-logo',label:'Logo',title:'连接 Logo、字标或品牌规范图'},
        {role:'lookbook-pose',label:'姿态',title:'连接人物姿态、动作或镜头机位参考图'},
        {role:'lookbook-layout',label:'版式',title:'连接广告版式、留白或构图参考图'},
    ];
    // 端口查询会在统一画布渲染所有节点时调用；非 Lookbook 节点必须返回空数组，
    // 否则会抢先进入通用多端口分支，覆盖三视图等节点自己的角色端口。
    window.CanvasLookbookNode={TYPE,isType:type=>type===TYPE,isGenerator:type=>type===TYPE,isMediaOutput:type=>type===TYPE,canOutput:type=>type===TYPE,inputPorts:type=>type===TYPE ? INPUT_PORTS.map(item=>({...item})) : [],title:type=>type===TYPE ? 'Lookbook 平面广告' : '',size:type=>type===TYPE ? ({w:430,h:0}) : null,normalize,createNode,bodyHtml,bind,mediaRefs,openPicker,sourceInstruction,reimagine,applyStoryResult,outputAspectRatio:layoutOutputAspectRatio};
})();
