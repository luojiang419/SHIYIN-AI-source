// 分类默认独立保存，卡片显示顺序不参与默认选择。
const requestedApiCategory = new URLSearchParams(location.search).get('category');
let apiCategory = ['video','chat','all','gallery'].includes(requestedApiCategory) ? requestedApiCategory : 'image';
let apiCardClickTimer = null;
let apiEditorCategory = 'all';
let apiDefaultSaveChain = Promise.resolve();

async function setCardDefault(id){
    const item = providers.find(p=>p.id===id);
    if(!item)return;
    const categories = apiCategory === 'all' ? apiCapabilities(item).map(([kind])=>kind) : [apiCategory];
    if(!categories.length){setStatus('请先编辑配置并添加模型');return;}
    const run = async()=>{
        try{
            setStatus('正在设置默认 API…');
            const data = await apiRequest('/api/providers/defaults',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({provider_id:id,categories})});
            apiDefaultProviderIds=data.default_provider_ids||{};
            renderProviderList();broadcastStudioApiChange();
            setStatus(`已将“${apiCardName(item)}”设为${categories.map(kind=>({image:'图片',video:'视频',chat:'AI 助手'})[kind]).join('、')}默认 API；偏好设置优先`);
        }catch(error){setStatus(`设置默认失败：${error.message}`);}
    };
    apiDefaultSaveChain=apiDefaultSaveChain.then(run,run);
    return apiDefaultSaveChain;
}
let apiEditorOpen = false;
let apiNewProviderId = '';
let apiExplicitSave = false;
let apiBackupMode = 'backup';
let apiBackupReady = false;
let apiBackupBusy = false;
let apiEditRevision = 0;
let apiModelDiscoveryTimer = null;
let apiModelDiscoveryGeneration = 0;
let apiModelKeyRevision = 0;
let apiModelDiscoveryPromise = null;
let apiApplyingDiscoveredProtocol = false;
let apiModelDiscovery = {status:'idle',groups:{},signature:''};
const apiById = id => document.getElementById(id);

function apiDiscoveryScope(){ return settingsContent.dataset.modelScope || apiEditorCategory || 'all'; }
function apiDiscoveryRequest(){
    const item=provider();
    if(!apiEditorOpen || !item || item.is_virtual || item.workbench_managed)return null;
    const protocol=protocolInput?.value || item.protocol || 'openai';
    const localCli=['jimeng','codex','kling-cli'].includes(protocol);
    const key=currentProviderApiKey(item);
    if(!baseInput.value.trim() && !localCli)return null;
    const base=isVisionProviderId(item.id)?normalizeOpenAiCompatibleBaseUrl(baseInput.value || LOCAL_VISION_DEFAULT_BASE_URL)
        :normalizeApiBaseUrl(baseInput.value,item.id==='minimax-h3'||protocol==='minimax-h3'?'http':'');
    const scope=apiDiscoveryScope();
    const connectionMode=connectionModeInput?.value || item.connection_mode || 'auto';
    return {id:item.id,scope,signature:JSON.stringify([item.id,base,protocol,scope,apiModelKeyRevision,connectionMode]),
        payload:{base_url:base,api_key:key,provider_id:item.id,protocol,connection_mode:connectionMode,
            image_request_mode:imageRequestModeInput?.value || item.image_request_mode || 'openai',model_type:scope==='all'?'':scope}};
}
function resetApiModelDiscovery(){
    clearTimeout(apiModelDiscoveryTimer);apiModelDiscoveryGeneration++;
    apiModelDiscoveryPromise=null;apiModelDiscovery={status:'idle',groups:{},signature:''};
    lastFetchedAll=[];lastFetchedSuggestion=null;
    const button=apiById('openPickerBtn');if(button){button.disabled=true;button.style.opacity='.55';}
}
function scheduleApiModelDiscovery(delay=200){
    clearTimeout(apiModelDiscoveryTimer);
    apiModelDiscoveryTimer=setTimeout(()=>{void discoverApiModels();},delay);
}
function showAvailableApiModels(data, expectedId=selectedId, signature=''){
    if(!apiEditorOpen || selectedId!==expectedId)return;
    const scope=apiDiscoveryScope(), groups={};
    for(const kind of ['image','video','chat'])groups[kind]=(scope==='all'||scope===kind)?unique(data[`${kind}_models`]||[]):[];
    lastFetchedAll=unique(Object.values(groups).flat());
    lastFetchedSuggestion=Object.fromEntries(Object.entries(groups).map(([kind,models])=>[kind,new Set(models)]));
    apiModelDiscovery={status:lastFetchedAll.length?'ready':'empty',groups,signature:signature || apiDiscoveryRequest()?.signature || '',
        message:data.manual_model_required?data.message:''};
    const button=apiById('openPickerBtn');if(button){button.disabled=!lastFetchedAll.length;button.style.opacity=lastFetchedAll.length?'1':'.55';}
    renderAvailableApiModels();
}
async function discoverApiModels(force=false){
    clearTimeout(apiModelDiscoveryTimer);
    if(document.activeElement===baseInput)return false;
    let request;
    try{request=apiDiscoveryRequest();}
    catch(error){apiModelDiscovery={status:'error',groups:{},message:error.message,signature:''};renderAvailableApiModels();return false;}
    if(!request)return false;
    if(!force && request.signature===apiModelDiscovery.signature)return apiModelDiscoveryPromise || apiModelDiscovery.status==='ready';
    const generation=++apiModelDiscoveryGeneration;
    apiModelDiscovery={status:'loading',groups:{},signature:request.signature};renderAvailableApiModels();
    const current=()=>{
        try{return generation===apiModelDiscoveryGeneration && request.signature===apiDiscoveryRequest()?.signature;}
        catch(error){return false;}
    };
    const operation=(async()=>{
        try{
            const data=await apiRequest('/api/providers/fetch-models',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(request.payload)});
            if(!current())return false;
            apiApplyingDiscoveredProtocol=true;
            try{
                if(data.protocol)applyDetectedProtocol(data.protocol);
                if(data.image_request_mode)applyDetectedImageRequestMode(data.image_request_mode);
            }finally{apiApplyingDiscoveredProtocol=false;}
            showAvailableApiModels(data,request.id);
            apiById('apiAvailableModels')?.scrollIntoView({block:'center',behavior:'auto'});
            return apiModelDiscovery.status==='ready';
        }catch(error){
            if(current()){apiModelDiscovery={status:'error',groups:{},message:error.message,signature:request.signature};renderAvailableApiModels();}
            return false;
        }finally{if(generation===apiModelDiscoveryGeneration)apiModelDiscoveryPromise=null;}
    })();
    apiModelDiscoveryPromise=operation;return operation;
}
function renderAvailableApiModels(){
    const panel=apiById('apiAvailableModels');if(!panel)return;
    const state=apiModelDiscovery, item=provider(), scope=apiDiscoveryScope();
    panel.hidden=!apiEditorOpen || item?.is_virtual || state.status==='idle';
    if(panel.hidden)return;
    const label={image:'图片',video:'视频',chat:'AI 助手'};
    const title=scope==='all'?'选择可用模型':`选择${label[scope]}模型`;
    if(state.status!=='ready'){
        const message=state.status==='loading'?'正在自动读取可选模型…':state.message || `该地址没有返回${scope==='all'?'可用':label[scope]}模型，可在下方手动添加。`;
        panel.innerHTML=`<div class="api-discovery-heading"><strong>${title}</strong></div><div class="api-discovery-message" role="status">${escapeHtml(message)}</div>${state.status==='loading'?'':'<button type="button" class="ghost-btn" data-api-discovery-retry>重新读取</button>'}`;
        return;
    }
    panel.innerHTML=`<div class="api-discovery-heading"><strong>${title}</strong><span>勾选即应用</span></div><input type="search" class="api-discovery-search" placeholder="搜索模型" aria-label="搜索可选模型" data-api-discovery-search><div class="api-discovery-list">${Object.entries(state.groups).filter(([,models])=>models.length).map(([kind,models])=>`<div class="api-discovery-group"><div class="api-discovery-kind">${label[kind]}</div>${models.map(model=>`<label class="api-discovery-model"><input type="checkbox" data-api-discovery-kind="${kind}" value="${escapeAttr(model)}" ${(item[`${kind}_models`]||[]).includes(model)?'checked':''}><span title="${escapeAttr(model)}">${escapeHtml(model)}</span></label>`).join('')}</div>`).join('')}</div>`;
}
const apiOriginalRenderEditor = renderEditor;
const apiOriginalSyncEditor = syncEditor;
const apiOriginalRecommend = openRecommendApi;
const apiOriginalScheduleSave = scheduleProviderAutoSave;
const apiOriginalRecommendedSave = saveRecommendedApi;
saveRecommendedApi = async function(index){
    apiEditorOpen=true;
    apiEditorCategory=apiCategory;resetApiModelDiscovery();
    const result=await apiOriginalRecommendedSave(index);
    scheduleApiModelDiscovery();return result;
};

function apiCapabilities(item){
    const labels = [];
    if(item.image_models?.length) labels.push(['image','图片']);
    if(item.video_models?.length || item.id === LINKFOX_PROVIDER_ID) labels.push(['video','视频']);
    if(item.chat_models?.length || item.workbench_category==='chat') labels.push(['chat','AI 助手']);
    return labels;
}
function apiCardName(item){
    if(item.workbench_category==='chat')return item.workbench_model_options ? `MiniMax 工作台 · ${item.name}` : item.name;
    return item.workbench_local ? 'MiniMax 工作台' : item.name || item.id;
}
renderProviderList = function(){
    const search = (apiById('apiCatalogSearch')?.value || '').trim().toLowerCase();
    const items = visibleProviders().filter(item => {
        const matchesCategory = apiCategory === 'all' || apiCapabilities(item).some(([type]) => type === apiCategory)
            || (item.id === 'runninghub' && ['image','video'].includes(apiCategory) && (item.rh_apps?.length || item.rh_workflows?.length));
        return matchesCategory && [item.name,item.id,item.base_url,...(item.image_models||[]),...(item.video_models||[]),...(item.chat_models||[])].join(' ').toLowerCase().includes(search);
    });
    apiById('apiAllCount').textContent = visibleProviders().length;
    document.querySelectorAll('[data-api-category]').forEach(button => {
        button.classList.toggle('active',button.dataset.apiCategory === apiCategory);
        button.setAttribute('aria-selected',String(button.dataset.apiCategory === apiCategory));
    });
    window.ApiGallerySettings.setVisible(apiCategory === 'gallery');
    if(apiCategory === 'gallery') return;
    providerList.innerHTML = items.map(item => {
        const defaultLabels = apiCapabilities(item).filter(([kind])=>apiDefaultProviderIds[kind]===item.id && (apiCategory==='all'||apiCategory===kind)).map(([,label])=>label);
        const models = apiCategory === 'all' ? unique([...(item.image_models||[]),...(item.video_models||[]),...(item.chat_models||[])]) : (item[`${apiCategory}_models`] || []);
        const ready = item.has_key || item.has_wallet_key || item.configured || (item.base_url && apiCapabilities(item).length);
        const workbenchChat = item.workbench_category==='chat';
        const state = item.enabled === false ? '已停用' : workbenchChat && !models.length ? '待在工作台配置' : item.workbench_local ? '本机已安装' : ready ? '已配置' : ['jimeng','codex','kling-cli'].includes(item.protocol) ? '本机连接' : '待配置';
        const name = apiCardName(item);
        const address = workbenchChat ? '复用工作台助手配置' : item.workbench_local ? '自动连接本机服务' : item.base_url || '';
        const protocol = workbenchChat ? (item.workbench_chat_local ? '本地模型' : '助手') : item.workbench_local ? '本机' : item.protocol || 'OpenAI';
        const actions = `<button type="button" data-card-action="edit" title="编辑配置" aria-label="编辑 ${escapeAttr(name)}"><i data-lucide="pencil"></i></button>${isFixedProvider(item) || item.workbench_local ? '' : '<button type="button" data-card-action="delete" title="删除配置" aria-label="删除配置"><i data-lucide="trash-2"></i></button>'}`;
        const icon = item.workbench_local ? '<img class="api-workbench-icon" src="/static/images/minimax-workbench.png" alt="" width="30" height="30">' : '';
        return `<article class="api-config-card ${item.workbench_local?'api-workbench-card':''} ${defaultLabels.length?'is-default':''}" tabindex="0" role="button" aria-pressed="${Boolean(defaultLabels.length)}" data-config-id="${escapeAttr(item.id)}" aria-label="${escapeAttr(name)}，点击设为默认 API">
            <div class="api-card-head">${icon}<strong title="${escapeAttr(name)}">${escapeHtml(name)}</strong><span class="api-card-protocol">${escapeHtml(protocol)}</span></div>
            <div class="api-card-actions">${actions}</div>
            <div class="api-card-status">${escapeHtml(state)}<span>${apiCapabilities(item).map(([,label])=>label).join(' · ')||'待添加模型'}</span></div>
            <div class="api-card-address" title="${escapeAttr(address)}">${escapeHtml(address||'本机服务 / 未设置地址')}</div>
            <div class="api-card-models">${models.slice(0,3).map(model=>`<span>${escapeHtml(model)}</span>`).join('')||'<span>尚未选择模型</span>'}${models.length>3?`<span>+${models.length-3}</span>`:''}</div>
            <div class="api-card-foot"><span>${models.length} 个模型${item.id==='runninghub'?` · ${(item.rh_apps||[]).length} 应用 / ${(item.rh_workflows||[]).length} 工作流`:''}</span><span class="api-card-default">${defaultLabels.length?(apiCategory==='all'?defaultLabels.join(' / ')+'默认':'当前默认'):'点击设为默认'}</span></div>
        </article>`;
    }).join('') + '<button class="api-config-card api-add-card" type="button" onclick="addProvider()"><i data-lucide="plus"></i><span>添加配置</span></button>';
    refreshIcons();
};

// 编辑器原有专用字段复用；仅渲染时不把默认值回写到旧配置。
renderEditor = function(){
    const item = provider();
    if(!item){ renderProviderList(); return; }
    const original = structuredClone(item);
    apiOriginalRenderEditor();
    Object.keys(item).forEach(key=>delete item[key]);
    Object.assign(item,original);
    settingsContent.dataset.modelScope = apiEditorCategory;
    settingsContent.toggleAttribute('data-workbench-managed',Boolean(item.workbench_managed));
    apiById('workbenchSettingsBlock').hidden = !item.workbench_local;
    if(item.workbench_local){
        editorTitle.textContent = apiCardName(item);
        apiById('deleteBtn').style.display = 'none';
        apiById('workbenchEnabled').checked = item.enabled !== false;
        const kind = item.workbench_category || 'image';
        apiById('workbenchEnabled').disabled = kind==='chat' && !item.workbench_model_options;
        if(kind==='chat'){
            apiById('workbenchSettingsHint').textContent = item.workbench_model_options
                ? '地址和 API Key 沿用工作台设置。可勾选在 SHIYIN AI 使用的助手模型。'
                : '请先在 MiniMax 工作台的 AI 助手设置中添加并启用助手，再返回此页刷新。';
        }else{
            apiById('workbenchSettingsHint').textContent = item.workbench_model_options
                ? '自动使用本机工作台，无需填写请求地址或 API Key。可勾选要用于图片生成的模型。'
                : item.workbench_managed ? '自动连接本机工作台，并使用工作台默认的视频工作流。'
                : '生成时自动连接工作台，具体视频工作流可在生成节点选择。';
        }
        if(item.workbench_model_options)showAvailableApiModels({[`${kind}_models`]:item.workbench_model_options},item.id);
    }
    apiById('modelsDesc').textContent = `填写地址后自动读取${{image:'图片',video:'视频',chat:'AI 助手',all:'可用'}[apiEditorCategory]}模型，勾选即应用。免 Key 服务可留空 API Key。`;
    if(!item.has_key && ['openai','responses','gemini'].includes(protocolInput?.value || item.protocol || 'openai')){
        keyInput.placeholder = '可选：服务需要鉴权时填写';
        keyHint.textContent = '免 Key 服务可留空；是否需要鉴权由上游服务决定。';
    }
    renderProviderList();
    renderAvailableApiModels();
};
syncEditor = function(){
    if(!apiEditorOpen)return;
    const item=provider(), endpoints={image_generation_endpoint:item?.image_generation_endpoint,image_edit_endpoint:item?.image_edit_endpoint};
    if(item.workbench_local)item.enabled=apiById('workbenchEnabled').checked;
    if(item.workbench_managed)return;
    apiOriginalSyncEditor();
    for(const [key,value] of Object.entries(endpoints))if(value!==undefined)item[key]=value;
};
scheduleProviderAutoSave = function(delay){
    apiEditRevision++;
    if(apiNewProviderId){apiPageDirty=true;setStatus('新增配置尚未保存');return;}
    apiOriginalScheduleSave(delay);
};
selectProvider = function(id){
    if(!providers.some(item=>item.id===id)) return;
    clearTimeout(apiCardClickTimer);
    selectedId=id; apiEditorOpen=true; recommendInlineOpen=false;
    apiEditorCategory=apiCategory;
    resetApiModelDiscovery();
    document.body.classList.add('api-editor-open');
    settingsContent.setAttribute('role','dialog');settingsContent.setAttribute('aria-modal','true');
    settingsContent.setAttribute('aria-label','编辑 API 配置');
    syncRecommendView();renderEditor();settingsContent.scrollTop=0;
    const item=provider();
    (item.workbench_managed ? apiById('workbenchEnabled') : nameInput)?.focus();
    if(apiNewProviderId || !(apiEditorCategory==='all'?apiCapabilities(item).length:item[`${apiEditorCategory}_models`]?.length))scheduleApiModelDiscovery();
};
addProvider = function(){
    let id='custom-api', index=2;
    while(providers.some(item=>item.id===id)) id=`custom-api-${index++}`;
    providers.push({id,name:'新配置',base_url:'',protocol:'openai',enabled:true,image_models:[],video_models:[],chat_models:[],has_key:false});
    apiNewProviderId=id;selectProvider(id);
};
async function closeProviderEditor(){
    if(recommendInlineOpen){closeRecommendApi();document.body.classList.remove('api-editor-open');return;}
    clearTimeout(providerAutoSaveTimer);providerAutoSaveTimer=null;
    if(apiNewProviderId){
        if(!confirm('放弃尚未保存的新配置？')) return;
        providers=providers.filter(item=>item.id!==apiNewProviderId);apiNewProviderId='';apiPageDirty=false;
    } else if(apiEditorOpen && apiPageDirty){if(!await saveProviders({render:false}))return;}
    apiEditorOpen=false;document.body.classList.remove('api-editor-open');renderProviderList();
    resetApiModelDiscovery();
    apiPageSession?.checkpoint();
}
async function saveProviderEditor(){
    clearTimeout(providerAutoSaveTimer);providerAutoSaveTimer=null;
    const scope=apiDiscoveryScope(), item=provider();
    const selected=scope==='all'?apiCapabilities(item).length:item?.[`${scope}_models`]?.length;
    if(apiNewProviderId && !selected && await discoverApiModels()){
        setStatus('请先勾选要使用的模型，再保存配置');
        apiById('apiAvailableModels')?.scrollIntoView({block:'center',behavior:'auto'});return;
    }
    apiExplicitSave=true;
    try{
        if(provider()?.id===LINKFOX_PROVIDER_ID){if(!await saveLinkfoxConfig())return;}
        else if(!await saveProviders({render:false}))return;
        apiNewProviderId='';apiEditorOpen=false;document.body.classList.remove('api-editor-open');renderProviderList();
        resetApiModelDiscovery();
    } finally {apiExplicitSave=false;}
}
deleteProvider = async function(){
    const item=provider();if(!item)return;
    if(!confirm(`删除“${item.name||item.id}”配置？所有分类中的此配置都会移除。`))return;
    clearTimeout(apiCardClickTimer);
    clearTimeout(providerAutoSaveTimer);providerAutoSaveTimer=null;
    try{
        await providerSaveChain;
        const data=await apiRequest(`/api/providers/cards/${encodeURIComponent(item.id)}`,{method:'DELETE'});
        apiDefaultProviderIds=data.default_provider_ids||{};
        apiEditorOpen=false;document.body.classList.remove('api-editor-open');apiPageDirty=false;
        if(apiNewProviderId===item.id)apiNewProviderId='';
        providers=providers.filter(p=>p.id!==item.id);saveProviderOrder();renderProviderList();apiPageSession?.checkpoint();broadcastStudioApiChange();
    }catch(error){setStatus(error.message);}
};
openRecommendApi=function(){apiOriginalRecommend();document.body.classList.add('api-editor-open');};
const apiCloseRecommend=closeRecommendApi;
closeRecommendApi=function(){apiCloseRecommend();document.body.classList.toggle('api-editor-open',apiEditorOpen);};

async function apiRequest(url,options={}){
    const response=await fetch(url,options);
    const data=await response.json();
    if(!response.ok)throw Error(typeof data.detail==='string'?data.detail:'配置操作失败，请检查输入');
    return data;
}
// 单卡片保存：不提交分类过滤结果，也不规范化未编辑的其他平台。
persistProviders=async function(){
    if(apiNewProviderId&&!apiExplicitSave)return false;
    try{
        syncEditor();const item=provider();if(!item||item.is_virtual)return true;
        const payload=structuredClone(item), revision=apiEditRevision;
        payload.clear_key=item._clearKey===true;payload.clear_wallet_key=item._clearWalletKey===true;
        payload.clear_volcengine_access_key_id=item._clearVolcengineAccessKey===true;
        payload.clear_volcengine_secret_access_key=item._clearVolcengineSecretKey===true;
        const data=await apiRequest(`/api/providers/cards/${encodeURIComponent(item.id)}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
        if(revision===apiEditRevision){
            delete item.workbench_local;
            Object.assign(item,data.provider);
        }
        else for(const key of ['has_key','key_preview','has_wallet_key','wallet_key_preview'])if(key in data.provider)item[key]=data.provider[key];
        ['api_key','wallet_api_key','volcengine_access_key_id','volcengine_secret_access_key','_clearKey','_clearWalletKey','_clearVolcengineAccessKey','_clearVolcengineSecretKey'].forEach(key=>delete item[key]);
        apiNewProviderId='';apiPageDirty=revision!==apiEditRevision;
        if(!apiPageDirty && item.id==='minimax-h3')await loadProviders();
        apiPageSession?.checkpoint();renderProviderList();setStatus(apiPageDirty?'正在保存后续修改…':'配置已保存');broadcastStudioApiChange();return true;
    }catch(error){setStatus(`保存失败：${error.message}`);return false;}
};
document.addEventListener('DOMContentLoaded',()=>{
    if(new URLSearchParams(location.search).get('action') === 'add'){
        document.addEventListener('api-providers-loaded',()=>addProvider(),{once:true});
    }
    baseInput?.addEventListener('input',()=>{resetApiModelDiscovery();renderAvailableApiModels();});
    baseInput?.addEventListener('blur',()=>scheduleApiModelDiscovery());
    keyInput?.addEventListener('input',()=>{apiModelKeyRevision++;resetApiModelDiscovery();renderAvailableApiModels();scheduleApiModelDiscovery(700);});
    keyInput?.addEventListener('change',()=>scheduleApiModelDiscovery());
    protocolInput?.addEventListener('change',()=>{if(apiApplyingDiscoveredProtocol)return;resetApiModelDiscovery();renderAvailableApiModels();scheduleApiModelDiscovery();});
    apiById('workbenchEnabled').addEventListener('change',()=>scheduleProviderAutoSave(0));
    apiById('apiAvailableModels')?.addEventListener('change',event=>{
        const input=event.target.closest('[data-api-discovery-kind]');if(!input)return;
        const item=provider(), kind=input.dataset.apiDiscoveryKind, scope=apiDiscoveryScope();
        if(!apiEditorOpen || !item || (scope!=='all' && kind!==scope))return;
        const models=new Set(item[`${kind}_models`]||[]);
        if(input.checked)models.add(input.value);else models.delete(input.value);
        if(item.workbench_managed && !models.size){input.checked=true;setStatus('请至少保留一个模型');return;}
        item[`${kind}_models`]=[...models];renderModels(kind);scheduleProviderAutoSave(0);
    });
    apiById('apiAvailableModels')?.addEventListener('input',event=>{
        if(!event.target.matches('[data-api-discovery-search]'))return;
        const filter=event.target.value.toLowerCase();
        apiById('apiAvailableModels').querySelectorAll('.api-discovery-model').forEach(row=>{row.hidden=!row.textContent.toLowerCase().includes(filter);});
    });
    apiById('apiAvailableModels')?.addEventListener('click',event=>{
        if(event.target.closest('[data-api-discovery-retry]'))void discoverApiModels(true);
    });
});
const apiOriginalDrop=handleProviderDrop;
handleProviderDrop=async function(event,id){
    if(apiCategory!=='all')return;
    const before=providers.slice();const oldSave=saveProviders;
    saveProviders=()=>Promise.resolve(true);
    try{apiOriginalDrop(event,id);}finally{saveProviders=oldSave;}
    try{await apiRequest('/api/providers/cards-order',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(providers.map(p=>p.id))});broadcastStudioApiChange();}
    catch(error){providers=before;saveProviderOrder();renderProviderList();setStatus(error.message);}
};

function openApiBackup(mode){
    apiBackupMode=mode;apiBackupReady=false;apiById('apiBackupOverlay').hidden=false;
    document.querySelectorAll('[data-api-backup-tab]').forEach(el=>el.classList.toggle('active',el.dataset.apiBackupTab===mode));
    apiById('apiBackupExportFields').hidden=mode==='import';apiById('apiBackupImportFields').hidden=mode!=='import';
    apiById('apiBackupPreview').hidden=true;apiById('apiBackupPreviewBtn').hidden=mode!=='import';
    apiById('apiBackupConfirmBtn').textContent=mode==='import'?'确认导入':mode==='backup'?'创建备份':'导出文件';
    apiById('apiBackupConfirmBtn').disabled=mode==='import';apiById('apiBackupMessage').textContent='';
    apiById('apiBackupModeHelp').textContent=mode==='backup'?'在本机保存一份加密备份，并下载文件。请将下载文件保存到重装后仍可访问的位置。':'导出全部配置、模型、默认 API、LoRA 与工作流设置。可选择是否包含密钥。';
    refreshIcons();apiById('apiBackupPassword').focus();
    if(mode==='import')loadLocalApiBackups();
}
async function loadLocalApiBackups(){
    let select=apiById('apiLocalBackup');
    if(!select){select=document.createElement('select');select.id='apiLocalBackup';select.setAttribute('aria-label','从本机备份选择');select.className='api-local-backup';apiById('apiBackupImportFields').prepend(select);
        select.addEventListener('change',async()=>{
            if(!select.value)return;
            try{
                const response=await fetch(`/api/providers/backups/${encodeURIComponent(select.value)}`);
                if(!response.ok)throw Error('读取本机备份失败');
                const transfer=new DataTransfer();transfer.items.add(new File([await response.blob()],select.value,{type:'application/octet-stream'}));
                apiById('apiBackupFile').files=transfer.files;apiById('apiBackupFile').dispatchEvent(new Event('input'));
            }catch(error){apiById('apiBackupMessage').textContent=error.message;}
        });
    }
    try{const data=await apiRequest('/api/providers/backups');select.innerHTML='<option value="">从本机备份选择（也可上传文件）</option>'+(data.backups||[]).map(item=>`<option value="${escapeAttr(item.name)}">${escapeHtml(item.name)}</option>`).join('');}
    catch(error){select.innerHTML='<option>暂无可读取的本机备份，请选择文件</option>';}
}
function closeApiBackup(){if(apiBackupBusy)return;apiById('apiBackupOverlay').hidden=true;apiById('apiBackupPassword').value='';apiById('apiBackupFile').value='';apiBackupReady=false;}
function apiBackupForm(){
    const file=apiById('apiBackupFile').files[0];if(!file)throw Error('请选择备份文件');
    const form=new FormData();form.append('file',file);form.append('password',apiById('apiBackupPassword').value);return form;
}
function apiBackupWorking(value){
    apiBackupBusy=value;apiById('apiBackupConfirmBtn').disabled=value||(apiBackupMode==='import'&&!apiBackupReady);
    apiById('apiBackupPreviewBtn').disabled=value;
}
async function previewApiBackup(){
    apiBackupReady=false;apiBackupWorking(true);
    try{
        const data=await apiRequest('/api/providers/backup/preview',{method:'POST',body:apiBackupForm()});
        const preview=apiById('apiBackupPreview');preview.hidden=false;
        const changeText=data.restore_mode==='replace'
            ? `将精确回退到该快照：更新 ${data.updated} 项，恢复 ${data.added} 项，移除快照后新增的 ${data.removed} 项。`
            : `将更新 ${data.updated} 项，新增 ${data.added} 项，保留本机其他 ${data.retained} 项。`;
        preview.textContent=`检测到 ${data.total} 项配置 · ${data.has_secrets?'包含密钥':'不含密钥'}\n${changeText}\n图片 ${data.model_counts.image} / 视频 ${data.model_counts.video} / AI 助手 ${data.model_counts.chat}\n恢复备份中的默认 API；导入前自动备份本机配置。`;
        apiBackupReady=true;apiById('apiBackupMessage').textContent='确认后才会写入配置。';
    }catch(error){apiById('apiBackupMessage').textContent=error.message;}
    finally{apiBackupWorking(false);}
}
async function confirmApiBackup(){
    if(apiBackupBusy)return;apiBackupWorking(true);
    try{
        const password=apiById('apiBackupPassword').value;
        if(apiBackupMode==='import'){
            if(!apiBackupReady)throw Error('请先预览备份');
            const data=await apiRequest('/api/providers/backup/import',{method:'POST',body:apiBackupForm()});
            clearTimeout(providerAutoSaveTimer);apiPageDirty=false;apiNewProviderId='';
            providers=(data.providers||[]).filter(p=>p.id!==LINKFOX_PROVIDER_ID);
            if(!(data.removed_provider_ids||[]).includes(LINKFOX_PROVIDER_ID))providers.push(LINKFOX_PROVIDER);
            apiDefaultProviderIds=data.default_provider_ids||{};
            saveProviderOrder();await loadLinkfoxConfig();renderProviderList();apiPageSession?.checkpoint();broadcastStudioApiChange();
            apiById('apiBackupMessage').textContent=`已恢复 ${data.total} 项配置。导入前备份：${data.rollback_backup}（使用本次备份密码）。`;
            apiBackupReady=false;
        }else{
            if(password.length<8)throw Error('备份密码至少 8 个字符');
            const response=await fetch('/api/providers/backup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password,include_secrets:apiById('apiBackupIncludeSecrets').checked,save_local:apiBackupMode==='backup'})});
            if(!response.ok){const data=await response.json();throw Error(data.detail||'备份失败');}
            const blob=await response.blob(),url=URL.createObjectURL(blob),link=document.createElement('a');
            link.href=url;link.download=(response.headers.get('Content-Disposition')||'').match(/filename="([^"]+)"/)?.[1]||'shiyin-api.backup';
            link.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
            apiById('apiBackupMessage').textContent=apiBackupMode==='backup'?'已保存本机备份，并下载加密备份文件。':'已下载加密配置文件，请保留备份密码。';
        }
    }catch(error){apiById('apiBackupMessage').textContent=error.message;}
    finally{apiBackupWorking(false);}
}
document.addEventListener('DOMContentLoaded',()=>{
    document.body.classList.add('api-cards-page');
    document.querySelector('.provider-order-hint').textContent='单击卡片设为当前分类的默认 API，点击铅笔图标编辑配置。';
    document.querySelectorAll('[data-api-category]').forEach(button=>button.addEventListener('click',()=>{clearTimeout(apiCardClickTimer);apiCategory=button.dataset.apiCategory;renderProviderList();}));
    apiById('apiCatalogSearch').addEventListener('input',renderProviderList);
    providerList.addEventListener('keydown',event=>{if(['Enter',' '].includes(event.key)&&event.target.matches('[data-config-id]')){event.preventDefault();void setCardDefault(event.target.dataset.configId);}});
    providerList.addEventListener('click',event=>{
        const action=event.target.closest('[data-card-action]'),card=event.target.closest('[data-config-id]');
        if(!card)return;
        event.stopPropagation();clearTimeout(apiCardClickTimer);
        if(action){
            if(action.dataset.cardAction==='edit')selectProvider(card.dataset.configId);
            else{selectedId=card.dataset.configId;void deleteProvider();}
        }else if(event.detail===0){void setCardDefault(card.dataset.configId);}
        else if(event.detail===1){apiCardClickTimer=setTimeout(()=>void setCardDefault(card.dataset.configId),400);}
    });
    providerList.addEventListener('dblclick',event=>{
        const card=event.target.closest('[data-config-id]');
        if(!card?.querySelector('[data-card-action="edit"]')||event.target.closest('[data-card-action]'))return;
        event.preventDefault();selectProvider(card.dataset.configId);
    });
    document.querySelectorAll('[data-api-backup-tab]').forEach(button=>button.addEventListener('click',()=>{if(!apiBackupBusy)openApiBackup(button.dataset.apiBackupTab);}));
    ['apiBackupFile','apiBackupPassword'].forEach(id=>apiById(id).addEventListener('input',()=>{apiBackupReady=false;apiById('apiBackupPreview').hidden=true;if(apiBackupMode==='import')apiById('apiBackupConfirmBtn').disabled=true;}));
    document.addEventListener('keydown',event=>{if(event.key==='Escape'){if(!apiById('apiBackupOverlay').hidden)closeApiBackup();else if(!document.querySelector('.picker-overlay[style*="flex"],.rh-workflow-editor-overlay.open'))closeProviderEditor();}});
    document.addEventListener('keydown',event=>{
        if(event.key!=='Tab'||document.querySelector('.picker-overlay[style*="flex"],.rh-workflow-editor-overlay.open'))return;
        const modal=!apiById('apiBackupOverlay').hidden?apiById('apiBackupOverlay'):apiEditorOpen?settingsContent:null;
        if(!modal)return;
        const focusable=[...modal.querySelectorAll('button,input,select,textarea,a[href],[tabindex="0"]')].filter(el=>!el.disabled&&el.getClientRects().length);
        if(!focusable.length)return;
        if(event.shiftKey&&document.activeElement===focusable[0]){event.preventDefault();focusable.at(-1).focus();}
        else if(!event.shiftKey&&document.activeElement===focusable.at(-1)){event.preventDefault();focusable[0].focus();}
    });
    renderProviderList();
});
