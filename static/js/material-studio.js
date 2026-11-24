import {api,generateImage,outbox} from './material-client.js';
const $=id=>document.getElementById(id);
const ui=window.PlatformUI;
let config, account, gallery, style, reference, received, recipeImage, cursor, serial=0, busy=false;
const memory=new Map();
const status=text=>{$('status').textContent=text;};
function route(){
    const scores=['#scores','#receive'].includes(location.hash);
    $('title').textContent=scores?'作品预评估':'品牌风格创作';
    $('editor').hidden=scores;$('evaluation').hidden=!scores;
    for(const link of document.querySelectorAll('nav a[href^="#"]')){
        if(link.hash===(scores?'#scores':'#styles'))link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');
    }
}
function button(text,fn){
    return ui.button(text,()=>void perform(fn));
}
async function perform(fn){
    if(busy)return;
    busy=true;$('generate').disabled=$('import').disabled=true;
    try{await fn();}catch(e){status(e.message);}finally{busy=false;$('generate').disabled=$('import').disabled=false;}
}
function options(el,items){
    el.replaceChildren(...items.map(([value,text])=>new Option(text,value)));
}
async function refresh(){
    const {items}=await api('/api/platform/material-runs');
    $('results').replaceChildren(...items.map(item=>{
        const card=ui.node('article'),img=ui.node('img');img.src=item.url;img.alt=item.prompt||'生成作品';img.loading='lazy';
        const states={pending:'待审核',approved:'审核通过',rejected:'需修改',archived:'已归档'};
        card.append(img,ui.node('strong',item.prompt||item.model),ui.node('span',[states[item.review_status],item.review_note].filter(Boolean).join(' · ')),button('分析爆款潜力',()=>window.PlatformAssessment.start({workId:item.work_id})));
        return card;
    }));
    if(!items.length)$('results').textContent='暂无作品';
    const saved=await outbox(account,'list').catch(()=>[]);
    for(const item of saved)memory.set(item.id,item);
    $('pending').replaceChildren(...Array.from(memory.values(),item=>button('重试回传 · '+(item.prompt||'图片').slice(0,24),()=>upload(item))));
}
async function upload(item){
    const form=new FormData();form.append('file',item.file,'result');
    status('正在回传原图并登记审核…');
    const result=await api('/api/platform/material-runs/'+item.id+'/result',form);
    await outbox(account,'delete',item).catch(()=>{});memory.delete(item.id);
    await refresh();status('图片已保存，可查看预评估或在作品管理中打开。');
    if(item.assess)await window.PlatformAssessment.start({workId:result.work_id});
}
async function remember(item){
    memory.set(item.id,item);
    await outbox(account,'save',item).catch(()=>status('浏览器无法持久暂存，请保持页面打开直至回传成功。'));
    try{await upload(item);}catch(e){await refresh();throw e;}
}
async function loadGallery(append=false){
    const version=++serial;
    const params=new URLSearchParams({library:$('library').value||'pose',q:$('search').value,offset:append?cursor:0});
    const response=await fetch(gallery+'/api/materials?'+params,{credentials:'omit'});
    if(!response.ok)throw Error('共享图库暂时不可用');
    const page=await response.json();if(version!==serial)return;
    const names={pose:'动作姿势',portrait:'人像颜值',costume:'服装穿搭',lights:'光影',expressions:'表情',scenes:'场景',hair:'发型',props:'道具',furniture:'家具'};
    if(!$('library').options.length){options($('library'),page.libraries.map(key=>[key,names[key]||key]));$('library').value='pose';}
    if(!append)$('gallery').replaceChildren();
    for(const entry of page.items){
        const card=ui.node('button'),img=ui.node('img');img.loading='lazy';img.alt='';img.src=new URL(entry.thumbnail,gallery);
        card.setAttribute('aria-pressed',String(reference?.image===entry.image));
        card.append(img,ui.node('span',entry.title));
        card.onclick=()=>{
            const next=reference?.image===entry.image?null:entry;
            for(const el of $('gallery').children)el.setAttribute('aria-pressed','false');
            reference=next;card.setAttribute('aria-pressed',String(!!next));$('selected').textContent=next?'已选参考 · '+next.title:'';
        };
        $('gallery').append(card);
    }
    cursor=page.next;$('more').hidden=cursor===null;
}
async function generate(){
    const prompt=$('prompt').value.trim();
    if(!prompt||!$('resource').value)throw Error('请输入主题，并选择管理员开放的生成资源');
    status('准备品牌风格与参考素材…');
    const images=[];
    async function addImage(url,credentials){
        const r=await fetch(url,{credentials});if(!r.ok)throw Error('无法读取参考图');images.push(await r.blob());
    }
    if(recipeImage)images.push(recipeImage);
    if(reference)await addImage(new URL(reference.image,gallery),'omit');
    const plan=await api('/api/platform/material-runs',{prompt,resource:$('resource').value,category_id:$('category').value,style:window.PlatformStylePicker.ref(style)});
    for(const url of plan.references)await addImage(url,'same-origin');
    status('正在通过本机网络生成…');
    const file=await generateImage(plan,images);
    await remember({id:plan.id,file,prompt});
}
async function importImage(){
    const file=$('file').files[0]||received?.image;if(!file)throw Error('请选择需要评估的图片');
    const prompt=$('file').files.length?file.name:(received?.prompt||'图库作品');
    const plan=await api('/api/platform/material-runs',{prompt,category_id:$('import-category').value,import_only:true});
    await remember({id:plan.id,file,prompt,assess:true});
}
async function init(){
    $('back').hidden=window!==window.top;
    route();window.addEventListener('hashchange',route);
    const runtime=await window.StudioRuntime.ready();account=runtime.account?.account_id;
    if(!account)throw Error('请先登录用户平台，再打开品牌素材创作');
    config=await api('/api/platform/material-studio');
    const fallback=new URL(location.origin);fallback.port='5186';
    gallery=config.gallery_origin||fallback.origin;
    options($('resource'),config.resources.map(name=>[name,name]));
    for(const id of ['category','import-category'])options($(id),config.categories.map(cat=>[cat.id,cat.name]));
    window.PlatformStylePicker.mount($('style'),null,value=>{style=value;});
    const load=(append=false)=>void loadGallery(append).catch(e=>status(e.message));
    document.querySelector('details').ontoggle=event=>{if(event.target.open&&!$('library').options.length)load();};
    $('find').onclick=()=>load();$('library').onchange=()=>load();$('more').onclick=()=>load(true);
    $('generate').onclick=()=>void perform(generate);$('import').onclick=()=>void perform(importImage);
    if(!config.resources.length)status('管理员可在工具箱中添加生成资源。');
    fallback.port='5187';
    const galleryAdmin=config.gallery_admin_origin||fallback.origin;
    if(['#receive','#compose'].includes(location.hash)&&window.opener){
        window.addEventListener('message',event=>{
            if(event.origin!==galleryAdmin||event.source!==window.opener)return;
            const data=event.data;
            if(location.hash==='#compose'&&data?.type==='material-compose'){
                $('prompt').value=String(data.prompt||'').slice(0,12000);
                recipeImage=data.image instanceof Blob ? data.image : null;
                status(recipeImage?'已载入合成台提示词与参考拼图。':'已载入合成台提示词。');
            }else if(location.hash==='#receive'&&data?.type==='material-image'&&data.image instanceof Blob){
                received=data;status('已接收图库作品，确认审核分类后可保存并分析。');
            }
        });
        window.opener.postMessage({type:'material-ready'},galleryAdmin);
    }
    await refresh();
}
init().catch(e=>status(e.message));
