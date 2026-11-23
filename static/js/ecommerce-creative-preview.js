/* 创意结果使用画布的全屏详情面板与共享图片缩放控制器。 */
(function(global){
    'use strict';
    const box=document.createElement('dialog');
    box.id='outputLightbox';box.className='output-lightbox cd-output-lightbox';box.setAttribute('aria-label','创意设计图片全屏浏览');
    const icon=name=>`<i data-lucide="${name}" aria-hidden="true"></i>`;
    box.innerHTML=`<div class="output-lightbox-shell" id="outputLightboxShell"><div class="output-preview" id="outputPreview">
        <img id="outputLightboxImg" alt="" draggable="false">
        <div class="output-preview-bar"><div class="output-preview-info"><span id="outputGroupNumber" class="output-group-number" aria-live="polite"></span><span id="outputResolution" class="output-resolution">--</span></div><div class="output-preview-actions">
            <button id="creativePreviewFit" type="button" class="preview-icon-btn" title="适应窗口" aria-label="适应窗口">${icon('scan')}</button>
            <button id="creativePreviewCrop" type="button" class="preview-icon-btn" title="裁切 / 自动切图" aria-label="裁切 / 自动切图">${icon('crop')}</button>
            <button id="creativePreviewCopyImage" type="button" class="preview-icon-btn" title="复制图片" aria-label="复制图片">${icon('copy')}</button>
            <button id="creativePreviewDownload" type="button" class="preview-icon-btn" title="下载当前图片" aria-label="下载当前图片">${icon('download')}</button>
            <button id="creativePreviewClose" type="button" class="preview-icon-btn" title="关闭 · Esc" aria-label="关闭图片浏览">${icon('x')}</button>
        </div></div>
        <button id="creativePreviewPrevious" type="button" class="cd-preview-nav previous" title="上一张 · ←" aria-label="上一张图片">${icon('chevron-left')}</button>
        <button id="creativePreviewNext" type="button" class="cd-preview-nav next" title="下一张 · →" aria-label="下一张图片">${icon('chevron-right')}</button>
        <div class="cd-preview-help"><span id="creativePreviewZoom">100%</span><span>滚轮缩放 · 放大后拖动 · ← → 切图 · Esc 关闭</span></div>
        <div id="creativePreviewImageError" class="cd-preview-image-error" role="status" hidden>图片加载失败，请关闭后重试。</div>
    </div><aside id="outputPromptPanel" class="output-prompt-panel"></aside></div>`;
    document.body.appendChild(box);
    const image=box.querySelector('#outputLightboxImg'),stage=box.querySelector('#outputPreview');
    const zoom=global.StudioImagePreview.attach(stage,{img:image,maxZoom:6});
    let entries=[],index=0,ticket=0,abort=null,origin=null,metadataPending=false,current=null;
    const q=id=>box.querySelector('#'+id);
    const labelZoom=()=>{q('creativePreviewZoom').textContent=Math.round(zoom.getZoom()*100)+'%';};
    const status=(text,error=false)=>{const node=q('outputDetailStatus');if(node){node.textContent=text;node.classList.toggle('error',error);}};

    async function copyText(text){
        try{await navigator.clipboard.writeText(text);return true;}catch(error){
            const field=document.createElement('textarea');field.value=text;field.style.cssText='position:fixed;opacity:0;left:0;top:0';box.appendChild(field);field.focus();field.select();
            let ok=false;try{ok=document.execCommand('copy');}catch(ignored){}field.remove();return ok;
        }
    }
    if(!global.copyTextToClipboard)global.copyTextToClipboard=copyText;

    function renderContext(entry,meta=entry.meta||{},prompt=entry.prompt||''){
        current={entry,meta,prompt};q('outputPromptText').textContent=prompt||'此图片未保存生成提示词。';
        global.CanvasFullscreenPreview.update({meta,prompt,url:entry.url,name:entry.name,sourceKey:entry.key,
            kind:'image',platform:meta.run?.image_request?.provider_id||'',downloadUrl:entry.url,
            canRerun:typeof entry.onRerun==='function',allowMetadataBackfill:false,
            onRecovered:(value)=>{if(current?.entry===entry&&box.open)renderContext(entry,value,value.run?.prompt||prompt);},
            openSaved:item=>open([{key:item.source_key||item.id,url:item.url,name:item.name,meta:item.generation||{},prompt:item.generation?.run?.prompt||''}],0)});
        q('outputRerunBtn').title='按当前图位方案与当前图片平台重新生成';
        if(entry.readOnlyReason)status(entry.readOnlyReason);
        global.lucide?.createIcons({root:box});
    }

    async function show(){
        const entry=entries[index];if(!entry)return;
        const active=++ticket;abort?.abort();abort=new AbortController();metadataPending=true;
        global.CanvasFullscreenPreview.closeGallery();zoom.reset();labelZoom();
        q('outputGroupNumber').textContent=`${index+1} / ${entries.length}`;
        q('creativePreviewPrevious').hidden=q('creativePreviewNext').hidden=entries.length<2;
        q('creativePreviewCrop').hidden=typeof entry.onCrop!=='function';
        q('creativePreviewImageError').hidden=true;image.alt=entry.name||'生成图片';
        image.onload=()=>{q('outputResolution').textContent=`${image.naturalWidth} × ${image.naturalHeight}`;q('creativePreviewImageError').hidden=true;};
        image.onerror=()=>{q('creativePreviewImageError').hidden=false;};
        if(image.getAttribute('src')!==entry.url){q('outputResolution').textContent='--';image.src=entry.url;}
        else if(image.complete&&image.naturalWidth)q('outputResolution').textContent=`${image.naturalWidth} × ${image.naturalHeight}`;
        renderContext(entry);
        try{
            const data=await entry.loadMetadata?.(abort.signal);
            if(active!==ticket||!box.open)return;
            if(data)renderContext(entry,data.meta,data.prompt);
        }catch(error){if(active===ticket&&box.open&&error.name!=='AbortError')status('未能读取任务记录，当前显示已保存的图片信息。');}
        finally{if(active===ticket)metadataPending=false;}
    }
    function open(items,start=0,options={}){
        const list=items.filter(item=>item.url);if(!list.length)return;
        entries=list;index=Math.max(0,Math.min(start,list.length-1));
        if(!box.open){origin=options.origin||document.activeElement;box.showModal();}
        void global.CanvasFullscreenPreview.loadMode();void show();q('creativePreviewClose').focus({preventScroll:true});
    }
    function close(){if(box.open)box.close();}
    function step(direction){if(entries.length<2)return;index=(index+direction+entries.length)%entries.length;void show();}
    box.addEventListener('close',()=>{
        ticket++;abort?.abort();abort=null;metadataPending=false;current=null;zoom.reset();labelZoom();
        global.CanvasFullscreenPreview.closeGallery();image.onload=image.onerror=null;image.removeAttribute('src');
        if(origin?.isConnected)origin.focus({preventScroll:true});
    });
    box.addEventListener('cancel',event=>{event.preventDefault();close();});
    box.addEventListener('click',event=>{if(event.target===box)close();});
    stage.addEventListener('wheel',labelZoom,{passive:true});stage.addEventListener('dblclick',labelZoom);
    box.addEventListener('click',async event=>{
        const button=event.target.closest('button');if(!button||button.disabled)return;
        const entry=current?.entry;
        try{
            switch(button.id){
            case 'creativePreviewClose':close();break;
            case 'creativePreviewFit':zoom.reset();labelZoom();break;
            case 'creativePreviewPrevious':step(-1);break;
            case 'creativePreviewNext':step(1);break;
            case 'creativePreviewCrop':close();entry?.onCrop?.();break;
            case 'creativePreviewDownload':
                if(entry?.onDownload)await entry.onDownload();
                else if(entry){const response=await fetch(entry.url);if(!response.ok)throw new Error('图片下载失败');const blob=await response.blob();const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=entry.name||'图片.png';box.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}break;
            case 'creativePreviewCopyImage':{
                if(!image.complete||!image.naturalWidth)throw new Error('请等待图片加载完成');
                if(!navigator.clipboard?.write||typeof ClipboardItem==='undefined')throw new Error('当前环境不支持直接复制图片，请使用下载。');
                const canvas=document.createElement('canvas');canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;canvas.getContext('2d').drawImage(image,0,0);
                const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]);status('已复制当前图片');break;}
            case 'outputCopyPromptBtn':if(current?.prompt)status(await copyText(current.prompt)?'已复制当前图片提示词':'复制失败，请选中提示词后手动复制');break;
            case 'outputRerunBtn':if(entry?.onRerun){close();await entry.onRerun();}break;
            }
        }catch(error){status(error.message,true);}
    });
    // 详情尚未载入时不允许先把不完整参数写入收藏。
    box.addEventListener('click',event=>{if(metadataPending&&event.target.closest('#outputFavoriteBtn')){event.preventDefault();event.stopImmediatePropagation();status('正在读取当前图片信息，请稍后收藏。');}},true);
    document.addEventListener('keydown',event=>{
        if(!box.open)return;
        const gallery=q('outputFavoriteGallery'),history=q('outputPromptHistory');
        if(!gallery.hidden||!history.hidden){
            if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();global.CanvasFullscreenPreview.closeGallery();q('outputFavoritesOpen').focus();}
            else if(['ArrowLeft','ArrowRight'].includes(event.key))event.stopImmediatePropagation();
            return;
        }
        if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();close();return;}
        if(event.target.closest('input,textarea,select,[contenteditable=true]'))return;
        if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();event.stopImmediatePropagation();step(event.key==='ArrowLeft'?-1:1);}
    },true);
    global.EcommerceCreativePreview={open,close};
    global.lucide?.createIcons({root:box});
})(window);
