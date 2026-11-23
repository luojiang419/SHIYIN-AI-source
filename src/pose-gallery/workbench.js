import {buildRecipePrompt, STYLE_PRESETS, stitchRecipeCanvas} from './upstream-recipe';
import {builtinPoses} from './poses';
import {parameterMarkup, setParameter, capabilityError} from './model-parameters';
import {openImageViewer} from './viewer';
import {saveReferenceSnapshot,loadReferenceSnapshot,pruneReferenceSnapshots} from './reference-snapshots';
import {COSTUME_SOURCES,SOURCE_INFO,EXTENDED,isGalleryUrl,selectCostumeView,recipeSnapshot,pixaiProvider,PIXAI_MODELS} from './extended-library';
import {initializeGallerySync, gallerySyncMarkup, updateGallerySync, gallerySyncActive, startGallerySync, localGalleryReference} from './offline-library';
import '../../static/js/canvas-generation-wait.js';

const LIBRARY='/static/assets/pose-gallery/library/';
const LABELS={portrait:'人物',costume:'服装',pose:'姿势',extra:'补充参考'};
const ROLES={portrait:'subject',costume:'full_garment',pose:'pose',extra:'style'};
const activeTask=()=>['submitting','queued','running','jimeng_pending','recovery_pending'].includes(state.task?.status)||state.task?.pixai&&state.task.status==='failed';
const empty=()=>({portrait:null,costume:null,pose:null,extraImages:[]});
let host,ready=false,key='',providers=[],gallery={portrait:[],costume:[],pose:[]},media=[],poses=[];
let state={recipe:empty(),uploads:[],style:'none',provider:'',model:'',parameters:{},ratio:'3:4',resolution:'1k',instruction:'',task:null,history:[],result:null};
let role='portrait',source='gallery',category='',angle='',query='',page=0,busy=false,polling=false,uploading=false,message='',error=false,composing=false;
let historyPage=0,outputSignature='',elapsedTimer=null,costumeSource='',extendedErrors={},extendedLoading=false;
const extendedRows={};
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const safeUrl=v=>isGalleryUrl(v)||typeof v==='string'&&(/^(\/assets\/|\/output\/|\/static\/assets\/|\/api\/pose-gallery\/files\/)/.test(v)&&!v.includes('..')||/^data:image\/(png|jpeg|webp);base64,/.test(v));
const url=v=>safeUrl(v)?v:'';
async function api(path,options){
    const res=await fetch(path,options),data=await res.json().catch(()=>({}));
    if(!res.ok){const e=new Error(typeof data.detail==='string'?data.detail:`请求失败（${res.status}）`);e.status=res.status;throw e;}
    return data;
}
const post=(path,data)=>api(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
function selectedDetail(){
    const provider=providers.find(p=>p.id===state.provider);
    return provider?.image_model_details?.find(m=>m.id===(state.model||provider.image_models[0]));
}
async function discoverModels(providerId){
    if(!providerId)return;
    const provider=providers.find(p=>p.id===providerId);
    if(pixaiProvider(provider)||provider?.protocol&&provider.protocol!=='openai')return;
    try{
        const data=await api('/api/runtime/image-models/'+encodeURIComponent(providerId),{signal:AbortSignal.timeout(7000)});
        if(data.provider){providers=providers.map(p=>p.id===providerId?data.provider:p);draw();}
    }catch(e){if(state.provider===providerId)notify(e.message,true);}
}
function save(){
    if(!key)return;
    try{localStorage.setItem(key,JSON.stringify(state));}
    catch(_){message='浏览器存储空间不足，请保留任务编号，生成结果仍会保存到作品管理。';error=true;}
}
function notify(text,bad=false){message=text;error=bad;draw();}
function normalize(item,type,offline=false){
    const path=p=>isGalleryUrl(p)?p:p?(offline?'/api/pose-gallery/files/':LIBRARY)+p.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/'):'';
    return {...item,url:path(item.原图),thumb:path(item.缩略图),name:item.标题||item.服装名称||item.姿势名称||item.id,
        category:item.体系||item.分类||item.分区||'',angle:item.角度||'',collection:type};
}
function scanMedia(data,label){
    const out=[],seen=new Set();
    function walk(value,depth=0){
        if(!value||typeof value!=='object'||depth>12)return;
        if(Array.isArray(value)){value.forEach(x=>walk(x,depth+1));return;}
        const u=value.url||value.image_url;
        if(safeUrl(u)&&!seen.has(u)&&!/^data:/.test(u)&&!(/video|audio/.test(value.media_type||value.kind||'')||/\.(mp4|mov|webm|mp3|wav)(\?|$)/i.test(u))){
            seen.add(u);out.push({id:label+':'+(value.id||u),url:u,thumb:u,name:value.name||value.title||'参考图片',category:label});
        }
        ['library','libraries','categories','items','files','works','folders','children'].forEach(k=>walk(value[k],depth+1));
    }
    walk(data);return out;
}
async function reload(){
    const paths=['/api/runtime/providers','/api/asset-library','/api/local-assets?limit=500','/api/works?media_type=image&limit=200'];
    // 作品/素材只是附加来源；请求挂起必须有界，不能一直卡住工作台。
    const results=await Promise.allSettled(paths.map(p=>api(p,{signal:AbortSignal.timeout(8000)})));
    if(results[0].status==='rejected')throw results[0].reason;
    providers=(results[0].value.providers||[]).filter(p=>p.enabled!==false&&p.image_models?.length);
    media=results.slice(1).flatMap((r,i)=>r.status==='fulfilled'?scanMedia(r.value,['服装素材','本地素材','作品'][i]):[]);
    const failed=results.slice(1).filter(r=>r.status==='rejected').length;
    if(state.provider&&!providers.some(p=>p.id===state.provider)){state.provider='';state.model='';state.parameters={};save();}
    if(state.provider&&state.provider!=='local-qwen-image')await discoverModels(state.provider);
    notify(failed?`模型目录已更新，${failed}个素材来源暂不可用，可稍后刷新。`:'已更新当前 API 目录与本机素材。',!!failed);
}
async function loadGallery(){
    const local=await initializeGallerySync({api,root:()=>host,catalogs:data=>{
        for(const type of ['portrait','costume','pose'])if(data[type])gallery[type]=data[type].map(item=>normalize(item,type,true));
        mergeExtended();
        for(const type of ['portrait','costume','pose'])if(state.recipe[type]?.collection){
            const updated=gallery[type].find(item=>item.id===state.recipe[type].id);
            if(updated){
                if(type==='pose'&&state.recipe[type].useDepth){
                    const depth=p=>p.replace('/img/','/img/depth/').replace('/thumbs/','/thumbs/depth/').replace(/\.(png|jpe?g|webp)$/i,'.webp');
                    state.recipe[type]={...updated,useDepth:true,originalUrl:updated.url,originalThumb:updated.thumb,url:depth(updated.url),thumb:depth(updated.thumb)};
                }else state.recipe[type]=updated;
            }
        }
    },refreshed:()=>{page=0;save();drawLibrary();}});
    const results=local?[]:await Promise.allSettled(['portrait','costume','pose'].filter(type=>!gallery[type].length).map(async type=>{
        const data=await api(LIBRARY+'data/'+type+'-zh.json');gallery[type]=data.map(x=>normalize(x,type));
    }));
    if(results.some(r=>r.status==='rejected'))message='部分上游图库未安装，可使用本机素材、上传参考与原创姿势。';
    mergeExtended();drawLibrary();
    void loadExtended();
}
function mergeExtended(){gallery.costume=[...gallery.costume.filter(x=>!EXTENDED.includes(x.source)),...Object.values(extendedRows).flat()];}
async function loadExtended(){
    if(extendedLoading)return;extendedLoading=true;
    await Promise.allSettled(EXTENDED.map(async id=>{
        try{const rows=await api('/api/pose-gallery/extended/catalog/'+id,{signal:AbortSignal.timeout(85000)});
            if(!Array.isArray(rows))throw new Error('扩展目录响应无效');
            extendedRows[id]=rows.map(x=>normalize(x,'costume',true));delete extendedErrors[id];
        }catch(e){extendedErrors[id]=e.message;}
        mergeExtended();drawLibrary();
    }));
    extendedLoading=false;drawLibrary();
}
async function init(){
    try{
        const account=(await api('/api/account/me')).account;
        if(!account?.id&&!account?.account_id)throw new Error('请登录后打开角色合成工作台');
        key='shiyin-role-studio-v1:'+(account.account_id||account.id);
        try{
            const s=JSON.parse(localStorage.getItem(key)||'null');
            if(s){state={...state,...s,recipe:{...empty(),...s.recipe}};state.uploads=(s.uploads||[]).filter(x=>safeUrl(x.url));state.history=(s.history||[]).filter(x=>safeUrl(x.url)).slice(0,24);}
        }catch(_){}
        poses=builtinPoses();
        // 图库无需等待作品扫描、模型或其他本机素材，先独立显示可用参考。
        await Promise.all([reload().catch(e=>notify(e.message,true)),loadGallery()]);
        ready=true;
        if(state.task?.pixai&&state.task.status==='failed'){message='PixAI 原任务尚未确认保存，可恢复查询；请先核对云端任务再重新生成。';error=true;}
        if(state.task?.status==='submitting'){
            // POST响应丢失时只查持久任务列表，以本地请求标识找回任务；绝不自动重发。
            await recoverSubmission();
        }
        draw();
        if(state.task?.id&&['queued','running','jimeng_pending','recovery_pending'].includes(state.task.status))void poll();
    }catch(e){notify(e.message,true);}
}
async function refresh(){
    if(!ready)await init();
    else await Promise.all([reload().catch(e=>notify(e.message,true)),loadGallery()]);
}
function recipe(){
    const ref=(item,type)=>item?{...item,source:item.collection?undefined:'upload',原图:item.url,预览图:item.url,缩略图:item.thumb||item.url,
        标题:item.name,发型名称:item.发型名称||'',发长:item.发长||'',分类:item.category||'',服装名称:item.name,姿势名称:item.name,角度:item.angle||'正面'}:null;
    return {portrait:ref(state.recipe.portrait,'portrait'),costume:ref(state.recipe.costume,'costume'),pose:ref(state.recipe.pose,'pose'),extraImages:state.recipe.extraImages};
}
function prompt(){
    const r=recipe();let text=buildRecipePrompt(r,state.style);
    if(state.instruction.trim())text+='\n补充要求：'+state.instruction.trim();
    return text;
}
function entries(){return ['portrait','costume','pose'].flatMap(r=>state.recipe[r]?[{...state.recipe[r],role:r}]:[]).concat((state.recipe.extraImages||[]).map(x=>({...x,role:'extra'})));}
function choices(){
    if(source==='gallery')return gallery[role]||[];
    if(source==='poses')return poses;
    if(source==='uploads')return state.uploads;
    return media.filter(x=>source==='media'||x.category===source);
}
function filtered(){return choices().filter(x=>(role!=='costume'||source!=='gallery'||!costumeSource||(x.source||'gia')===costumeSource)&&(!category||x.category===category)&&(!angle||x.angle===angle)&&(!query||[x.name,x.category,x.检索,x.id].join(' ').toLowerCase().includes(query.toLowerCase())));}
const btn=(action,label,extra='')=>`<button class="pg-btn" type="button" data-pg="${action}" ${extra}>${label}</button>`;
const option=(value,label,selected)=>`<option value="${esc(value)}" ${value===selected?'selected':''}>${esc(label)}</option>`;
function libraryHtml(){
    const all=choices().filter(x=>role!=='costume'||!costumeSource||(x.source||'gia')===costumeSource),categories=[...new Set(all.map(x=>x.category).filter(Boolean))];
    const items=filtered(),pages=Math.max(1,Math.ceil(items.length/48));page=Math.min(page,pages-1);
    return `<div class="pg-tabs">${Object.entries(LABELS).map(([id,name])=>btn('role',name,`data-role="${id}" aria-pressed="${role===id}"`)).join('')}</div>
    <label class="pg-field">参考来源<select data-pg-field="source">${[['gallery','上游参考图库'],['media','全部本机素材'],['服装素材','服装素材'],['本地素材','本地素材'],['作品','已有作品'],['uploads','本工作台上传'],['poses','原创姿势示意']].map(([id,label])=>option(id,label,source)).join('')}</select></label>
    ${role==='costume'&&source==='gallery'?`<label class="pg-field">服装来源<select data-pg-field="costumeSource">${option('','全部来源',costumeSource)}${COSTUME_SOURCES.map(([id,label])=>option(id,label,costumeSource)).join('')}</select></label>${costumeSource?`<p class="pg-muted"><a href="${SOURCE_INFO[costumeSource][0]}" target="_blank" rel="noopener noreferrer">${esc(SOURCE_INFO[costumeSource][1])}</a></p>`:''}${Object.keys(extendedErrors).length?`<p class="pg-message error">${esc(Object.keys(extendedErrors).map(id=>COSTUME_SOURCES.find(x=>x[0]===id)?.[1]).join('、'))} 暂未加载</p>${btn('retry-extended','重试扩展图库')}`:''}${extendedLoading?'<p class="pg-muted" role="status">正在加载扩展服装目录…</p>':''}`:''}
    <div class="pg-controls"><label class="pg-field">分类<select data-pg-field="category">${option('','全部分类',category)}${categories.map(x=>option(x,x,category)).join('')}</select></label>${role==='pose'?`<label class="pg-field">角度<select data-pg-field="angle">${['','正面','俯视','仰视','侧面','斜侧'].map(x=>option(x,x||'全部角度',angle)).join('')}</select></label>`:''}</div>
    <label class="pg-field" style="margin-top:12px">搜索<input data-pg-field="query" type="search" value="${esc(query)}" placeholder="名称、分类、关键词"></label>
    <div class="pg-actions">${role!=='extra'?btn('sync-gallery','同步上游图库',gallerySyncActive()?'disabled':''):''}${btn('upload',uploading?'上传中…':`上传${LABELS[role]}`,uploading?'disabled':'')}${btn('random','随机选取')}</div>
    ${role!=='extra'?gallerySyncMarkup():''}
    <p class="pg-muted">${items.length} 张参考 · 点击加入${LABELS[role]}${role==='extra'?'（最多4张）':''}</p>
    <div class="pg-grid">${items.slice(page*48,page*48+48).map(x=>`<button class="pg-card" type="button" data-pg="select" data-id="${esc(x.id)}" aria-pressed="${entries().some(r=>r.id===x.id)}" title="${esc(x.name)}"><img src="${esc(url(x.thumb||x.url))}" loading="lazy" alt="${esc(x.name)}"><span>${esc(x.name)}</span></button>`).join('')}</div>
    ${!items.length?'<div class="pg-empty">暂无符合条件的参考。可切换来源、调整搜索或上传图片。</div>':''}
    <div class="pg-actions" style="margin-top:12px">${btn('previous','上一页',page===0?'disabled':'')}<span class="pg-muted">${page+1} / ${pages}</span>${btn('next','下一页',page>=pages-1?'disabled':'')}</div>`;
}
function drawLibrary(){const panel=host?.querySelector('[data-pg-library]');if(panel)panel.innerHTML=libraryHtml();updateGallerySync();}
function updateElapsed(){
    if(document.hidden||host?.hidden)return;
    const elapsed=Math.max(0,Math.floor((Date.now()-(state.task?.started||Date.now()))/1000));
    const timer=host?.querySelector('[data-pg-elapsed]');
    if(timer)timer.textContent=String(Math.floor(elapsed/60)).padStart(2,'0')+':'+String(elapsed%60).padStart(2,'0');
}
function renderOutput(){
    const panel=host?.querySelector('.pg-output-panel');if(!panel)return;
    panel.dataset.taskStatus=state.task?.status||'idle';
    const generating=busy||(activeTask()&&!error);
    const phase=window.CanvasGenerationWait.phase(state.task||{status:'running'});
    const pages=Math.max(1,Math.ceil(state.history.length/4));historyPage=Math.min(historyPage,pages-1);
    const html=`<div class="pg-output-body">
    <div class="pg-result-stage" aria-busy="${generating}">
    ${state.result?.url?`<img class="pg-result" src="${esc(url(state.result.url))}" alt="合成结果" data-pg="preview" role="button" tabindex="0" aria-label="全屏浏览合成图片">`:'<div class="pg-empty">选择参考，开始合成</div>'}
    ${generating?`<div class="pg-generation-overlay" role="status" aria-live="polite"><div class="pg-generation-art generation-wait-host">${window.CanvasGenerationWait.markup({kind:'image',phase})}</div><span class="pg-generation-time" data-pg-elapsed>00:00</span></div>`:''}
    </div>
    ${error?`<div class="pg-message error" role="alert">${esc(message)}</div>`:''}
    ${state.task?.status==='submitting'&&error?`<div class="pg-recovery-actions">${btn('recover','重新查询已提交任务')}${btn('acknowledge','已核对作品与任务，解除提交锁')}</div>`:''}
    ${state.task?.id&&['jimeng_pending','recovery_pending'].includes(state.task.status)||error&&activeTask()&&state.task?.id?`<div class="pg-recovery-actions">${btn('poll','查询任务进度')}</div>`:''}
    ${state.task?.pixai&&error&&state.task.id?`<div class="pg-recovery-actions">${btn('pixai-recover','恢复 PixAI 原任务')}${btn('pixai-remote','输入云端编号恢复')}${btn('acknowledge','已核对云端，解除提交锁')}</div>`:''}
    ${state.result?.url?`<p class="pg-result-meta" title="${esc(state.result.provider||'')} · ${esc(state.result.model||'')}">${esc(state.result.provider||'')} · ${esc(state.result.model||'')}</p><div class="pg-result-actions"><a class="pg-btn" href="${esc(url(state.result.url))}" download>下载原图</a>${btn('compare','对比提交参考',state.result.referenceKey||state.result.references?.length?'':'disabled')}${btn('reuse','用作人物参考')}${btn('works','打开作品管理')}</div>`:''}
    ${state.history.length?`<div class="pg-history-head"><h2>最近合成</h2>${pages>1?`<div>${btn('history-previous','‹','aria-label="上一页合成记录"')}<span>${historyPage+1}/${pages}</span>${btn('history-next','›','aria-label="下一页合成记录"')}</div>`:''}</div><div class="pg-history">${state.history.slice(historyPage*4,historyPage*4+4).map((x,i)=>`<button type="button" data-pg="history" data-index="${historyPage*4+i}" aria-pressed="${x.id===state.result?.id}" title="${esc(x.model)}"><img src="${esc(url(x.url))}" loading="lazy" alt="历史作品 ${historyPage*4+i+1}"></button>`).join('')}</div>`:''}
    </div>`;
    // 轮询只更新状态变化，保留相同SVG节点与预览，不周期性重启动画。
    if(outputSignature!==html||!panel.firstElementChild){panel.innerHTML=html;outputSignature=html;}
    updateElapsed();
}
function draw(){
    if(!host)return;
    const scrolls=[...host.querySelectorAll('.pg-scroll')].map(e=>e.scrollTop);
    const focused=host.contains(document.activeElement)?document.activeElement:null;
    const focusField=focused?.dataset.pgField,focusStart=focused?.selectionStart,focusEnd=focused?.selectionEnd;
    const openPrompt=host.querySelector('details:has([data-pg-prompt])')?.open;
    const previousOutput=host.querySelector('.pg-output-panel');
    const p=providers.find(p=>p.id===state.provider),models=p?.image_models||[];
    const detail=selectedDetail(),capability=capabilityError(detail,entries().length);
    host.innerHTML=`<div class="pg-layout">
    <section class="pg-panel pg-library-panel"><header><h2>参考图库</h2><span class="pg-muted">选材</span></header><div class="pg-scroll" data-pg-library>${libraryHtml()}</div></section>
    <section class="pg-panel"><header><h2>合成配方</h2><span class="pg-muted">${entries().length} 张参考</span></header><div class="pg-scroll">
    <div class="pg-slots">${['portrait','costume','pose'].map(r=>{const x=state.recipe[r],label=`${x?'替换':'上传'}${LABELS[r]}图片`;return `<div class="pg-slot ${role===r?'active':''}" data-pg="upload" data-role="${r}"><button class="pg-slot-upload" type="button" data-pg="upload" data-role="${r}" aria-label="${label}" title="点击${label}" ${uploading?'disabled':''}><span class="pg-slot-title">${LABELS[r]}</span>${x?`<img src="${esc(url(x.thumb||x.url))}" alt="${esc(x.name)}">`:'<span class="pg-add">＋</span>'}</button>${btn('random-slot','随机'+LABELS[r],`data-role="${r}" aria-label="随机替换${LABELS[r]}"`)}${x?`<button class="pg-remove" type="button" data-pg="remove" data-role="${r}">移除</button>`:''}</div>`;}).join('')}</div>
    <div class="pg-actions">${btn('role','添加补充参考','data-role="extra"')}${btn('random-recipe','随机整套')}${btn('collage','下载参考拼图')}${state.recipe.pose?.collection==='pose'?btn('depth',state.recipe.pose.useDepth?'切回白模姿势':'使用姿势深度图'):''}</div>
    ${state.recipe.costume?.views?.length?`<label class="pg-field">服装视角<select data-pg-field="costumeView">${state.recipe.costume.views.map(v=>option(v.id,v.label,state.recipe.costume.selectedView||'front')).join('')}</select></label>`:''}
    <div class="pg-extras">${state.recipe.extraImages.map((x,i)=>`<div class="pg-extra"><img src="${esc(url(x.url))}" alt=""><span>图${entries().filter(x=>x.role!=='extra').length+i+1} ${esc(x.name)}</span><button type="button" data-pg="remove-extra" data-index="${i}" aria-label="移除补充参考">×</button></div>`).join('')}</div>
    <label class="pg-field">画面风格<select data-pg-field="style">${Object.entries(STYLE_PRESETS).map(([id,x])=>option(id,x.label,state.style)).join('')}</select></label>
    <label class="pg-field">图片 API<select data-pg-field="provider">${option('','跟随当前软件默认配置',state.provider)}${providers.map(p=>option(p.id,p.name+(p.image_generation_ready===false?'（未就绪）':''),state.provider)).join('')}</select></label>
    <label class="pg-field">图片模型 / 工作流<select data-pg-field="model">${option('','使用平台默认模型',state.model)}${models.map(m=>{const d=p.image_model_details?.find(x=>x.id===m);return option(m,(d?.metadata.family?d.metadata.family+' · ':'')+(PIXAI_MODELS.includes(m)?['Tsubaki.3','Tsubaki.3 Flash'][PIXAI_MODELS.indexOf(m)]:d?.display_name||m)+(d?.metadata.ready===false?'（资源未就绪）':''),state.model);}).join('')}</select></label>
    ${pixaiProvider(p)?'<p class="pg-muted">PixAI 需人物、服装、姿势各一张；支持 1K / 2K。任务与作品继续保存在当前账号。</p>':''}
    ${capability?`<p class="pg-message error" role="alert">${esc(capability)}</p>`:''}
    ${detail?.metadata.reference_mode==='style'?'<p class="pg-muted">此模型使用风格参考；人物、服装与姿势还原程度取决于模型能力。</p>':''}
    ${pixaiProvider(p)?`<div class="pg-controls"><label class="pg-field">PixAI 模式<select data-pg-field="pixaiMode" ${(state.model||models[0])==='2050048243034896798'?'disabled':''}>${option('default','模型默认',state.pixaiMode||'default')}${option('ultra','Ultra（需账号支持）',state.pixaiMode)}</select></label><label class="pg-field">随机种子<input type="number" min="0" max="9007199254740991" step="1" data-pg-field="pixaiSeed" value="${esc(state.pixaiSeed||'')}" placeholder="留空随机"></label></div>${(state.model||models[0])==='2024383379556065549'?`<label class="pg-field">负向提示词<textarea data-pg-field="pixaiNegative" maxlength="4096">${esc(state.pixaiNegative||'')}</textarea></label>`:''}`:''}
    <div class="pg-controls"><label class="pg-field">画幅<select data-pg-field="ratio">${['1:1','3:4','4:3','9:16','16:9','2:3','3:2','custom'].map(x=>option(x,x==='custom'?'自定义尺寸':x,state.ratio)).join('')}</select></label>${state.ratio==='custom'?`<label class="pg-field">宽（像素）<input type="number" min="64" max="4096" step="1" data-pg-field="width" value="${esc(state.width||512)}"></label><label class="pg-field">高（像素）<input type="number" min="64" max="4096" step="1" data-pg-field="height" value="${esc(state.height||512)}"></label>`:`<label class="pg-field">分辨率<select data-pg-field="resolution">${['1k','2k','4k'].map(x=>option(x,x.toUpperCase(),state.resolution)).join('')}</select></label>`}</div>
    ${detail?.metadata.parameters?`<div class="pg-controls pg-model-parameters">${parameterMarkup(detail.metadata.parameters,state.parameters||{})}</div>`:''}
    <label class="pg-field" style="margin-top:12px">补充要求<textarea data-pg-field="instruction" maxlength="4000" placeholder="例如：米色摄影棚背景，保留人物面容及服装细节">${esc(state.instruction)}</textarea></label>
    <details ${openPrompt?'open':''}><summary class="pg-muted">查看实际合成提示词（按图1、图2…发送）</summary><pre class="pg-prompt" data-pg-prompt>${esc(prompt())}</pre>${btn('copy','复制提示词')}</details>
    <button class="pg-btn primary" style="width:100%;margin-top:14px" type="button" data-pg="generate" ${!ready||busy||uploading||!entries().length||activeTask()||capability?'disabled':''}>${busy?'正在生成…':activeTask()?'等待当前任务完成':'生成图片 · 自动保存到作品管理'}</button>
    </div></section>
    <section class="pg-panel pg-output-panel" aria-label="合成作品"></section></div>
    <div class="pg-footer">改编自 <a href="https://github.com/anhao/ai-pose-gallery-zh" target="_blank" rel="noopener noreferrer">AI Pose Gallery 中文版</a> · 图库仅供个人非商业使用，图片权利归原作者。代码与素材许可见 <a href="/static/assets/pose-gallery/LICENSE" target="_blank" rel="noopener">许可说明</a>。</div>
    <input type="file" data-pg-upload accept="image/png,image/jpeg,image/webp" ${role==='extra'?'multiple':''} hidden>`;
    if(previousOutput)host.querySelector('.pg-output-panel').replaceWith(previousOutput);
    renderOutput();
    updateGallerySync();
    host.querySelectorAll('.pg-scroll').forEach((e,i)=>e.scrollTop=scrolls[i]||0);
    if(focusField){const el=host.querySelector(`[data-pg-field="${focusField}"]`);el?.focus({preventScroll:true});if(el?.setSelectionRange&&focusStart!==null&&focusStart!==undefined)el.setSelectionRange(focusStart,focusEnd);}
}
function select(item){
    if(role==='extra'){
        if(state.recipe.extraImages.length>=4)return notify('最多添加4张补充参考，请先移除一张。',true);
        state.recipe.extraImages.push({...item,name:item.name||'补充参考'});
    }else state.recipe[role]={...item};
    save();draw();
}
async function upload(files,targetRole=role){
    if(uploading||!files?.length)return;
    uploading=true;notify('正在保存参考图片…');
    try{
        const valid=[...files].filter(f=>/^image\/(png|jpeg|webp)$/.test(f.type));
        if(!valid.length)throw new Error('请上传 PNG、JPEG 或 WebP 图片');
        if(valid.some(f=>f.size>50*1024*1024))throw new Error('单张图片不能超过50MB');
        const form=new FormData();valid.slice(0,targetRole==='extra'?4-state.recipe.extraImages.length:1).forEach(f=>form.append('files',f));
        const data=await api('/api/ai/upload',{method:'POST',body:form});
        for(const x of data.files||[]){
            if(!safeUrl(x.url))continue;
            const item={id:crypto.randomUUID(),name:x.name||'上传参考',url:x.url,thumb:x.url,category:'上传'};
            state.uploads=[item,...state.uploads].slice(0,100);
            if(targetRole==='extra')state.recipe.extraImages.push(item);else state.recipe[targetRole]=item;
        }
        source='uploads';category='';query='';page=0;save();notify('参考图片已保存。');
    }catch(e){notify(e.message,true);}finally{uploading=false;draw();}
}
function dimensions(){
    if(state.ratio==='custom'){
        const w=Number(state.width||512),h=Number(state.height||512);
        if(!Number.isInteger(w)||!Number.isInteger(h)||w<64||h<64||w>4096||h>4096||Math.max(w,h)/Math.min(w,h)>4)throw new Error('自定义宽高须为64～4096的整数，画幅比例不超过4:1');
        return w+'x'+h;
    }
    const sizes={'1:1':[1024,1024],'3:4':[768,1024],'4:3':[1024,768],'9:16':[576,1024],'16:9':[1024,576],'2:3':[682,1024],'3:2':[1024,682]};
    const factor={'1k':1,'2k':2,'4k':4}[state.resolution]||1;
    return (sizes[state.ratio]||sizes['3:4']).map(x=>x*factor).join('x');
}
async function persistBuiltins(){
    for(const item of entries()){
        if(!item.builtin||!item.url.startsWith('data:'))continue;
        const data=await post('/api/ai/upload-base64',{name:item.name+'.png',content_type:'image/png',data:item.url});
        const saved=data.files?.[0];if(!saved?.url)throw new Error('姿势示意保存失败');
        if(item.role==='extra')state.recipe.extraImages.find(x=>x.id===item.id).url=saved.url;else state.recipe[item.role].url=saved.url;
    }
}
async function generate(){
    if(busy||uploading||!entries().length||activeTask())return;
    busy=true;notify('正在准备参考与生图任务…');
    try{
        const selectedProvider=providers.find(p=>p.id===state.provider);
        if(pixaiProvider(selectedProvider)&&(entries().length!==3||!state.recipe.portrait||!state.recipe.costume||!state.recipe.pose||!PIXAI_MODELS.includes(state.model||selectedProvider.image_models[0])||!['1k','2k'].includes(state.resolution)||state.ratio==='custom'))throw new Error('PixAI 请选择 Tsubaki.3 / Flash，人物、服装、姿势各一张，预设画幅和 1K / 2K');
        if(pixaiProvider(selectedProvider)&&state.pixaiSeed!==''&&state.pixaiSeed!=null&&(!Number.isSafeInteger(Number(state.pixaiSeed))||Number(state.pixaiSeed)<0))throw new Error('随机种子须为非负安全整数');
        const capability=capabilityError(selectedDetail(),entries().length);
        if(capability)throw new Error(capability);
        if([...host.querySelectorAll('[data-pg-param]')].some(el=>!el.reportValidity()))throw new Error('请检查生成参数范围');
        await persistBuiltins();
        const parameters=structuredClone(state.parameters||{}),count=parameters.n||1;delete parameters.n;
        const generation={prompt:prompt(),provider_id:state.provider,model:state.model,size:dimensions(),quality:'auto',n:count,auto_optimize_prompt:false,generation_parameters:parameters};
        const generationContext={source:'pose-gallery-workbench',style:state.style,aspect_ratio:state.ratio,resolution:state.resolution};
        const references=await Promise.all(entries().map((x,i)=>localGalleryReference({url:x.url,name:x.name,role:ROLES[x.role],asset_index:i+1,role_label:LABELS[x.role]})));
        const requestId=crypto.randomUUID(),referenceKey=key+':'+requestId;
        await saveReferenceSnapshot(referenceKey,recipeSnapshot(entries()).map((item,i)=>({...item,url:references[i].url})));
        state.task={status:'submitting',requestId,started:Date.now(),referenceKey,references:recipeSnapshot(entries()),pixai:pixaiProvider(selectedProvider)};save();draw();
        const payload={...generation,
            reference_images:references,
            prompt_context:{...generationContext,pose_gallery_request_id:requestId,pose_gallery_options:{ratio:state.ratio,resolution:state.resolution,mode:(state.model||selectedProvider?.image_models?.[0])==='2050048243034896798'?'default':state.pixaiMode||'default',seed:state.pixaiSeed===''||state.pixaiSeed==null?undefined:Number(state.pixaiSeed),negative:state.pixaiNegative||''}}};
        const task=await post('/api/online-image-tasks',payload);
        state.task={...state.task,id:task.task_id||task.id,status:task.status||'queued'};save();
        notify('任务已提交，生成期间可以切换标签或刷新页面。');void poll();
    }catch(e){
        if(state.task?.status==='submitting'){
            if(e.status&&e.status<500){state.task.status='failed';save();notify(e.message,true);}
            else notify('提交结果暂不确定，请查询已提交任务或到作品管理核对。不会自动重新提交。'+e.message,true);
        }else notify(e.message,true);
        busy=false;draw();
    }
}
async function recoverSubmission(){
    if(state.task?.status!=='submitting')return;
    const data=await api('/api/online-image-tasks?limit=200');
    const match=(data.tasks||[]).find(t=>(t.request?.prompt_context||t.prompt_context)?.pose_gallery_request_id===state.task.requestId);
    if(match){state.task={...state.task,id:match.task_id||match.id,status:match.status};save();if(match.status==='succeeded')complete(match);else if(match.status==='failed')notify(match.error||'任务失败',true);else void poll();}
    else notify('暂未找到提交记录。请检查作品管理及稍后查询；核对后可解除提交锁再手动生成。',true);
}
function complete(task){
    const r=task.result||{},images=r.images||[];
    if(!images.length){notify('任务已结束但没有返回图片，请检查作品管理。',true);return;}
    const history=images.filter(safeUrl).map((u,i)=>({id:(task.task_id||task.id)+'-'+i,url:u,model:r.model||task.model||'',provider:r.provider_name||r.provider_id||task.provider_id||'',created:Date.now(),referenceKey:state.task?.referenceKey,references:state.task?.references||[]}));
    state.result=history[0];state.history=[...history,...state.history.filter(x=>!history.some(h=>h.id===x.id))].slice(0,24);historyPage=0;save();
    void pruneReferenceSnapshots(key+':',state.history.map(x=>x.referenceKey).filter(Boolean)).catch(()=>{});
    notify('生成完成，已自动保存到作品管理。');
    try{window.parent.postMessage({type:'works-updated'},location.origin);}catch(_){}
}
async function poll(){
    if(polling||!state.task?.id)return;
    polling=true;busy=true;draw();
    try{
        const id=state.task.id;
        for(let i=0;i<600;i++){
            let task;
            try{task=await api('/api/online-image-tasks/'+encodeURIComponent(id));}
            catch(e){if(e.status===404){state.task.status='missing';save();}throw e;}
            state.task.status=task.status;save();
            if(task.status==='succeeded'){complete(task);break;}
            if(['failed','cancelled','interrupted'].includes(task.status))throw new Error(task.error||'生成任务已停止');
            if(['jimeng_pending','recovery_pending'].includes(task.status)){notify(task.message||'云端仍在排队，请稍后查询进度。');break;}
            message='正在合成图片，结果会自动保存到作品管理。';error=false;renderOutput();
            await new Promise(resolve=>setTimeout(resolve,2500));
        }
    }catch(e){notify(e.message+'；任务不会自动重新提交，可稍后查询进度。',true);}
    finally{polling=false;busy=false;draw();}
}
function download(href,name){const a=document.createElement('a');a.href=href;a.download=name;a.click();}
async function click(event){
    const el=event.target.closest('[data-pg]');if(!el||!(host.contains(el)||document.getElementById('poseGalleryHeaderActions')?.contains(el))||el.disabled)return;
    const action=el.dataset.pg;
    try{
        if(action==='role'){role=el.dataset.role;if(role==='extra'&&source==='gallery')source='media';category='';angle='';query='';page=0;draw();}
        if(action==='select'){const x=choices().find(x=>x.id===el.dataset.id);if(x)select(x);}
        if(action==='remove'){state.recipe[el.dataset.role]=null;save();draw();}
        if(action==='remove-extra'){state.recipe.extraImages.splice(Number(el.dataset.index),1);save();draw();}
        if(action==='refresh')await refresh();
        if(action==='clear'){state.recipe=empty();state.instruction='';save();draw();}
        if(action==='retry-extended')await loadExtended();
        if(action==='random-slot'||action==='random-recipe'){
            for(const target of action==='random-recipe'?['portrait','costume','pose']:[el.dataset.role]){
                const list=(gallery[target]||[]).filter(x=>target!=='costume'||!costumeSource||(x.source||'gia')===costumeSource);
                if(list.length)state.recipe[target]={...list[Math.floor(Math.random()*list.length)]};
            }save();draw();
        }
        if(action==='retry-image'){const image=el.closest('.pg-card')?.querySelector('img');if(image){const original=image.dataset.originalSrc||image.src;image.src=original+(original.includes('?')?'&':'?')+'retry='+Date.now();el.remove();}return;}
        if(action==='random'){const list=filtered();if(list.length)select(list[Math.floor(Math.random()*list.length)]);}
        if(action==='depth'){
            const x=state.recipe.pose;x.useDepth=!x.useDepth;
            const changePath=(p,folder)=>x.useDepth?p.replace('/'+folder+'/', '/'+folder+'/depth/').replace(/\.(png|jpe?g)$/i,'.webp'):p.replace('/'+folder+'/depth/','/'+folder+'/');
            if(x.useDepth){x.originalUrl=x.url;x.originalThumb=x.thumb;x.url=changePath(x.url,'img');x.thumb=changePath(x.thumb,'thumbs');}
            else{x.url=x.originalUrl;x.thumb=x.originalThumb;}
            save();draw();
        }
        if(action==='previous'||action==='next'){page+=action==='next'?1:-1;drawLibrary();}
        if(action==='upload'){
            if(uploading)return;
            const targetRole=el.dataset.role||role;
            if(role!==targetRole){role=targetRole;category='';angle='';query='';page=0;}
            draw();
            const input=host.querySelector('[data-pg-upload]');
            input.dataset.role=targetRole;input.click();
        }
        if(action==='sync-gallery'){
            source='gallery';category='';angle='';query='';page=0;
            if(!ready)await init();
            drawLibrary();
            if(ready)await startGallerySync(role);
        }
        if(action==='generate')await generate();
        if(action==='pixai-recover'||action==='pixai-remote'){
            const remote_id=action==='pixai-remote'?window.prompt('输入已在 PixAI 核对的云端任务编号（只查询，不创建新任务）')||'':'';
            if(action==='pixai-remote'&&!remote_id)return;
            await post('/api/pose-gallery/pixai-recover',{task_id:state.task.id,remote_id});error=false;state.task.status='queued';save();void poll();
        }
        if(action==='poll')await poll();
        if(action==='recover')await recoverSubmission();
        if(action==='acknowledge'){state.task=null;busy=false;save();notify('已解除提交锁，可以手动发起新的生成。');}
        if(action==='copy'){await navigator.clipboard.writeText(prompt());notify('已复制提示词。');}
        if(action==='collage')download(await stitchRecipeCanvas(recipe()),'角色合成参考拼图.jpg');
        if(action==='history'){state.result=state.history[Number(el.dataset.index)];save();draw();}
        if(action==='history-previous'||action==='history-next'){const pages=Math.ceil(state.history.length/4);historyPage=(historyPage+(action==='history-next'?1:-1)+pages)%pages;renderOutput();}
        if(action==='reuse'){state.recipe.portrait={id:crypto.randomUUID(),url:state.result.url,name:'合成角色'};save();draw();}
        if(action==='works'){
            const parent=window.parent,button=parent.document.querySelector('[onclick*="\'works\'"]');
            if(button)button.click();else window.open('/static/works.html','_blank','noopener');
        }
        if(action==='compare'){
            const frozen=state.result.referenceKey?await loadReferenceSnapshot(state.result.referenceKey):state.result.references;
            if(!frozen?.length)throw new Error('提交参考快照已被清理，当前结果仍可正常浏览和下载');
            const items=[state.result,...frozen].filter(x=>x&&safeUrl(x.url)).map(x=>({...x,name:x===state.result?'合成结果':LABELS[x.role]+' · '+x.name}));
            openImageViewer({items,index:0,comparison:true,onClose:()=>host.querySelector('[data-pg=compare]')?.focus({preventScroll:true})});
        }
        if(action==='preview'){
            const items=[...state.history,state.result].filter((x,i,list)=>x&&safeUrl(x.url)&&list.findIndex(y=>y?.url===x.url)===i);
            const index=Math.max(0,items.findIndex(x=>x.url===state.result?.url));
            openImageViewer({items,index,onSelect:item=>{state.result=item;save();draw();},onClose:()=>host.querySelector('.pg-result')?.focus({preventScroll:true})});
        }
    }catch(e){notify(e.message,true);}
}
function change(event){
    const parameter=event.target.closest('[data-pg-param]');
    if(parameter){
        setParameter(state.parameters??={},parameter.dataset.pgParam,parameter.value,selectedDetail()?.metadata.parameters||{});save();return;
    }
    const el=event.target;
    if(el.matches('[data-pg-upload]')){void upload(el.files,el.dataset.role||role);return;}
    const f=el.dataset.pgField;if(!f)return;
    if(f==='instruction'){state.instruction=el.value;save();const pre=host.querySelector('[data-pg-prompt]');if(pre)pre.textContent=prompt();return;}
    if(f==='query'){query=el.value;page=0;if(composing||event.isComposing)return;const start=el.selectionStart;drawLibrary();const input=host.querySelector('[data-pg-field=query]');input.focus();if(start!==null)input.setSelectionRange(start,start);return;}
    if(event.type==='input')return;
    if(f==='costumeView'){state.recipe.costume=selectCostumeView(state.recipe.costume,el.value);save();}
    else if(f==='costumeSource'){costumeSource=el.value;category='';query='';page=0;}
    else if(f==='source'){source=el.value;category='';angle='';query='';page=0;}
    else if(f==='category'){category=el.value;page=0;}
    else if(f==='angle'){angle=el.value;page=0;}
    else{state[f]=el.value;if(f==='provider'||f==='model')state.parameters={};if(f==='provider'){state.model='';void discoverModels(state.provider);}save();}
    draw();
}
window.PoseGalleryWorkbench={
    mount(element){
        if(host)return;
        host=element;host.addEventListener('click',click);host.addEventListener('change',change);host.addEventListener('input',change);
        host.addEventListener('error',e=>{const image=e.target;if(image.tagName!=='IMG'||!image.closest('.pg-card')||image.parentElement.querySelector('[data-pg=retry-image]'))return;image.dataset.originalSrc=image.getAttribute('src');const retry=document.createElement('span');retry.className='pg-image-error';retry.dataset.pg='retry-image';retry.textContent='图片未加载 · 点击重试';retry.setAttribute('role','button');retry.tabIndex=0;image.after(retry);},true);
        host.addEventListener('keydown',e=>{if(e.target.matches('.pg-result,.pg-image-error')&&['Enter',' '].includes(e.key)){e.preventDefault();e.target.click();}});
        elapsedTimer=setInterval(updateElapsed,1000);window.addEventListener('pagehide',()=>clearInterval(elapsedTimer),{once:true});
        document.getElementById('poseGalleryHeaderActions')?.addEventListener('click',click);
        document.getElementById('refreshBtn')?.addEventListener('click',()=>{if(!host.hidden)void refresh().catch(e=>notify(e.message,true));});
        host.addEventListener('compositionstart',()=>{composing=true;});host.addEventListener('compositionend',e=>{composing=false;change(e);});
        host.addEventListener('dragover',e=>{if(e.dataTransfer.types.includes('Files'))e.preventDefault();});
        host.addEventListener('drop',e=>{if(e.dataTransfer.files.length){e.preventDefault();void upload(e.dataTransfer.files);}});
        host.addEventListener('paste',e=>{const files=[...e.clipboardData.items].filter(x=>x.type.startsWith('image/')).map(x=>x.getAsFile());if(files.length){e.preventDefault();void upload(files);}});
        message='正在加载图库与当前 API 配置…';draw();void init();
    },
};
