/* 图库同步只更新本地区域，不重建生成结果或 SVG 生成动画。 */
let context=null,current=null,timer=0,completed='',supported=false;
let snapshotFiles=0;
const active=()=>['checking','downloading','publishing'].includes(current?.status);
const bytes=value=>value>=1024*1024?`${(value/1024/1024).toFixed(1)} MB`:value>=1024?`${(value/1024).toFixed(1)} KB`:`${Math.round(value||0)} B`;
export const gallerySyncAvailable=()=>supported;
export const gallerySyncActive=active;
export function gallerySyncMarkup(){
    return `<div class="pg-gallery-sync" data-pg-gallery-sync hidden role="status" aria-live="polite"><svg class="pg-sync-svg" viewBox="0 0 48 48" aria-hidden="true"><circle class="pg-sync-track" cx="24" cy="24" r="21"/><circle class="pg-sync-ring" data-pg-sync-ring cx="24" cy="24" r="21"/><g class="pg-sync-arrow"><path d="M24 11v20m-7-7 7 7 7-7"/></g><path d="M14 33v5h20v-5"/></svg><div class="pg-sync-info"><strong data-pg-sync-title></strong><div class="pg-sync-metrics"><span data-pg-sync-percent></span><span data-pg-sync-speed></span></div><div class="pg-sync-bar" role="progressbar" aria-label="上游图库同步进度" aria-valuemin="0" aria-valuemax="100"><i data-pg-sync-bar></i></div><small data-pg-sync-detail></small></div></div>`;
}
export function updateGallerySync(){
    if(!context)return;
    const root=context.root(),panel=root?.querySelector('[data-pg-gallery-sync]');
    root?.querySelectorAll('[data-pg="sync-gallery"]').forEach(button=>{button.disabled=active();button.title=supported?'只下载新增、变更或缺失的资源':'重新连接图库服务并刷新本地目录';});
    if(!panel)return;
    panel.hidden=!current||current.status==='idle';
    if(panel.hidden)return;
    const progress=Math.max(0,Math.min(100,Number(current.progress)||0));
    panel.classList.toggle('is-active',active());panel.classList.toggle('has-error',current.status==='failed');
    panel.querySelector('[data-pg-sync-title]').textContent=current.message||'同步上游图库';
    panel.querySelector('[data-pg-sync-percent]').textContent=progress.toFixed(1)+'%';
    panel.querySelector('[data-pg-sync-speed]').textContent=bytes(current.speed_bps||0)+'/s';
    panel.querySelector('[data-pg-sync-ring]').style.strokeDashoffset=String(132*(1-progress/100));
    panel.querySelector('[data-pg-sync-bar]').style.width=progress+'%';
    panel.querySelector('[role="progressbar"]').setAttribute('aria-valuenow',String(Math.round(progress)));
    const done=current.completed_files||0,total=current.total_files||0;
    panel.querySelector('[data-pg-sync-detail]').textContent=current.status==='failed'
        ? (current.automatic?'已有本地图库仍可离线使用，可点击同步重试。':current.error||'可再次同步继续，已完成资源不会重复下载。')
        : current.status==='checking'? '检查文件指纹，已有本地资源继续可用。'
            : current.status==='publishing'? '资源已保存，正在刷新本地目录。'
            : total?`${done} / ${total} 个文件 · ${bytes(current.downloaded_bytes||0)} / ${bytes(current.total_bytes||0)}`
                : '无需重复下载已有图片';
}
async function catalogs(){
    const results=await Promise.allSettled(['portrait','costume','pose'].map(async kind=>{
        const rows=await context.api('/api/pose-gallery/catalog/'+kind,{cache:'no-store'});
        if(!Array.isArray(rows))throw new Error('图库目录响应无效');
        return [kind,rows];
    }));
    context.catalogs(Object.fromEntries(results.filter(r=>r.status==='fulfilled').map(r=>r.value)));
    const failed=results.find(r=>r.status==='rejected');
    if(failed)throw failed.reason;
}
async function accept(next){
    current=next;updateGallerySync();
    if(next.snapshot&&active()&&(next.completed_files||0)>snapshotFiles){
        await catalogs();snapshotFiles=next.completed_files;context.refreshed();updateGallerySync();
    }
    if(next.id&&!active()&&completed!==next.id){
        await catalogs();completed=next.id;context.refreshed();updateGallerySync();
    }
    clearTimeout(timer);
    if(active())timer=setTimeout(poll,700);
}
async function poll(){
    try{await accept(await context.api('/api/pose-gallery/sync',{cache:'no-store'}));}
    catch(_){timer=setTimeout(poll,2500);}
}
export async function startGallerySync(kind='all',automatic=false){
    if(active())return;
    if(!supported&&context)await initializeGallerySync(context,{automatic:false});
    if(!supported||active())return;
    try{await accept(await context.api('/api/pose-gallery/sync',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind,automatic})}));}
    catch(error){current={status:'failed',progress:0,message:'同步未完成，本地图库仍可使用',error:error.message,automatic};updateGallerySync();}
}
export async function initializeGallerySync(options,{automatic=true}={}){
    context=options;
    clearTimeout(timer);
    let status=null,loaded=false;
    try{
        status=await options.api('/api/pose-gallery/sync',{cache:'no-store'});
        if(!['idle','checking','downloading','publishing','succeeded','failed'].includes(status.status))throw new Error('unsupported');
        supported=true;current=status;
    }catch(error){supported=false;current={status:'failed',message:'图库连接暂不可用，可点击同步重试',error:error.message};}
    // 进度接口与三类目录独立加载；单个接口失败不丢弃其他本地参考。
    try{await catalogs();loaded=true;}
    catch(error){if(!active())current={status:'failed',message:'部分图库未加载，可点击同步重试',error:error.message};}
    if(!automatic)options.refreshed();
    updateGallerySync();
    if(status&&supported){
        if(status.id&&!active())completed=status.id;
        if(active())timer=setTimeout(poll,700);
        else if(automatic)void startGallerySync('all',true);
    }
    return loaded;
}
export async function localGalleryReference(reference){
    if(!reference.url.startsWith('/api/pose-gallery/files/')&&!reference.url.startsWith('/api/pose-gallery/extended/files/'))return reference;
    const response=await fetch(reference.url,{cache:'no-store'});
    if(!response.ok)throw new Error('本地参考图片暂不可用，请同步图库后重试');
    const blob=await response.blob();
    const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(blob);});
    return {...reference,url:data};
}
window.addEventListener('pagehide',()=>clearTimeout(timer));
