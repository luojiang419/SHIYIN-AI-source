(function(){
    'use strict';
    if(window.CanvasUploadPreview)return;
    const CLASSIC_LOCAL_UPLOAD_PREVIEW_ENABLED = true;
    const activeUrls=new Set();
    function createUrl(file){try{const url=URL.createObjectURL(file);activeUrls.add(url);return url;}catch(error){return '';}}
    function release(url){if(!url)return;activeUrls.delete(url);URL.revokeObjectURL(url);}
    function token(urls,rollback){
        let done=false;
        return {urls,finish(failed=false){
            if(done)return;done=true;
            if(failed)rollback?.();
            // 新服务器图已经解码时再交接，给刚替换的旧DOM留出释放时间。
            setTimeout(()=>urls.forEach(release),2000);
        }};
    }
    function local(file){if(!CLASSIC_LOCAL_UPLOAD_PREVIEW_ENABLED)return null;const url=createUrl(file);return token(url?[url]:[]);}
    function image(root,selector,file){
        if(!CLASSIC_LOCAL_UPLOAD_PREVIEW_ENABLED||!file)return null;
        const el=root?.querySelector(selector);if(!el)return null;
        const url=createUrl(file);if(!url)return null;
        const previous={src:el.getAttribute('src'),hidden:el.hidden};
        const empty=[...el.parentElement.querySelectorAll(':scope > .special-empty,:scope > [data-edit-empty],:scope > [data-angle-empty]')].map(node=>({node,hidden:node.hidden}));
        empty.forEach(({node})=>{node.hidden=true;});
        el.src=url;el.hidden=false;
        return token([url],()=>{if(el.getAttribute('src')!==url)return;if(previous.src===null)el.removeAttribute('src');else el.src=previous.src;el.hidden=previous.hidden;empty.forEach(({node,hidden})=>{node.hidden=hidden;});});
    }
    function card(root,selector,file){
        if(!CLASSIC_LOCAL_UPLOAD_PREVIEW_ENABLED||!file)return null;
        const target=root?.querySelector(selector);if(!target)return null;
        const existing=target.querySelector('img');if(existing)return image(target,'img',file);
        const url=createUrl(file);if(!url)return null;
        const empty=[...target.children].filter(node=>node.matches('.special-empty,i,strong,span')).map(node=>({node,hidden:node.hidden}));
        empty.forEach(({node})=>{node.hidden=true;});
        const preview=document.createElement('img');preview.src=url;preview.draggable=false;target.prepend(preview);
        const hadImage=target.classList.contains('has-image');target.classList.add('has-image');
        return token([url],()=>{preview.remove();if(!hadImage)target.classList.remove('has-image');empty.forEach(({node,hidden})=>{node.hidden=hidden;});});
    }
    function replace(root,selector,files,html){
        if(!CLASSIC_LOCAL_UPLOAD_PREVIEW_ENABLED)return null;
        const old=root?.querySelector(selector);if(!old)return null;
        const urls=[...files].map(createUrl).filter(Boolean);if(!urls.length)return null;
        const template=document.createElement('template');template.innerHTML=html(urls);
        const next=template.content.firstElementChild;
        if(!next){urls.forEach(release);return null;}
        old.replaceWith(next);
        return token(urls,()=>{if(next.isConnected)next.replaceWith(old);});
    }
    function preload(url,size=null){
        if(!url)return Promise.resolve();
        const src=size&&window.canvasMediaPreviewUrl?window.canvasMediaPreviewUrl(url,size):url;
        return new Promise(resolve=>{
            const image=new Image();const timer=setTimeout(resolve,10000);
            const finish=()=>{clearTimeout(timer);resolve();};image.onload=finish;image.onerror=finish;image.src=src;
        });
    }
    window.addEventListener('pagehide',()=>{for(const url of activeUrls)release(url);});
    window.CanvasUploadPreview={createUrl,release,local,image,card,replace,preload};
})();
