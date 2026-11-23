/* AUPlus 创意工作流的本地适配：复用本软件账号、配置、任务与媒体。 */
(function(global){
    'use strict';
    const API='/api/ecommerce/creative';
    const ACTIVE=new Set(['planning','running','stopping']);
    const CATEGORIES={product:'产品主体',feature:'功能展示',detail:'材质细节',dimensions:'尺寸结构',interaction:'互动场景',accessory:'配件包装',spec:'参数说明',style:'风格参考'};
    const STATUS={draft:'待设计',ready:'方案就绪',planning:'正在构思',queued:'排队中',running:'生成中',stopping:'停止后续任务',succeeded:'已完成',completed:'本轮完成',partial:'部分完成',failed:'失败',interrupted:'已中断',cancelled:'已停止'};
    const PRESETS={main:'主副图 · 7 张',main_old:'主副图 7 张 + 老版 A+ 5 张',main_premium:'主副图 7 张 + 高级 A+ 5 张',old:'老版 A+ · 5 张',premium:'高级 A+ · 5 张',thd:'THD 无字无人 · 7 张',custom:'自定义图位',ultra_main:'极速主副图 · 8 张',ultra_old:'极速老版 A+ · 4 张',ultra_premium:'极速高级 A+ · 5 张'};
    const RATIOS=['1:1','4:3','3:4','16:9','21:9','9:16','3:2','2:3','4:5'];
    const slotRenderState=new WeakMap();
    const state={active:false,root:null,project:null,capabilities:null,account:'',loaded:false,dirty:false,busy:false,
        saveTimer:0,pollTimer:0,writeChain:Promise.resolve(),selected:new Set(),versions:new Map(),
        history:[],epoch:0,polling:false,loading:false,dockSelection:{},brandStyle:null,pendingUpload:null,
        uploadTarget:{category:'product',replaceId:''}};
    const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
    const uid=()=>global.crypto?.randomUUID?.() || `id_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const q=selector=>state.root?.querySelector(selector);
    const qa=selector=>Array.from(state.root?.querySelectorAll(selector)||[]);
    const projectBusy=()=>ACTIVE.has(state.project?.status);
    const pointer=()=>`studio_creative_v1:account:${state.account}`;
    const option=(value,label,selected)=>`<option value="${esc(value)}"${String(value)===String(selected)?' selected':''}>${esc(label)}</option>`;
    const options=(items,value)=>Object.entries(items).map(([key,label])=>option(key,label,value)).join('');
    const button=(action,label,extra='')=>`<button class="cd-button" type="button" data-cd-action="${action}" ${extra}>${label}</button>`;
    const field=(name,label,type='text',extra='')=>`<label class="cd-field"><span>${label}</span><${type==='textarea'?'textarea':'input'} data-brief="${name}" ${type==='textarea'?'':`type="${type}"`} ${extra}>${type==='textarea'?'</textarea>':''}</label>`;
    const selectField=(name,label,values)=>`<label class="cd-field"><span>${label}</span><select data-brief="${name}">${options(values)}</select></label>`;

    async function json(url,init={}){
        const response=await fetch(url,{...init,cache:'no-store'});
        const body=await response.json().catch(()=>({}));
        if(!response.ok){
            const detail=body.detail||body.message||`请求失败 (${response.status})`;
            throw new Error(Array.isArray(detail)?detail.map(item=>item.msg||String(item)).join('；'):String(detail));
        }
        return body;
    }
    const post=(url,body={},method='POST')=>json(url,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    function message(text='',error=false){
        const node=q('#cdMessage');if(!node)return;
        node.textContent=text;node.classList.toggle('error',error);node.hidden=!text||!error;
        if(text&&!error)global.EcommerceStudio?.showToast?.(text);
    }
    function blank(){return {brief:{mode:'fast',scope:'main_premium',name:'',description:'',requirements:'',market:'美国',language:'English',ethnicity:'跟随目标市场',density:'medium',scene:'original',category:'general',structure_notes:'',main:1,sub:6,aplus:5,aplus_type:'premium',text_depth:false,allocation:{A:2,B:2,C:2,D:1}},materials:[],route:{provider_id:'',model:'',resolution:'2k',quality:'auto'},slots:[],status:'draft'};}
    function remember(){
        if(!state.account||!state.project)return;
        try{localStorage.setItem(pointer(),JSON.stringify({id:state.project.id||'',dirty:state.dirty,project:state.dirty?state.project:null}));}catch(error){message('本地草稿空间不足，请点击保存项目。',true);}
    }
    function markDirty(){
        state.dirty=true;remember();
        q('#cdSaved').textContent='有未保存修改';
        clearTimeout(state.saveTimer);
        if(state.project?.id&&!projectBusy())state.saveTimer=setTimeout(()=>save().catch(error=>message(error.message,true)),900);
    }
    function draft(){return {revision:state.project.revision,brief:state.project.brief,materials:state.project.materials,route:state.project.route,
        slots:state.project.slots.map(slot=>({id:slot.id,title:slot.title,prompt:slot.prompt,requirement:slot.requirement,aspect_ratio:slot.aspect_ratio,material_ids:slot.material_ids||[]}))};}
    function save(){
        clearTimeout(state.saveTimer);
        state.writeChain=state.writeChain.catch(()=>{}).then(async()=>{
            if(!state.project)throw new Error('请先新建创意项目');
            if(projectBusy())return state.project;
            readForm();
            if(!state.dirty&&state.project.id)return state.project;
            const epoch=state.epoch;
            const body=draft();
            const serialized=JSON.stringify(body);
            const result=await post(`${API}/projects${state.project.id?'/'+encodeURIComponent(state.project.id):''}`,body,state.project.id?'PUT':'POST');
            if(epoch!==state.epoch)return result;
            const changed=JSON.stringify(draft())!==serialized;
            if(changed){
                // 保存往返期间继续输入时保留最新编辑，只推进服务端版本号。
                state.project.id=result.id;state.project.revision=result.revision;
                if(!state.project.slots.length)state.project.slots=result.slots;
            }else{state.project=result;state.dirty=false;}
            remember();q('#cdSaved').textContent=state.dirty?'有未保存修改':'已保存到当前账号';
            if(!state.selected.size)result.slots.filter(slot=>['main','sub','aplus'].includes(slot.kind)).forEach(slot=>state.selected.add(slot.id));
            if(!q('.cd-slot'))renderSlots();
            return result;
        });
        return state.writeChain;
    }
    async function action(work){
        if(state.busy)return;
        state.busy=true;renderBusy();message();
        try{await work();}catch(error){message(error.message,true);}
        finally{state.busy=false;renderBusy();}
    }
    function ensureRoot(){
        if(state.root)return;
        state.root=document.createElement('section');state.root.id='creativeDesignWorkspace';state.root.className='cd-root';state.root.hidden=true;
        state.root.setAttribute('aria-label','创意设计工作台');
        state.root.innerHTML=`
            <div id="cdMessage" class="cd-message" role="status" aria-live="polite" hidden></div>
            <div class="cd-layout">
                <aside class="cd-brief"><fieldset id="cdBriefFields">
                    <div class="cd-section-title"><h2>设计简报</h2><small>01 / BRIEF</small></div>
                    <div class="cd-mode" role="group" aria-label="生成模式">
                        <button type="button" data-cd-mode="ultra">极速<small>直接生成</small></button>
                        <button type="button" data-cd-mode="fast">快速<small>信息与排版</small></button>
                        <button type="button" data-cd-mode="master">大师<small>光影与叙事</small></button></div>
                    ${field('name','产品名称','text','maxlength="500" placeholder="例如：便携式手冲咖啡壶"')}
                    ${field('description','核心卖点','textarea','maxlength="6000" placeholder="写出真实材质、功能与使用场景；可提供准确参数"')}
                    ${field('requirements','必须保留 / 禁止事项','textarea','maxlength="6000" placeholder="例如保留包装文字，不出现人物，不虚构认证"')}
                    ${selectField('scope','输出方案',PRESETS)}
                    <div id="cdCustomCounts" hidden><div class="cd-row three">${field('main','主图','number','min="0" max="1"')}${field('sub','辅图','number','min="0" max="6"')}${field('aplus','A+','number','min="0" max="7"')}</div>${selectField('aplus_type','A+ 版式',{premium:'高级 A+ · 21:9',old:'老版 A+ · 16:9'})}</div>
                    <div class="cd-row">${selectField('market','目标市场',{'美国':'美国','加拿大':'加拿大','墨西哥':'墨西哥','英国':'英国','德国':'德国','法国':'法国','意大利':'意大利','西班牙':'西班牙','日本':'日本','韩国':'韩国','中国大陆':'中国大陆','港澳台':'港澳台','中东':'中东','全球':'全球'})}${selectField('language','图中文字',{English:'English','简体中文':'简体中文','繁體中文':'繁體中文',Deutsch:'Deutsch','Français':'Français',Español:'Español',Italiano:'Italiano','日本語':'日本語','한국어':'한국어',Arabic:'Arabic'})}</div>
                    <div class="cd-row">${selectField('density','信息密度',{low:'低 · 摄影留白',medium:'中 · 清晰层级',high:'高 · 信息密集'})}${selectField('scene','场景化程度',{original:'自然平衡',low:'少量场景',medium:'适度场景',high:'场景优先'})}</div>
                    ${selectField('ethnicity','人物参考',{'跟随目标市场':'跟随目标市场','欧美白人':'欧美白人','非裔':'非裔','拉丁裔':'拉丁裔','东亚':'东亚','东南亚':'东南亚','南亚':'南亚','中东':'中东','多元混合':'多元混合'})}
                    <label class="cd-check"><input type="checkbox" data-brief="text_depth">文字与产品前后穿插</label>
                    ${selectField('category','产品类型',{general:'通用商品',supplement:'保健品 / 瓶装补剂',structural:'结构件 / 家具 / 支架'})}
                    <div id="cdCategoryDetails" hidden>${field('structure_notes','结构或标签事实说明','textarea','placeholder="只写可确认的结构、零件、成分或包装事实"')}
                    <p class="cd-muted">专项主副图配额 · 总数应与主副图张数一致</p><div class="cd-row">${field('allocA','主体 / 包装','number','min="0" max="7"')}${field('allocB','卖点 / 功能','number','min="0" max="7"')}${field('allocC','使用 / 结构','number','min="0" max="7"')}${field('allocD','细节 / 配件','number','min="0" max="7"')}</div></div>
                    <hr class="cd-divider"><div class="cd-section-title"><h2>生成设置</h2><small>使用已配置 API</small></div>
                    <label class="cd-field"><span>图片平台</span><select id="cdProvider"></select></label>
                    <label class="cd-field"><span>图片模型</span><select id="cdModel"></select></label>
                    <div class="cd-row"><label class="cd-field"><span>分辨率</span><select data-route="resolution">${options({auto:'智能推荐','1k':'1K','2k':'2K','4k':'4K'})}</select></label><label class="cd-field"><span>质量</span><select data-route="quality">${options({auto:'智能推荐',low:'低',medium:'中',high:'高'})}</select></label></div>
                    <p id="cdAssistantRoute" class="cd-muted"></p>
                </fieldset></aside>
                <section class="cd-main" aria-label="套图设计">
                    <div id="cdDesignPane" class="cd-tab-pane"><div class="cd-workspace-toolbar" role="group" aria-label="创意设计操作栏"><p id="cdPlanSummary">先填写简报，上传产品参考。</p><div class="cd-actions cd-selection-actions" title="可逐图修改设计指令与参考绑定">${button('select-all','全选')}${button('select-none','取消选择')}${button('retry','重试失败图位')}${button('mobile-selected','所选作品转手机版')}</div>${button('strategy','设计策略','id="cdStrategyBox" hidden')}<span class="cd-toolbar-divider" aria-hidden="true"></span><div class="cd-actions cd-project-actions">${button('new','＋ 新建')}${button('history','项目历史')}${button('import','导入项目')}${button('save','保存项目')}${button('plan','一键构思')}${button('template','基础方案')}</div></div>
                        <div id="cdSlots" class="cd-grid"></div>
                    </div>
                    <div class="cd-bottom">
                        <section id="cdReferenceDock" class="cd-reference-dock" aria-label="底部参考图上传面板"><fieldset id="cdDockFields">
                            <div class="cd-section-title"><h2>参考图</h2><div class="cd-actions"><small id="cdDockCount">0 / 8</small>${button('dock-upload','上传图片')}${button('dock-library','素材库')}</div></div>
                            <div id="cdDockSlots" class="cd-reference-slots" aria-label="参考图槽位"></div>
                        </fieldset></section>
                        <footer class="cd-footer"><div><div id="cdBrandStyle" class="platform-style-row" hidden></div><small id="cdSaved">草稿仅保存在本机</small><br><small id="cdProgress"></small></div><div class="cd-actions">${button('feedback','评价')}${button('export-json','项目 JSON')}${button('export','整套下载')}${button('stop','停止后续')}${button('generate','生成所选图位')}</div></footer>
                    </div>
                </section>
            </div><input id="cdUpload" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden><input id="cdImport" type="file" accept="application/json,.json" hidden>`;
        global.CreativeWorkspace.adopt(state.root);
        document.getElementById('ecommercePage').appendChild(state.root);
        global.PlatformStylePicker?.mount(q('#cdBrandStyle'),state.brandStyle,value=>{state.brandStyle=value;});
        q('[data-cd-action=generate]').classList.add('primary');q('[data-cd-action=stop]').hidden=true;
        state.root.addEventListener('click',handleClick);
        state.root.addEventListener('input',handleInput);
        state.root.addEventListener('change',handleChange);
        q('.cd-workspace-toolbar').addEventListener('wheel',event=>{const bar=event.currentTarget;if(!event.ctrlKey&&bar.scrollWidth>bar.clientWidth&&Math.abs(event.deltaY)>Math.abs(event.deltaX)){bar.scrollLeft+=event.deltaY;event.preventDefault();}},{passive:false});
        state.root.addEventListener('keydown',event=>{const picture=event.target.closest('[data-cd-preview-slot]');if(picture&&(event.key==='Enter'||event.key===' ')){event.preventDefault();openPreview('',picture.dataset.cdPreviewSlot,picture);}});
        q('#cdUpload').addEventListener('change',event=>{const files=Array.from(event.target.files),target=state.uploadTarget;event.target.value='';event.target.multiple=true;state.uploadTarget={category:'product',replaceId:''};action(()=>upload(files,target.category,target.replaceId));});
        const dock=q('#cdReferenceDock');
        dock.addEventListener('dragover',event=>{event.preventDefault();if(!projectBusy()&&!state.busy)dock.classList.add('dragover');});
        dock.addEventListener('dragleave',event=>{if(!dock.contains(event.relatedTarget))dock.classList.remove('dragover');});
        dock.addEventListener('drop',event=>{event.preventDefault();dock.classList.remove('dragover');const target=dockTarget(event.target);action(()=>upload(event.dataTransfer.files,target.category,target.replaceId));});
        q('#cdImport').addEventListener('change',event=>{const file=event.target.files[0];event.target.value='';if(file)action(()=>importProject(file));});
        state.root.addEventListener('paste',event=>{if(projectBusy()||document.querySelector('dialog[open]'))return;const files=Array.from(event.clipboardData?.files||[]).filter(file=>file.type.startsWith('image/'));if(files.length){event.preventDefault();action(()=>upload(files));}});
        global.addEventListener('pagehide',remember);
        document.addEventListener('keydown',event=>{
            if(!state.active||document.querySelector('dialog[open]')||!(event.ctrlKey||event.metaKey)||event.key!=='Enter')return;
            event.preventDefault();event.stopImmediatePropagation();action(()=>generate());
        },true);
    }
    function readForm(){
        if(!state.project)return;
        qa('[data-brief]').forEach(node=>{
            const name=node.dataset.brief;
            const value=node.type==='checkbox'?node.checked:node.type==='number'?Number(node.value):node.value;
            if(name.startsWith('alloc')){state.project.brief.allocation||={};state.project.brief.allocation[name.slice(-1)]=value;}
            else state.project.brief[name]=value;
        });
        state.project.route={provider_id:q('#cdProvider').value,model:q('#cdModel').value,
            resolution:q('[data-route=resolution]').value,quality:q('[data-route=quality]').value};
    }
    function renderForm(){
        const brief=state.project.brief;
        const choices=Object.fromEntries(Object.entries(PRESETS).filter(([key])=>brief.mode==='ultra'?key.startsWith('ultra_'):!key.startsWith('ultra_')));
        q('[data-brief=scope]').innerHTML=options(choices,brief.scope);
        qa('[data-brief]').forEach(node=>{
            const name=node.dataset.brief;
            const value=name.startsWith('alloc')?brief.allocation?.[name.slice(-1)]:brief[name];
            if(node.type==='checkbox')node.checked=Boolean(value);else node.value=value??'';
        });
        qa('[data-cd-mode]').forEach(node=>node.classList.toggle('active',node.dataset.cdMode===brief.mode));
        q('#cdCustomCounts').hidden=brief.scope!=='custom';q('#cdCategoryDetails').hidden=brief.category==='general';
        renderProviders();renderReferenceDock();renderSlots();renderBusy();
    }
    function renderProviders(){
        const providers=state.capabilities?.providers||[];
        const route=state.project.route;
        const fallback=state.capabilities?.routes?.standard||{};
        if(!route.provider_id)route.provider_id=fallback.provider_id||providers[0]?.id||'';
        q('#cdProvider').innerHTML=providers.length?providers.map(item=>option(item.id,item.name||item.id,route.provider_id)).join(''):option('','请先配置图片 API');
        const models=(state.capabilities?.models||[]).filter(item=>item.provider_id===route.provider_id);
        if(!route.model)route.model=models.find(item=>item.model===fallback.model)?.model||models[0]?.model||'';
        if(route.provider_id&&!providers.some(item=>item.id===route.provider_id))q('#cdProvider').insertAdjacentHTML('afterbegin',option(route.provider_id,'原平台已不可用，请重新选择',route.provider_id));
        q('#cdModel').innerHTML=models.map(item=>option(item.model,item.name||item.model,route.model)).join('')||option('','没有可用图片模型');
        if(route.model&&!models.some(item=>item.model===route.model))q('#cdModel').insertAdjacentHTML('afterbegin',option(route.model,'原模型已不可用，请重新选择',route.model));
        qa('[data-route]').forEach(node=>node.value=route[node.dataset.route]||'auto');
        const vision=state.capabilities?.vision_analysis;
        q('#cdAssistantRoute').textContent=vision?.enabled?`构思助手：${vision.route?.provider_name||vision.route?.provider_id} / ${vision.route?.model}`:'未配置构思助手，可使用基础方案；图片生成使用上方所选平台。';
    }
    function referenceThumbnail(url){
        const platformPreview=global.StudioRuntime?.imagePreviewUrl?.(url);
        if(platformPreview)return platformPreview;
        return /^\/(assets|output)\//.test(url)?`/api/media-preview?w=384&url=${encodeURIComponent(url)}`:url;
    }
    function renderReferenceDock(){
        const materials=state.project.materials;
        setText(q('#cdDockCount'),`${materials.length} / 8`);
        q('#cdDockSlots').innerHTML=Object.entries(CATEGORIES).map(([category,label])=>{
            const items=materials.filter(item=>item.category===category);
            const item=items.find(entry=>entry.id===state.dockSelection[category])||items[0];
            const pending=state.pendingUpload?.category===category?state.pendingUpload:null;
            const uploadPreview=pending?`<span class="ec-upload-image-trigger cd-reference-preview" aria-busy="true"><img src="${esc(pending.url)}" alt="${esc(pending.name)}" decoding="async"></span><span class="cd-reference-index">上传中</span>`:'';
            return `<article class="cd-reference-slot${item?'':' cd-reference-add'}" data-dock-preset="${category}"${item?` data-dock-id="${esc(item.id)}"`:''} aria-label="${label}参考图槽位">
                <div class="ec-upload-slot cd-reference-upload">${uploadPreview||(item?`<button type="button" class="ec-upload-image-trigger cd-reference-preview" data-cd-preview="${esc(item.url)}" title="${esc(item.name)}"><img src="${esc(referenceThumbnail(item.url))}" alt="${esc(item.name)}" decoding="async"></button><span class="cd-reference-index">${items.length} 张</span><button type="button" class="cd-reference-remove" data-cd-action="remove-material" data-id="${esc(item.id)}" aria-label="移除${label}当前图片">×</button><div class="cd-reference-actions">${button('dock-replace','替换')}${button('dock-library','素材库')}</div>`:`<button type="button" class="ec-upload-empty cd-reference-empty" data-cd-action="dock-upload" data-dock-add aria-label="上传${label}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M5 20h14"/></svg><b>点击上传</b><small>或拖入图片</small></button><div class="cd-reference-actions">${button('dock-library','素材库','data-dock-add')}</div>`)}</div>
                <div class="cd-reference-label">${item?`<button type="button" class="cd-reference-type cd-reference-category" data-cd-action="dock-category" data-id="${esc(item.id)}" title="更改当前图片用途">${label}</button>`:`<span class="cd-reference-type">${label}</span>`}${items.length>1?`<select data-dock-material="${category}" aria-label="选择${label}图片">${items.map((entry,index)=>option(entry.id,`${index+1}/${items.length} · ${entry.name}`,item.id)).join('')}</select>`:''}</div>
            </article>`;
        }).join('');
        renderBusy();
    }
    function dockTarget(element){
        const id=element.closest('[data-dock-id]')?.dataset.dockId;
        const material=state.project.materials.find(item=>item.id===id);
        const preset=element.closest('[data-dock-preset]')?.dataset.dockPreset;
        return {category:preset||material?.category||'product',replaceId:material?.id||''};
    }
    function chooseUpload(category='product',replaceId=''){
        state.uploadTarget={category,replaceId};q('#cdUpload').multiple=!replaceId;q('#cdUpload').click();
    }
    function openMaterialCategory(id){
        const material=state.project.materials.find(item=>item.id===id);if(!material)return;
        const projectId=state.project.id;
        const node=dialog('更改参考图用途','cd-category-dialog');
        node.querySelector('[data-content]').innerHTML=`<p class="cd-muted">${esc(material.name)}</p><label class="cd-field"><span>参考用途</span><select data-material-category="${esc(id)}">${options(CATEGORIES,material.category)}</select></label><div class="cd-actions">${button('apply-category','应用')}</div>`;
        node.querySelector('[data-cd-action=apply-category]').addEventListener('click',()=>{
            const current=state.project.materials.find(item=>item.id===id);
            if(state.project.id!==projectId||!current||projectBusy()){node.close();return;}
            const category=node.querySelector('[data-material-category]').value;
            current.category=category;state.dockSelection[category]=id;
            renderReferenceDock();renderSlots();markDirty();node.close();
        });
    }
    function versionFor(slot){return slot.versions?.[Math.min(state.versions.get(slot.id)??((slot.versions?.length||1)-1),(slot.versions?.length||1)-1)];}
    function slotHtml(slot,index){
        const version=versionFor(slot);
        const busy=['queued','running'].includes(slot.status);
        return `<article class="cd-slot" data-slot="${esc(slot.id)}"><header class="cd-slot-head"><label><input type="checkbox" data-slot-selected="${esc(slot.id)}"${state.selected.has(slot.id)?' checked':''}><b>${String(index+1).padStart(2,'0')} · ${esc(slot.title)}</b></label><span class="cd-badge ${esc(slot.status)}">${esc(STATUS[slot.status]||slot.status)} · ${esc(slot.aspect_ratio)}</span></header>
            <div class="cd-slot-image">${version?`<img src="${esc(version.url)}" alt="${esc(slot.title)}" loading="lazy" tabindex="0" role="button" aria-label="全屏查看 ${esc(slot.title)}" data-cd-preview-slot="${esc(slot.id)}">`:`<div class="cd-slot-empty"><strong>${slot.kind==='aplus'?'A+':slot.kind==='mobile'?'4:3':slot.kind==='edit'?'↗':'◇'}</strong>${busy?'已提交，等待真实结果':'审阅设计指令后生成'}</div>`}${busy?'<div class="cd-slot-progress">云端处理中 · 完成后自动保存</div>':''}</div>
            <div class="cd-slot-body"><p class="cd-error"${slot.error?'':' hidden'}>${esc(slot.error)}</p>
            <div class="cd-actions">${button('slot-generate',version?'重绘':'生成',`data-id="${esc(slot.id)}"`)}${button('slot-mobile','手机版',`data-id="${esc(slot.id)}"${version?'':' hidden'}`)}${button('slot-download','下载',`data-id="${esc(slot.id)}"${version?'':' hidden'}`)}</div>
            <label class="cd-field cd-slot-version"${slot.versions?.length?'':' hidden'}><span>版本</span><select data-slot-version="${esc(slot.id)}">${(slot.versions||[]).map((item,i)=>option(i,`版本 ${i+1} · ${new Date(item.created_at*1000).toLocaleTimeString()}`,state.versions.get(slot.id)??slot.versions.length-1)).join('')}</select></label>
            <details${slot._open?' open':''}><summary>设计指令 / 单图要求 / 参考绑定</summary><label class="cd-field"><span>图位名称</span><input data-slot-field="title" data-id="${esc(slot.id)}" value="${esc(slot.title)}" maxlength="120"></label>
            <label class="cd-field"><span>画幅</span><select data-slot-field="aspect_ratio" data-id="${esc(slot.id)}">${RATIOS.map(r=>option(r,r,slot.aspect_ratio)).join('')}</select></label>
            <label class="cd-field"><span>完整设计指令</span><textarea data-slot-field="prompt" data-id="${esc(slot.id)}" maxlength="12000">${esc(slot.prompt)}</textarea></label>
            <label class="cd-field"><span>单图硬约束</span><textarea data-slot-field="requirement" data-id="${esc(slot.id)}" maxlength="4000" placeholder="此图独有的文案、构图或细节要求">${esc(slot.requirement)}</textarea></label>
            <p class="cd-muted">逐图参考 · 不勾选则使用全部素材</p><div class="cd-bindings">${state.project.materials.map(item=>`<label><input type="checkbox" data-slot-ref="${esc(slot.id)}" value="${esc(item.id)}"${slot.material_ids?.includes(item.id)?' checked':''}><span>${esc(CATEGORIES[item.category])} · ${esc(item.name)}</span></label>`).join('')}</div></details></div></article>`;
    }
    function setText(node,value){if(node.textContent!==value)node.textContent=value;}
    function setHidden(node,value){if(node.hidden!==value)node.hidden=value;}
    function setDisabled(node,value){if(node.disabled!==value)node.disabled=value;}
    function updateSlot(node,slot,index){
        const version=versionFor(slot),busy=['queued','running'].includes(slot.status);
        const cache=slotRenderState.get(node)||{};
        setText(node.querySelector('.cd-slot-head b'),`${String(index+1).padStart(2,'0')} · ${slot.title}`);
        const selected=node.querySelector('[data-slot-selected]');
        if(selected.checked!==state.selected.has(slot.id))selected.checked=state.selected.has(slot.id);
        const badge=node.querySelector('.cd-badge'),badgeClass=`cd-badge ${slot.status}`;
        if(badge.className!==badgeClass)badge.className=badgeClass;
        setText(badge,`${STATUS[slot.status]||slot.status} · ${slot.aspect_ratio}`);
        const stage=node.querySelector('.cd-slot-image');
        let picture=stage.querySelector('img'),empty=stage.querySelector('.cd-slot-empty');
        if(version){
            if(!picture){picture=document.createElement('img');picture.loading='lazy';picture.dataset.cdPreviewSlot=slot.id;picture.tabIndex=0;picture.setAttribute('role','button');stage.prepend(picture);}
            // 相同 URL 不重复赋值，保留已解码图片及浏览器正在加载的请求。
            if(picture.getAttribute('src')!==version.url)picture.setAttribute('src',version.url);
            if(picture.alt!==slot.title)picture.alt=slot.title;
            const label=`全屏查看 ${slot.title}`;if(picture.getAttribute('aria-label')!==label)picture.setAttribute('aria-label',label);
            empty?.remove();
        }else{
            picture?.remove();
            if(!empty){empty=document.createElement('div');empty.className='cd-slot-empty';empty.innerHTML='<strong></strong><span></span>';stage.prepend(empty);}
            // 首次创建的占位文案也规范为独立文本节点，后续仅更新文案。
            if(!empty.querySelector('span')){const label=document.createElement('span');Array.from(empty.childNodes).filter(child=>child.nodeType===Node.TEXT_NODE).forEach(child=>child.remove());empty.appendChild(label);}
            setText(empty.querySelector('strong'),slot.kind==='aplus'?'A+':slot.kind==='mobile'?'4:3':slot.kind==='edit'?'↗':'◇');
            setText(empty.querySelector('span'),busy?'已提交，等待真实结果':'审阅设计指令后生成');
        }
        let progress=stage.querySelector('.cd-slot-progress');
        if(busy&&!progress){progress=document.createElement('div');progress.className='cd-slot-progress';progress.textContent='云端处理中 · 完成后自动保存';stage.appendChild(progress);}
        if(!busy)progress?.remove();
        const error=node.querySelector('.cd-error');setText(error,slot.error||'');setHidden(error,!slot.error);
        setText(node.querySelector('[data-cd-action=slot-generate]'),version?'重绘':'生成');
        ['slot-mobile','slot-download'].forEach(action=>setHidden(node.querySelector(`[data-cd-action=${action}]`),!version));
        const versions=slot.versions||[],versionSelect=node.querySelector('[data-slot-version]');
        const versionSignature=JSON.stringify(versions.map(item=>[item.id,item.created_at]));
        if(cache.versionSignature!==versionSignature){versionSelect.innerHTML=versions.map((item,i)=>option(i,`版本 ${i+1} · ${new Date(item.created_at*1000).toLocaleTimeString()}`)).join('');cache.versionSignature=versionSignature;}
        const currentVersion=String(Math.min(state.versions.get(slot.id)??(versions.length-1),versions.length-1));
        if(versions.length&&versionSelect.value!==currentVersion)versionSelect.value=currentVersion;
        setHidden(node.querySelector('.cd-slot-version'),!versions.length);
        node.querySelectorAll('[data-slot-field]').forEach(input=>{
            const value=String(slot[input.dataset.slotField]||'');
            if(input.value!==value)input.value=value;
        });
        const bindingsSignature=JSON.stringify([state.project.materials.map(item=>[item.id,item.name,item.category]),slot.material_ids||[]]);
        if(cache.bindingsSignature!==bindingsSignature){
            node.querySelector('.cd-bindings').innerHTML=state.project.materials.map(item=>`<label><input type="checkbox" data-slot-ref="${esc(slot.id)}" value="${esc(item.id)}"${slot.material_ids?.includes(item.id)?' checked':''}><span>${esc(CATEGORIES[item.category])} · ${esc(item.name)}</span></label>`).join('');
            cache.bindingsSignature=bindingsSignature;
        }
        slotRenderState.set(node,cache);
    }
    function renderSlots(){
        if(!state.project)return;
        const slots=state.project.slots;
        const grid=q('#cdSlots'),projectId=state.project.id||'';
        if(grid.dataset.projectId!==projectId){grid.replaceChildren();grid.dataset.projectId=projectId;}
        const existing=new Map(Array.from(grid.children).filter(node=>node.matches('.cd-slot')).map(node=>[node.dataset.slot,node]));
        if(slots.length){
            grid.querySelector('.cd-empty')?.remove();
            let anchor=grid.firstElementChild;
            slots.forEach((slot,index)=>{
                let node=existing.get(slot.id);
                if(!node){const template=document.createElement('template');template.innerHTML=slotHtml(slot,index);node=template.content.firstElementChild;}
                existing.delete(slot.id);
                if(node!==anchor)grid.insertBefore(node,anchor);
                anchor=node.nextElementSibling;
                updateSlot(node,slot,index);
            });
            existing.forEach(node=>node.remove());
        }else if(!grid.querySelector('.cd-empty')){
            grid.innerHTML='<div class="cd-empty">让商品成为一套完整的视觉作品。<br>填好左侧简报，点击「一键构思」开始。</div>';
        }
        setHidden(q('#cdStrategyBox'),!state.project.strategy);
        const main=slots.filter(slot=>!['edit','mobile'].includes(slot.kind));
        setText(q('#cdPlanSummary'),main.length?`${state.project.plan_source==='assistant'?'AI 构思':state.project.plan_source==='template'?'基础方案':'待构思'} · ${main.length} 个图位 · 已选 ${state.selected.size} 张`:'先填写简报，上传产品参考。');
        setText(q('#cdProgress'),`${STATUS[state.project.status]||'草稿'} · ${slots.filter(slot=>slot.versions?.length).length}/${slots.length} 个图位有结果`);
        setText(q('#cdSaved'),state.dirty?'有未保存修改':state.project.id?'已保存到当前账号':'草稿仅保存在本机');
        renderBusy();
    }
    function renderBusy(){
        if(!state.root)return;
        const working=projectBusy(),disabled=state.busy||working||state.loading;
        setDisabled(q('#cdBriefFields'),disabled);
        setDisabled(q('#cdDockFields'),disabled);
        qa('[data-cd-action]').forEach(node=>{
            const action=node.dataset.cdAction;
            setDisabled(node,disabled&&!['stop','history','slot-download','export-json','strategy'].includes(action));
        });
        qa('[data-dock-add]').forEach(node=>setDisabled(node,disabled||state.project?.materials.length>=8));
        qa('[data-slot-field],[data-slot-ref]').forEach(node=>setDisabled(node,disabled));
        setHidden(q('[data-cd-action=stop]'),!working);
        setDisabled(q('[data-cd-action=stop]'),state.project?.status==='stopping');
        setText(q('[data-cd-action=generate]'),state.project?.brief?.mode==='ultra'?'直接生成所选图位':'生成所选图位');
        const ariaBusy=disabled?'true':'false';
        if(state.root.getAttribute('aria-busy')!==ariaBusy)state.root.setAttribute('aria-busy',ariaBusy);
    }
    function handleInput(event){
        const node=event.target;
        if(node.matches('[data-brief],[data-route]')){readForm();markDirty();}
        if(node.dataset.slotField){const slot=state.project.slots.find(item=>item.id===node.dataset.id);if(slot){slot[node.dataset.slotField]=node.value;markDirty();}}
    }
    function handleChange(event){
        const node=event.target;
        if(node.matches('[data-brief=scope],[data-brief=category]')){
            q('#cdCustomCounts').hidden=q('[data-brief=scope]').value!=='custom';q('#cdCategoryDetails').hidden=q('[data-brief=category]').value==='general';
            message('简报与输出范围已修改。请重新构思或使用基础方案更新图位。');
        }
        if(node.dataset.brief==='market'){
            const languages={'美国':'English','加拿大':'English','墨西哥':'Español','英国':'English','德国':'Deutsch','法国':'Français','意大利':'Italiano','西班牙':'Español','日本':'日本語','韩国':'한국어','中国大陆':'简体中文','港澳台':'繁體中文','中东':'Arabic','全球':'English'};
            q('[data-brief=language]').value=languages[node.value]||'English';readForm();markDirty();
        }
        if(node.id==='cdProvider'){state.project.route.provider_id=node.value;state.project.route.model='';renderProviders();markDirty();}
        if(node.id==='cdModel'){state.project.route.model=node.value;markDirty();}
        if(node.dataset.dockMaterial){state.dockSelection[node.dataset.dockMaterial]=node.value;renderReferenceDock();}
        if(node.dataset.slotSelected){node.checked?state.selected.add(node.dataset.slotSelected):state.selected.delete(node.dataset.slotSelected);q('#cdPlanSummary').textContent=`${state.project.slots.filter(slot=>!['edit','mobile'].includes(slot.kind)).length} 个图位 · 已选 ${state.selected.size} 张`;}
        if(node.dataset.slotVersion){state.versions.set(node.dataset.slotVersion,Number(node.value));renderSlots();}
        if(node.dataset.slotRef){const slot=state.project.slots.find(item=>item.id===node.dataset.slotRef);if(slot){slot.material_ids=qa(`[data-slot-ref="${CSS.escape(slot.id)}"]:checked`).map(item=>item.value);markDirty();}}
    }
    function handleClick(event){
        const mode=event.target.closest('[data-cd-mode]');
        if(mode&&!projectBusy()&&!state.busy){
            readForm();state.project.brief.mode=mode.dataset.cdMode;
            if(mode.dataset.cdMode==='ultra'&&!state.project.brief.scope.startsWith('ultra'))state.project.brief.scope='ultra_main';
            if(mode.dataset.cdMode!=='ultra'&&state.project.brief.scope.startsWith('ultra'))state.project.brief.scope='main_premium';
            renderForm();markDirty();return;
        }
        const preview=event.target.closest('[data-cd-preview],[data-cd-preview-slot]');
        if(preview){openPreview(preview.dataset.cdPreview,preview.dataset.cdPreviewSlot,preview);return;}
        const target=event.target.closest('[data-cd-action]');if(!target||target.disabled)return;
        const identity=target.dataset.id;const slot=state.project?.slots.find(item=>item.id===identity);
        const actions={
            new:async()=>{if(state.project?.id||state.dirty)await save();state.project=blank();state.dirty=false;state.selected.clear();state.versions.clear();renderForm();remember();message();},
            save:async()=>{await save();message('项目已保存');},
            strategy:()=>{const node=dialog('整套设计策略'),content=document.createElement('div');content.className='cd-strategy';content.textContent=state.project.strategy||'尚未生成设计策略';node.querySelector('[data-content]').appendChild(content);},
            upload:()=>chooseUpload(),
            'dock-upload':()=>chooseUpload(dockTarget(target).category),
            'dock-replace':()=>{const context=dockTarget(target);chooseUpload(context.category,context.replaceId);},
            'dock-category':()=>openMaterialCategory(identity),
            'dock-library':()=>openLibrary(dockTarget(target)),
            import:()=>q('#cdImport').click(),history:showHistory,library:openLibrary,
            'remove-material':()=>{state.project.materials=state.project.materials.filter(item=>item.id!==identity);state.project.slots.forEach(item=>item.material_ids=(item.material_ids||[]).filter(id=>id!==identity));renderReferenceDock();renderSlots();markDirty();},
            plan:()=>plan(false),template:()=>plan(true),generate:()=>generate(),retry:()=>generate(state.project.slots.filter(item=>['failed','interrupted','cancelled'].includes(item.status)).map(item=>item.id)),
            'select-all':()=>{state.project.slots.filter(item=>!['edit','mobile'].includes(item.kind)).forEach(item=>state.selected.add(item.id));renderSlots();},'select-none':()=>{state.selected.clear();renderSlots();},
            'slot-generate':()=>generate([identity]),
            'slot-mobile':()=>mobile(slot),'slot-download':()=>downloadSlot(slot),
            'mobile-selected':()=>batchMobile(),
            stop:async()=>{if(state.project?.id){state.project=await post(`${API}/projects/${state.project.id}/stop`);renderBusy();message('已停止后续提交，已发出的任务会继续完成并保存结果。');schedulePoll();}},
            export:exportZip,'export-json':()=>downloadJson(),feedback:openFeedback,
        };
        if(actions[target.dataset.cdAction])action(actions[target.dataset.cdAction]);
    }
    async function load(){
        if(state.loading)return;state.loading=true;renderBusy();
        try{
            const epoch=state.epoch;
            state.account=await (global.StudioPageState?.ready?.()||Promise.resolve(''));
            if(!state.account)throw new Error('请先登录账号后再使用创意设计');
            const cap=await json(`${API}/capabilities`);
            if(epoch!==state.epoch)return;
            state.capabilities=cap;
            const cached=JSON.parse(localStorage.getItem(pointer())||'null');
            if(cached?.id){
                try{
                    const project=await json(`${API}/projects/${encodeURIComponent(cached.id)}`);
                    state.project=project;
                    if(cached.dirty&&cached.project){
                        if(cached.project.revision===project.revision){state.project=cached.project;state.dirty=true;}
                        else message('发现旧草稿与服务器版本不同，已加载服务器版本；旧草稿仍保留在本机。',true);
                    }
                }catch(error){state.project=cached.project||blank();message(`未能恢复原项目：${error.message}`,true);}
            }else{state.project=cached?.project||blank();state.dirty=Boolean(cached?.dirty);}
            state.project.slots.filter(slot=>!['edit','mobile'].includes(slot.kind)).forEach(slot=>state.selected.add(slot.id));
            state.loaded=true;renderForm();schedulePoll();
        }catch(error){message(`${error.message}。可重新进入本标签重试。`,true);}
        finally{state.loading=false;renderBusy();}
    }
    function setActive(active){
        ensureRoot();state.active=active;state.root.hidden=!active;
        if(active&&!state.loaded)void load();
        if(active&&state.loaded)schedulePoll();
        if(!active){clearTimeout(state.pollTimer);remember();}
    }
    function schedulePoll(){clearTimeout(state.pollTimer);if(state.active&&projectBusy())state.pollTimer=setTimeout(poll,1800);}
    async function poll(){
        if(state.polling||!state.project?.id)return;
        state.polling=true;
        try{
            const identity=state.project.id,epoch=state.epoch;
            const project=await json(`${API}/projects/${encodeURIComponent(identity)}`);
            if(epoch!==state.epoch||state.project?.id!==identity)return;
            if(!state.dirty){
                const wasPlanning=state.project.status==='planning';state.project=project;
                if(wasPlanning&&project.status==='ready')project.slots.filter(slot=>!['edit','mobile'].includes(slot.kind)).forEach(slot=>state.selected.add(slot.id));
                renderSlots();remember();
            }
            if(project.error)message(project.error,true);
        }catch(error){message(`暂时未能读取任务状态：${error.message}。不会自动重复提交。`,true);}
        finally{state.polling=false;schedulePoll();}
    }
    async function plan(templateOnly){
        readForm();
        if(!validatePlanInputs(templateOnly))return;
        await save();
        const previous=state.project.slots.some(slot=>slot.versions?.length);
        if(previous&&!confirm('重新规划会替换当前图位的设计指令，已有同编号图片保留在历史版本中。继续？'))return;
        state.project=await post(`${API}/projects/${state.project.id}/plan`,{
            template_only:templateOnly,style:global.PlatformStylePicker?.ref(state.brandStyle),
        });
        state.selected.clear();renderSlots();message(templateOnly?'正在建立基础方案…':'助手正在分析素材并构思整套方案…');schedulePoll();
    }
    function validatePlanInputs(templateOnly){
        const brief=state.project?.brief||{};
        const materials=state.project?.materials||[];
        const missing=[];
        if(!String(brief.name||'').trim())missing.push('填写产品名称');
        if(!String(brief.description||'').trim())missing.push('填写核心卖点');
        const hasProduct=materials.some(item=>item.category==='product'&&item.url);
        const needsInfo=!String(brief.name||'').trim()||!String(brief.description||'').trim();
        if(!hasProduct)missing.push(materials.length?'添加产品主体图，或将对应素材分类为“产品主体”':'上传至少一张产品主体图');
        if(!missing.length)return true;
        const node=dialog('请先补齐产品信息与素材','cd-required-dialog');
        node.querySelector('[data-content]').innerHTML=`<p class="cd-required-intro">开始${templateOnly?'基础方案':'一键构思'}前，请先完成：</p><ul class="cd-required-list">${missing.map(item=>`<li>${esc(item)}</li>`).join('')}</ul><div class="cd-actions">${needsInfo?button('required-info','填写产品信息'):''}${!hasProduct?button('required-upload','上传产品主体图')+(materials.length?button('required-materials','检查参考素材'):''):''}</div>`;
        const focus=selector=>{node.close();const target=q(selector);target?.scrollIntoView({block:'center'});target?.focus();};
        node.querySelector('[data-cd-action=required-info]')?.addEventListener('click',()=>focus(!String(brief.name||'').trim()?'[data-brief=name]':'[data-brief=description]'));
        node.querySelector('[data-cd-action=required-upload]')?.addEventListener('click',()=>{node.close();chooseUpload();});
        node.querySelector('[data-cd-action=required-materials]')?.addEventListener('click',()=>{node.close();openMaterialCategory(state.project.materials[0].id);});
        return false;
    }
    async function generate(ids){
        await save();
        if(!state.project.slots.length){await plan(true);return;}
        const selection=ids||Array.from(state.selected);
        if(!selection.length)throw new Error('请至少勾选一个图位');
        if(selection.length>14)throw new Error('一次最多生成 14 个图位');
        if(selection.length>1&&!confirm(`将使用当前图片 API 生成 ${selection.length} 张图片，按该平台实际计费。确认生成？`))return;
        state.project=await post(`${API}/projects/${state.project.id}/generate`,{
            request_id:uid(),slot_ids:selection,style:global.PlatformStylePicker?.ref(state.brandStyle),
        });
        renderSlots();message(`已提交 ${selection.length} 个图位，切换标签或刷新后仍可回到项目查看。`);schedulePoll();
    }
    async function mobile(slot){
        await save();
        const url=versionFor(slot)?.url;if(!url)throw new Error('此图位没有可用结果');
        state.project=await post(`${API}/projects/${state.project.id}/generate`,{request_id:uid(),action:'mobile',source_slot_id:slot.id,source_url:url});
        renderSlots();schedulePoll();message('正在生成手机版 A+，下载时适配为 1200×900。');
    }
    async function batchMobile(){
        await save();
        const selected=Array.from(state.selected);
        if(!selected.length)throw new Error('请选择需要适配的已有作品');
        if(selected.some(id=>!state.project.slots.find(slot=>slot.id===id)?.versions?.length))throw new Error('请只勾选已有结果的图位');
        if(!confirm(`将为所选 ${selected.length} 张图片生成手机版 A+，使用当前图片 API 计费。继续？`))return;
        state.project=await post(`${API}/projects/${state.project.id}/generate`,{request_id:uid(),action:'mobile',slot_ids:selected});
        renderSlots();schedulePoll();message('手机版批量任务已提交，整套下载会将手机版规范为 1200×900。');
    }
    async function compressed(file){
        if(!/^image\/(png|jpeg|webp)$/.test(file.type))throw new Error('请使用 JPG、PNG 或 WebP 图片');
        if(file.size>50*1024*1024)throw new Error('单张参考图不能超过 50 MB');
        const bitmap=await createImageBitmap(file);
        try{
            if(Math.max(bitmap.width,bitmap.height)<=2400&&file.size<=4*1024*1024)return file;
            const factor=Math.min(1,2400/Math.max(bitmap.width,bitmap.height));
            const canvas=document.createElement('canvas');canvas.width=Math.round(bitmap.width*factor);canvas.height=Math.round(bitmap.height*factor);
            const context=canvas.getContext('2d');context.fillStyle='#fff';context.fillRect(0,0,canvas.width,canvas.height);context.drawImage(bitmap,0,0,canvas.width,canvas.height);
            const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.92));
            if(!blob)throw new Error('图片压缩失败');return new File([blob],file.name.replace(/\.[^.]+$/,'.jpg'),{type:'image/jpeg'});
        }finally{bitmap.close();}
    }
    async function upload(files,category='product',replaceId=''){
        if(projectBusy())throw new Error('请等待当前任务完成后再修改素材');
        const images=Array.from(files).filter(file=>file.type.startsWith('image/'));
        if(!images.length)return;
        const replacing=replaceId&&state.project.materials.some(item=>item.id===replaceId);
        if(replacing&&images.length!==1)throw new Error('替换参考图时请只选择一张图片');
        if(state.project.materials.length+images.length-Number(Boolean(replacing))>8)throw new Error('最多 8 张参考图，请先移除不需要的素材');
        message(images.length>1?`正在上传 ${images.length} 张图片…`:`正在上传 ${images[0].name}…`);
        const lastImage=images.at(-1);
        const pending={url:URL.createObjectURL(lastImage),name:lastImage.name,category};
        const epoch=state.epoch;
        state.pendingUpload=pending;
        renderReferenceDock();
        try{
            // 压缩与上传并行进行，完成后仍按选择顺序加入素材。
            const uploads=await Promise.all(images.map(async file=>{
                const input=await compressed(file);const form=new FormData();form.append('files',input,input.name);
                const response=await json('/api/ai/upload',{method:'POST',body:form});const item=response.files?.[0];
                if(!item?.url)throw new Error('上传未返回图片地址');
                return {file,item};
            }));
            if(epoch!==state.epoch)return;
            for(const {file,item} of uploads){
                const material={id:replacing?replaceId:uid(),url:item.url,name:item.name||file.name,category};
                if(replacing)state.project.materials[state.project.materials.findIndex(entry=>entry.id===replaceId)]=material;
                else state.project.materials.push(material);
                state.dockSelection[category]=material.id;
            }
            renderSlots();
            markDirty();
            message('素材已添加，可以按实际用途更改分类。');
        }finally{
            if(state.pendingUpload===pending){state.pendingUpload=null;renderReferenceDock();}
            URL.revokeObjectURL(pending.url);
        }
    }
    function dialog(title,className=''){
        const node=document.createElement('dialog');node.className=`cd-dialog ${className}`;
        node.innerHTML=`<header class="cd-dialog-head"><h2>${esc(title)}</h2><button class="cd-button" type="button" data-close>关闭</button></header><div data-content></div>`;
        document.body.appendChild(node);node.querySelector('[data-close]').addEventListener('click',()=>node.close());
        node.addEventListener('close',()=>node.remove(),{once:true});node.addEventListener('click',event=>{if(event.target===node){const rect=node.getBoundingClientRect();if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)node.close();}});
        node.showModal();return node;
    }
    async function showHistory(){
        if(!state.loaded){setActive(true);return;}
        const data=await json(`${API}/projects`);state.history=data.projects||[];
        const node=dialog('创意项目历史');
        node.querySelector('[data-content]').innerHTML=state.history.map(item=>`<article class="cd-history-item"><div><strong>${esc(item.name)}</strong><p>${esc(STATUS[item.status]||item.status)} · ${item.completed}/${item.total} 个图位有作品 · ${new Date(item.updated_at*1000).toLocaleString()}</p></div><div class="cd-actions"><button class="cd-button" type="button" data-open="${esc(item.id)}">打开</button><button class="cd-button danger" type="button" data-delete="${esc(item.id)}">删除项目</button></div></article>`).join('')||'<p class="cd-muted">保存或生成后，项目会出现在这里。</p>';
        node.addEventListener('click',event=>{
            const open=event.target.closest('[data-open]'),remove=event.target.closest('[data-delete]');
            if(open)action(async()=>{
                if(state.dirty)await save();
                state.project=await json(`${API}/projects/${open.dataset.open}`);state.selected.clear();state.project.slots.filter(slot=>!['edit','mobile'].includes(slot.kind)).forEach(slot=>state.selected.add(slot.id));state.versions.clear();state.dirty=false;renderForm();remember();node.close();schedulePoll();message();
            });
            if(remove&&confirm('只删除项目记录，已经生成的图片和原素材文件会保留。确认删除？'))action(async()=>{
                await json(`${API}/projects/${remove.dataset.delete}`,{method:'DELETE'});remove.closest('article').remove();
                if(state.project?.id===remove.dataset.delete){state.project=blank();state.selected.clear();state.dirty=false;renderForm();remember();}
            });
        });
    }
    async function openLibrary({category='product',replaceId=''}={}){
        const data=await json('/api/asset-library');
        const libraries=data.library?.libraries||[];
        const images=libraries.flatMap(lib=>(lib.categories||[]).flatMap(category=>(category.items||[]).filter(item=>item.kind==='image'&&item.url).map(item=>({...item,folder:`${lib.name} / ${category.name}`}))));
        const node=dialog('从素材库添加参考图');
        node.querySelector('[data-content]').innerHTML=`<label class="cd-field"><span>搜索素材</span><input data-search placeholder="名称或分类"></label><div class="cd-asset-grid"></div>`;
        const render=()=>{
            const search=node.querySelector('[data-search]').value.trim().toLowerCase();
            const matching=images.filter(item=>`${item.name} ${item.folder}`.toLowerCase().includes(search));
            node.querySelector('.cd-asset-grid').innerHTML=matching.slice(0,300).map(item=>`<button type="button" class="cd-asset" data-asset="${images.indexOf(item)}"><img src="${esc(item.thumbnail_url||item.preview_url||item.url)}" alt="${esc(item.name)}" loading="lazy"><span>${esc(item.name)}</span><span class="cd-muted">${esc(item.folder)}</span></button>`).join('')||'<p class="cd-muted">暂无匹配的图片素材</p>';
        };
        render();node.querySelector('[data-search]').addEventListener('input',render);
        node.addEventListener('click',event=>{const target=event.target.closest('[data-asset]');if(!target)return;
            const index=state.project.materials.findIndex(item=>item.id===replaceId);
            if(state.project.materials.length>=8&&index<0){alert('最多 8 张参考图');return;}
            const item=images[Number(target.dataset.asset)],material={id:index>=0?replaceId:uid(),url:item.url,name:item.name||'素材',category};
            if(index>=0)state.project.materials[index]=material;else state.project.materials.push(material);
            state.dockSelection[category]=material.id;
            renderReferenceDock();renderSlots();markDirty();node.close();
        });
    }
    async function importProject(file){
        if(file.size>2*1024*1024)throw new Error('项目 JSON 不能超过 2 MB');
        const raw=JSON.parse(await file.text());
        if(!raw.brief||!Array.isArray(raw.materials))throw new Error('不是有效的创意项目文件');
        if(state.dirty)await save();
        const data=await post(`${API}/projects`,{brief:raw.brief,materials:raw.materials,route:raw.route||{},slots:raw.slots||[]});
        state.project=data;state.dirty=false;state.selected.clear();state.versions.clear();renderForm();remember();
        message('已导入简报、素材、逐图设计指令与引用；生成历史保留在原项目，导入不会自动生图。');
    }
    function downloadBlob(blob,name){const url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download=name;document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}
    function downloadJson(){readForm();downloadBlob(new Blob([JSON.stringify(state.project,null,2)],{type:'application/json'}),`创意设计-${state.project.brief.name||'项目'}.json`);}
    async function exportZip(){await save();const response=await fetch(`${API}/projects/${state.project.id}/export`);if(!response.ok){const body=await response.json().catch(()=>({}));throw new Error(body.detail||'下载失败');}downloadBlob(await response.blob(),`创意设计-${state.project.brief.name||'作品'}.zip`);}
    async function image(url){const img=new Image();img.src=url;await img.decode();return img;}
    async function downloadSlot(slot){
        const version=versionFor(slot);if(!version)throw new Error('还没有生成结果');
        const response=await fetch(version.url);if(!response.ok)throw new Error('图片无法下载，请确认文件仍存在');
        let blob=await response.blob();
        if(slot.kind==='mobile'){
            const img=await image(version.url),canvas=document.createElement('canvas');canvas.width=1200;canvas.height=900;
            const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,1200,900);
            const scale=Math.min(1200/img.naturalWidth,900/img.naturalHeight);const w=img.naturalWidth*scale,h=img.naturalHeight*scale;ctx.drawImage(img,(1200-w)/2,(900-h)/2,w,h);
            blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.95));
        }
        const ext=blob.type.includes('png')?'png':blob.type.includes('webp')?'webp':'jpg';
        downloadBlob(blob,`${slot.title}${slot.kind==='mobile'?'_1200x900':''}.${ext}`);
    }
    async function previewMetadata(slot,version,signal){
        if(version.task_id){
            try{
                const task=await json(`/api/ecommerce/tasks/${encodeURIComponent(version.task_id)}`,{signal});
                const result=task.result||{},meta=result.generation?.run?result.generation:{run:{}};
                const prompt=result.generation_prompt||task.generation_prompt||version.prompt||'';
                const references=(task.generation_references||task.inputs||[]).map(item=>typeof item==='string'?{url:item}:item).filter(item=>item?.url);
                meta.run={...meta.run,prompt,refs:references,image_request:{...meta.run?.image_request,prompt,n:1,reference_images:references,
                    provider_id:result.provider_id||task.provider_id||'',model:result.model||task.model||'',
                    size:result.size||task.size||'',aspect_ratio:result.aspect_ratio||task.aspect_ratio||'',
                    quality:result.quality||task.quality||'',resolution:result.resolution||task.resolution||''}};
                meta.record_id=result.prompt_record_id||meta.record_id;meta.generation_source='创意设计';
                return {meta,prompt};
            }catch(error){if(error.name==='AbortError')throw error;}
        }
        const recovered=await json('/api/canvas-preview/metadata?url='+encodeURIComponent(version.url),{signal});
        if(recovered.generation?.run)return {meta:recovered.generation,prompt:recovered.generation.run.prompt||version.prompt||''};
        return {meta:{run:{prompt:version.prompt||'',image_request:version.route||{}}},prompt:version.prompt||''};
    }
    function openPreview(url,slotId,origin){
        const slot=state.project.slots.find(item=>item.id===slotId);url=url||versionFor(slot)?.url;if(!url)return;
        if(slot){
            const cache=new Map(),projectId=state.project.id;
            const entries=state.project.slots.filter(item=>versionFor(item)).map(item=>{
                const version=versionFor(item),key=`creative:${projectId}:${item.id}:${version.id||version.task_id||version.url}`;
                return {key,url:version.url,name:item.title,prompt:version.prompt||'',meta:{run:{prompt:version.prompt||'',image_request:version.route||{}}},
                    loadMetadata:async signal=>{if(cache.has(key))return cache.get(key);const data=await previewMetadata(item,version,signal);cache.set(key,data);return data;},
                    onDownload:()=>downloadSlot({...item,versions:[version]}),onCrop:()=>openCropEditor(version.url),
                    readOnlyReason:projectBusy()?'当前项目正在生成，仍可浏览和下载图片。':state.busy?'正在处理当前操作，请稍后重绘。':version!==item.versions[item.versions.length-1]?'当前为历史版本，可复制或收藏；重绘请返回图位的当前版本。':'',
                    onRerun:!projectBusy()&&!state.busy&&version===item.versions[item.versions.length-1]?()=>action(()=>generate([item.id])):undefined};
            });
            global.EcommerceCreativePreview.open(entries,entries.findIndex(item=>item.key.startsWith(`creative:${projectId}:${slotId}:`)),{origin});return;
        }
        const node=dialog(slot?.title||'参考图预览','cd-preview-dialog');
        node.querySelector('[data-content]').innerHTML=`<div class="cd-preview-stage"><img src="${esc(url)}" alt="${esc(slot?.title||'参考图')}"></div><div class="cd-actions" style="margin-top:12px">${button('canvas-crop','裁切 / 自动切图')}${slot?button('favorite','收藏到素材库'):''}</div>`;
        node.querySelector('[data-cd-action=canvas-crop]').addEventListener('click',()=>{node.close();void openCropEditor(url);});
        node.querySelector('[data-cd-action=favorite]')?.addEventListener('click',async event=>{
            event.target.disabled=true;
            try{await post('/api/canvas-preview/favorites',{url,name:slot.title,source_key:`creative:${state.project.id}:${slot.id}`,generation:{prompt:versionFor(slot)?.prompt,model:state.project.route.model}});event.target.textContent='已收藏';}
            catch(error){alert(error.message);event.target.disabled=false;}
        });
    }
    async function openCropEditor(url){
        try{
            const img=await image(url),node=dialog('裁切与自动切图','cd-preview-dialog');
            const display=document.createElement('img');display.src=url;
            const wrap=document.createElement('div');wrap.className='cd-canvas-wrap';wrap.appendChild(display);
            const canvas=document.createElement('canvas');canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;wrap.appendChild(canvas);
            node.querySelector('[data-content]').innerHTML=`<div class="cd-preview-stage" data-stage></div><div class="cd-editor-tool"><span>拖动框选区域</span><label>留白阈值 <input data-tolerance type="range" min="200" max="255" value="245"></label>${button('clear','清空')}${button('smart','自动识别切图')}${button('all-crops','全部切图下载')}${button('apply','下载所选区域')}</div><div data-error class="cd-error"></div><div data-crops class="cd-materials"></div>`;
            node.querySelector('[data-stage]').appendChild(wrap);
            const context=canvas.getContext('2d');let start=null,rect=null,regions=[];
            function position(event){const r=canvas.getBoundingClientRect();return{x:Math.max(0,Math.min(canvas.width,(event.clientX-r.left)*canvas.width/r.width)),y:Math.max(0,Math.min(canvas.height,(event.clientY-r.top)*canvas.height/r.height))};}
            function paint(){context.clearRect(0,0,canvas.width,canvas.height);if(!rect)return;context.fillStyle='rgba(0,0,0,.2)';context.fillRect(0,0,canvas.width,canvas.height);context.clearRect(rect.x,rect.y,rect.w,rect.h);context.strokeStyle='#ef4444';context.lineWidth=Math.max(2,canvas.width/500);context.strokeRect(rect.x,rect.y,rect.w,rect.h);}
            canvas.addEventListener('pointerdown',event=>{canvas.setPointerCapture(event.pointerId);start=position(event);});
            canvas.addEventListener('pointermove',event=>{if(!start)return;const end=position(event);rect={x:Math.min(start.x,end.x),y:Math.min(start.y,end.y),w:Math.abs(end.x-start.x),h:Math.abs(end.y-start.y)};paint();});
            const finish=()=>{start=null;};canvas.addEventListener('pointerup',finish);canvas.addEventListener('pointercancel',finish);
            const cropBlob=async region=>{const c=document.createElement('canvas');c.width=Math.max(1,Math.round(region.w));c.height=Math.max(1,Math.round(region.h));c.getContext('2d').drawImage(img,region.x,region.y,region.w,region.h,0,0,c.width,c.height);return new Promise(resolve=>c.toBlob(resolve,'image/png'));};
            node.querySelector('[data-cd-action=clear]').addEventListener('click',()=>{rect=null;regions=[];paint();node.querySelector('[data-crops]').replaceChildren();});
            node.querySelector('[data-cd-action=apply]').addEventListener('click',async()=>{
                try{if(!rect||rect.w<4||rect.h<4)throw new Error('请拖动选择至少 4×4 像素的区域');downloadBlob(await cropBlob(rect),'创意作品-裁切.png');}
                catch(error){node.querySelector('[data-error]').textContent=error.message;}
            });
            node.querySelector('[data-cd-action=smart]').addEventListener('click',async()=>{
                try{
                    const source=document.createElement('canvas');const scale=Math.min(1,1600/Math.max(img.naturalWidth,img.naturalHeight));source.width=Math.round(img.naturalWidth*scale);source.height=Math.round(img.naturalHeight*scale);const ctx=source.getContext('2d',{willReadFrequently:true});ctx.drawImage(img,0,0,source.width,source.height);
                    const {data}=ctx.getImageData(0,0,source.width,source.height),threshold=Number(node.querySelector('[data-tolerance]').value);
                    const white=(x,y)=>{const i=(y*source.width+x)*4;return data[i+3]<30||Math.min(data[i],data[i+1],data[i+2])>=threshold;};
                    const segments=(length,other,isRow)=>{const out=[];let begin=-1;for(let i=0;i<length;i++){let n=0;for(let j=0;j<other;j++)if(isRow?white(j,i):white(i,j))n++;const blank=n/other>.98;if(!blank&&begin<0)begin=i;if((blank||i===length-1)&&begin>=0){const end=blank?i:i+1;if(end-begin>length*.04)out.push([begin,end]);begin=-1;}}return out;};
                    const rows=segments(source.height,source.width,true),cols=segments(source.width,source.height,false);
                    if(!rows.length||!cols.length||rows.length*cols.length>30)throw new Error('没有检测到有效分隔；请调整阈值或手动框选。');
                    const grid=node.querySelector('[data-crops]');grid.replaceChildren();regions=[];let index=0;
                    for(const [y,y2] of rows)for(const [x,x2] of cols){
                        const region=[Math.round(x/scale),Math.round(y/scale),Math.min(img.naturalWidth-Math.round(x/scale),Math.round((x2-x)/scale)),Math.min(img.naturalHeight-Math.round(y/scale),Math.round((y2-y)/scale))];regions.push(region);
                        const blob=await cropBlob({x:region[0],y:region[1],w:region[2],h:region[3]});const preview=URL.createObjectURL(blob);const card=document.createElement('a');card.className='cd-asset';card.href=preview;card.download=`自动切图-${++index}.png`;const thumb=document.createElement('img');thumb.src=preview;thumb.alt=`区域${index}`;card.appendChild(thumb);const label=document.createElement('span');label.textContent=`区域 ${index} · 点击下载`;card.appendChild(label);grid.appendChild(card);node.addEventListener('close',()=>URL.revokeObjectURL(preview),{once:true});
                    }
                }catch(error){node.querySelector('[data-error]').textContent=error.message;}
            });
            node.querySelector('[data-cd-action=all-crops]').addEventListener('click',async event=>{
                event.target.disabled=true;
                try{
                    const selected=regions.length?regions:rect?[[Math.round(rect.x),Math.round(rect.y),Math.round(rect.w),Math.round(rect.h)]]:[];
                    if(!selected.length)throw new Error('请先自动识别或手动选择裁切区域');
                    await save();
                    const response=await fetch(`${API}/projects/${state.project.id}/crops`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({source_url:url,regions:selected})});
                    if(!response.ok){const data=await response.json();throw new Error(data.detail||'切图下载失败');}
                    downloadBlob(await response.blob(),'创意作品-切图.zip');
                }catch(error){node.querySelector('[data-error]').textContent=error.message;}
                finally{event.target.disabled=false;}
            });
        }catch(error){message(error.message,true);}
    }
    function openFeedback(){
        if(!state.project.id){message('请先保存项目。',true);return;}
        const node=dialog('本地作品评价');let rating=state.project.feedback?.rating||0;
        node.querySelector('[data-content]').innerHTML=`<p class="cd-muted">评价保存在当前账号项目中，供复盘选图使用。</p><div class="cd-rating">${[1,2,3,4,5].map(n=>`<button type="button" data-rating="${n}" class="${n<=rating?'active':''}" aria-label="${n} 星">★</button>`).join('')}</div><label class="cd-field"><span>评语</span><textarea data-note maxlength="2000">${esc(state.project.feedback?.note||'')}</textarea></label><p class="cd-muted">标记需要重做的图位</p><div class="cd-bindings">${state.project.slots.map(slot=>`<label><input type="checkbox" data-disliked value="${esc(slot.id)}"${state.project.feedback?.disliked?.includes(slot.id)?' checked':''}>${esc(slot.title)}</label>`).join('')}</div>${button('feedback-save','保存评价')}`;
        node.addEventListener('click',event=>{const star=event.target.closest('[data-rating]');if(star){rating=Number(star.dataset.rating);node.querySelectorAll('[data-rating]').forEach(item=>item.classList.toggle('active',Number(item.dataset.rating)<=rating));}});
        node.querySelector('[data-cd-action=feedback-save]').addEventListener('click',async event=>{event.target.disabled=true;
            try{state.project=await post(`${API}/projects/${state.project.id}/feedback`,{rating,note:node.querySelector('[data-note]').value,disliked:Array.from(node.querySelectorAll('[data-disliked]:checked')).map(item=>item.value)},'PUT');remember();node.close();message('评价已保存');}
            catch(error){event.target.disabled=false;alert(error.message);}
        });
    }
    global.EcommerceCreative={setActive,showHistory:()=>action(showHistory),state};
})(window);
