(function(){
    'use strict';
    let mode='detailed', context=null, favorites=[], loadedFavorites=false, favoriteBusy=false, settingsVersion=0, favoritesVersion=0;
    const recoveryCache=new Map(),backfills=new Map();let historyTimer,accountScope='',provenanceAvailable=false;
    const channel=typeof BroadcastChannel==='function' ? new BroadcastChannel('shiyin-fullscreen-preview') : null;
    async function request(path,options){
        const response=await fetch('/api/canvas-preview/'+path,options);
        const data=await response.json().catch(()=>({}));
        if(!response.ok)throw new Error(typeof data.detail==='string'?data.detail:'全屏查看服务暂不可用');
        return data;
    }
    function applyMode(){
        const box=document.getElementById('outputLightbox');
        if(box)box.dataset.previewMode=context?.kind&&context.kind!=='image'?'compact':mode;
        const historyButton=document.getElementById('outputPromptHistoryBtn');if(historyButton){historyButton.disabled=!provenanceAvailable;historyButton.title=provenanceAvailable?'提交提示词记录':'重启软件后启用提示词追溯';}
        document.querySelectorAll('[name="fullscreenViewMode"]').forEach(input=>input.checked=input.value===mode);
    }
    let modeLoad=null, modeLoadedAt=0;
    function loadMode(){
        if(Date.now()-modeLoadedAt<1500)return Promise.resolve();
        if(modeLoad&&modeLoad.ticket===settingsVersion)return modeLoad.promise;
        const promise=loadModeNow().finally(()=>{if(modeLoad&&modeLoad.promise===promise)modeLoad=null;});
        modeLoad={ticket:settingsVersion,promise};
        return promise;
    }
    async function loadModeNow(){const ticket=settingsVersion;try{const data=await request('settings');if(ticket===settingsVersion){modeLoadedAt=Date.now();if(accountScope&&data.account_scope&&accountScope!==data.account_scope){settingsVersion++;favoritesVersion++;recoveryCache.clear();backfills.clear();favorites=[];loadedFavorites=false;context=null;}accountScope=data.account_scope||accountScope;const previous=provenanceAvailable;provenanceAvailable=data.prompt_records===true;mode=data.mode==='compact'?'compact':'detailed';applyMode();if(previous!==provenanceAvailable&&context)update(context);}}catch{applyMode();}return mode;}
    async function saveMode(value){settingsVersion++;modeLoadedAt=0;const data=await request('settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:value})});mode=data.mode;applyMode();channel?.postMessage({changed:true});return mode;}
    if(channel)channel.onmessage=()=>{settingsVersion++;modeLoadedAt=0;void loadMode();};
    window.addEventListener('focus',()=>void loadMode());
    const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const icon=name=>`<i data-lucide="${name}" aria-hidden="true"></i>`;
    const panel=document.getElementById('outputPromptPanel');
    if(panel){
        panel.innerHTML=`<header class="fullscreen-detail-head"><span class="fullscreen-detail-icon">${icon('image')}</span><div><h2 id="outputDetailTitle">图片详情</h2><small>生成结果与原始信息</small></div><button type="button" id="outputFavoritesOpen" class="preview-icon-btn" title="全屏收藏" aria-label="打开全屏收藏">${icon('folder-heart')}</button></header>
        <div class="fullscreen-detail-content"><section><div class="fullscreen-section-head"><h3>${icon('align-left')}提示词</h3><button id="outputCopyPromptBtn" class="preview-text-btn secondary" type="button">${icon('copy')}<span>复制提示词</span></button></div><div class="fullscreen-prompt-shell"><div id="outputPromptText" class="output-prompt-text"></div></div></section>
        <section><div class="fullscreen-section-head"><h3>${icon('sliders-horizontal')}生成参数</h3></div><dl id="outputDetailParameters" class="fullscreen-parameters"></dl></section><p id="outputDetailStatus" class="fullscreen-detail-status" role="status"></p></div>
        <footer class="fullscreen-detail-footer"><button type="button" id="outputFavoriteBtn" class="preview-text-btn secondary">${icon('bookmark-plus')}<span>添加到收藏</span></button><button id="outputRerunBtn" class="preview-text-btn" type="button">${icon('refresh-cw')}<span>重新生成</span></button><small>${icon('layers-3')}图片、提示词与参数一并收藏</small></footer>`;
        const actions=document.createElement('div');actions.className='fullscreen-compact-actions';
        actions.innerHTML=`<button type="button" id="outputCompactCopyPromptBtn" class="preview-text-btn secondary">${icon('copy')}<span>复制提示词</span></button><button type="button" id="outputCompactRerunBtn" class="preview-text-btn secondary">${icon('refresh-cw')}<span>重新生成</span></button>`;
        document.getElementById('outputLightbox').querySelector('.output-preview').append(actions);
        actions.onclick=event=>event.stopPropagation();actions.onmousedown=event=>event.stopPropagation();
        document.getElementById('outputCompactCopyPromptBtn').onclick=()=>document.getElementById('outputCopyPromptBtn').click();
        document.getElementById('outputCompactRerunBtn').onclick=()=>document.getElementById('outputRerunBtn').click();
        const gallery=document.createElement('div');gallery.id='outputFavoriteGallery';gallery.className='fullscreen-favorite-overlay';gallery.hidden=true;
        gallery.innerHTML=`<section class="fullscreen-favorite-dialog" role="dialog" aria-modal="true" aria-label="全屏收藏"><header><h2>全屏收藏</h2><button type="button" class="preview-icon-btn" aria-label="关闭收藏">${icon('x')}</button></header><p>图片、提示词与生成参数保存在素材库「全屏收藏」中。</p><div class="fullscreen-favorite-list"></div></section>`;
        gallery.onclick=e=>e.stopPropagation();gallery.querySelector('button').onclick=()=>gallery.hidden=true;
        document.getElementById('outputLightbox').append(gallery);
        const history=document.createElement('div');history.id='outputPromptHistory';history.className='fullscreen-favorite-overlay';history.hidden=true;
        history.innerHTML=`<section class="fullscreen-favorite-dialog" role="dialog" aria-modal="true" aria-label="提交提示词记录"><header><h2>提交提示词记录</h2><button type="button" class="preview-icon-btn" aria-label="关闭提交记录">${icon('x')}</button></header><p>自动保留已提交的提示词、实际生成信息与任务状态，失败提交也可查阅。</p><input class="fullscreen-history-search" type="search" placeholder="搜索原始或实际提示词" aria-label="搜索提交提示词"><div class="fullscreen-prompt-records"></div></section>`;
        history.onclick=e=>e.stopPropagation();history.querySelector('button').onclick=()=>history.hidden=true;document.getElementById('outputLightbox').append(history);
        const historyButton=document.createElement('button');historyButton.type='button';historyButton.id='outputPromptHistoryBtn';historyButton.className='preview-icon-btn';historyButton.title='提交提示词记录';historyButton.setAttribute('aria-label','查看提交提示词记录');historyButton.innerHTML=icon('history');
        document.querySelector('.output-preview-actions')?.prepend(historyButton);
        async function showHistory(cursor=''){
            const target=history.querySelector('.fullscreen-prompt-records'),query=history.querySelector('input').value,ticket=accountScope;if(!cursor)target.textContent='正在读取 SQLite 记录…';
            try{
                const data=await request('prompt-records?limit=50&search='+encodeURIComponent(query)+'&cursor='+encodeURIComponent(cursor));if(history.querySelector('input').value!==query||ticket!==accountScope)return;
                if(!cursor)target.replaceChildren();target.querySelector('[data-history-more]')?.remove();if(!data.items?.length&&!cursor){target.textContent='没有匹配的提交记录。';return;}
                const labels={submitted:'已提交',accepted:'已受理',running:'生成中',succeeded:'已完成',failed:'失败',cancelled:'已取消',recovered:'历史补录'};
                data.items.forEach(item=>{
                    const entry=document.createElement('article');entry.className='fullscreen-prompt-record';
                    const head=document.createElement('header'),date=document.createElement('span'),state=document.createElement('small'),text=document.createElement('p'),details=document.createElement('details'),summary=document.createElement('summary'),original=document.createElement('p'),params=document.createElement('p'),copy=document.createElement('button');
                    date.textContent=new Date(item.submitted_at*1000).toLocaleString();state.textContent=item.endpoint==='legacy:generation-history'?'已有生成历史':item.endpoint?.startsWith('legacy:')?'历史补录':labels[item.status]||item.status;head.append(date,state);
                    text.textContent=item.effective_prompt||item.original_prompt;summary.textContent='原始提交与生成参数';original.textContent='原始提示词：'+item.original_prompt;
                    const values=item.parameters||{};params.textContent=[values.provider_id,values.model,values.size,values.quality].filter(Boolean).join(' · ')+(item.error?'\n'+item.error:'');
                    if(values.executed_prompts?.length>1)params.textContent+='\n\n实际提交明细：\n'+values.executed_prompts.map((text,index)=>`${index+1}. ${text}`).join('\n\n');
                    details.append(summary,original,params);copy.type='button';copy.className='preview-text-btn secondary';copy.textContent='复制提示词';copy.onclick=async()=>{const ok=await window.copyTextToClipboard?.(text.textContent);copy.textContent=ok?'已复制':'请选中文本后复制';};
                    entry.append(head,text,details,copy);target.append(entry);
                });
                if(data.next_cursor){const more=document.createElement('button');more.type='button';more.className='preview-text-btn secondary';more.dataset.historyMore='1';more.textContent='加载更早记录';more.onclick=()=>{more.disabled=true;void showHistory(data.next_cursor).finally(()=>{more.disabled=false;});};target.append(more);}
            }catch(error){target.textContent=error.message;}
        }
        historyButton.onclick=()=>{gallery.hidden=true;history.hidden=false;void showHistory();};
        history.querySelector('input').oninput=()=>{clearTimeout(historyTimer);historyTimer=setTimeout(()=>void showHistory(),200);};
        document.getElementById('outputFavoriteBtn').onclick=()=>void favorite();
        document.getElementById('outputFavoritesOpen').onclick=async()=>{
            gallery.hidden=false;const list=gallery.querySelector('.fullscreen-favorite-list');list.textContent='正在加载…';
            try{
                await refreshFavorites();list.replaceChildren();
                if(!favorites.length)list.textContent='还没有收藏图片。';
                favorites.forEach(item=>{
                    const entry=document.createElement('article');entry.className='fullscreen-favorite-item';
                    const image=document.createElement('img');image.src=item.url;image.alt=item.name||'收藏图片';image.loading='lazy';
                    const info=document.createElement('div'),name=document.createElement('strong'),prompt=document.createElement('p'),button=document.createElement('button');
                    name.textContent=item.name||'收藏图片';prompt.textContent=item.generation?.run?.request?.prompt_optimized||item.generation?.run?.prompt||'未保存提示词';button.type='button';button.className='preview-text-btn secondary';button.textContent='查看图片与参数';
                    const open=context?.openSaved;button.onclick=()=>{gallery.hidden=true;open?.(item);};info.append(name,prompt,button);entry.append(image,info);list.append(entry);
                });
            }catch(error){list.textContent=error.message;}
        };
    }
    function status(message,error=false){const el=document.getElementById('outputDetailStatus');if(el){el.textContent=message;el.classList.toggle('error',error);}}
    async function refreshFavorites(){const ticket=favoritesVersion;const data=await request('favorites');if(ticket===favoritesVersion){favorites=data.items||[];loadedFavorites=true;renderFavorite();}}
    function renderFavorite(){
        const button=document.getElementById('outputFavoriteBtn');if(!button||!context)return;
        const saved=favorites.some(item=>item.favorite_key===context.favoriteKey||item.source_key===context.sourceKey&&(item.source_url===context.url||item.generation?.url===context.url));
        button.querySelector('span').textContent=saved?'已添加到收藏':'添加到收藏';button.setAttribute('aria-pressed',String(saved));button.disabled=saved||favoriteBusy||!context.url||context.kind!=='image'||context.canFavorite===false;
    }
    async function favorite(){
        if(!context||favoriteBusy)return;const active={...context,meta:JSON.parse(JSON.stringify(context.meta||{}))};
        favoriteBusy=true;favoritesVersion++;renderFavorite();status('正在保留图片与生成信息…');
        try{
            await backfills.get(active.sourceKey+'\n'+active.url)?.catch(()=>{});
            let url=active.url;
            if(!/^\/(assets|output)\//.test(url)){
                const response=await fetch(active.downloadUrl);if(!response.ok)throw new Error('原图读取失败');
                const blob=await response.blob();if(!blob.type.startsWith('image/'))throw new Error('无法读取有效图片');
                const form=new FormData();form.append('files',blob,active.name||'favorite.png');
                const result=await fetch('/api/ai/upload',{method:'POST',body:form});if(!result.ok)throw new Error('图片导入失败');
                url=(await result.json()).files?.[0]?.url;if(!url)throw new Error('图片导入没有返回有效文件');
            }
            const data=await request('favorites',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url,name:active.name,source_key:active.sourceKey,generation:active.meta})});
            favoritesVersion++;favorites=[data.item,...favorites.filter(item=>item.id!==data.item.id)];
            if(context?.sourceKey===active.sourceKey){context.favoriteKey=data.item.favorite_key;status('已收藏图片、提示词与生成参数');}
        }catch(error){if(context?.sourceKey===active.sourceKey)status(error.message,true);}
        finally{favoriteBusy=false;renderFavorite();}
    }
    function update(value){
        context=value;applyMode();if(!panel)return;
        const run=value.meta?.run||{},node=run.node||{},req=run.image_request||{},old=run.request||{};
        document.getElementById('outputDetailTitle').textContent=value.name||'图片详情';
        const model=req.model||node.model||old.model||'未记录',provider=value.platform||req.provider_id||node.apiProvider||'生成模型';
        let ratio=req.aspect_ratio||node.customRatio||({'square':'1:1','wide':'16:9','tall':'9:16'}[node.ratio])||node.ratio||'未记录';
        const dimensions=String(req.size||'').match(/^(\d+)\s*[x×]\s*(\d+)$/i);
        if(dimensions){const a=Number(dimensions[1]),b=Number(dimensions[2]);let x=a,y=b;while(y){const next=x%y;x=y;y=next;}if(x)ratio=`${a/x}:${b/x}`;}
        const quality=req.quality||node.quality||'';const labels={high:'高质量',medium:'标准',low:'低',auto:'自动'};
        const row=(label,text,name)=>`<div><dt>${icon(name)}${esc(label)}</dt><dd>${esc(text)}</dd></div>`;
        document.getElementById('outputDetailParameters').innerHTML=`<div class="fullscreen-model-row"><dt>${icon('sparkles')}${esc(provider)}</dt><dd>${esc(model)}</dd></div>${row('画幅',ratio,'ratio')}${row('尺寸',req.size||node.resolution||'未记录','maximize')}${row('质量',labels[quality]||quality||'未记录','gem')}${row('参考图',`${(run.refs||[]).length} 张`,'images')}`;
        const copy=document.getElementById('outputCopyPromptBtn'),rerun=document.getElementById('outputRerunBtn');
        copy.disabled=!value.prompt;rerun.disabled=!value.canRerun;
        document.getElementById('outputCompactCopyPromptBtn').disabled=copy.disabled;
        document.getElementById('outputCompactRerunBtn').disabled=rerun.disabled;
        status(value.meta?.generation_source?'来源：'+value.meta.generation_source:!value.prompt?'此图片没有保存生成记录，暂不能复制提示词或重新生成。':!value.canRerun?'生成配置或参考图不完整，可复制提示词后重新配置。':'');renderFavorite();
        if(provenanceAvailable && value.kind==='image' && value.url && value.allowMetadataLookup!==false){
            const key=value.sourceKey+'\n'+value.url,active=value;
            const current=()=>context?.sourceKey===active.sourceKey && context?.url===active.url;
            if(!value.prompt){
                status('正在读取图片元信息与 SQLite 记录…');
                if(!recoveryCache.has(key))recoveryCache.set(key,request('metadata?url='+encodeURIComponent(value.url)));
                void recoveryCache.get(key).then(data=>{if(!data.generation?.run?.prompt)recoveryCache.delete(key);if(!current())return;if(data.generation?.run?.prompt)active.onRecovered?.(data.generation,data.source);else status('图片未携带可恢复的生成信息，可从提交记录中查找。');}).catch(()=>{recoveryCache.delete(key);if(current())status('无法读取此图片的生成信息，可从提交记录中查找。');});
            }else if(value.allowMetadataBackfill!==false && !value.meta?.record_id && !backfills.has(key)){
                const generation=JSON.parse(JSON.stringify(value.meta));generation.original_prompt=generation.original_prompt||generation.run?.prompt;generation.run.prompt=value.prompt;
                const pending=request('metadata',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:value.url,generation})});backfills.set(key,pending);
                void pending.then(data=>{if(current()&&!data.embedded)status('此图片格式的生成信息已保留在本机 SQLite 中。');}).catch(error=>{backfills.delete(key);if(current())status('生成信息写入暂未完成：'+error.message,true);});
            }
        }
        if(!loadedFavorites)void refreshFavorites().catch(()=>{});
        if(window.lucide)window.lucide.createIcons({root:panel});
    }
    function closeGallery(){for(const id of ['outputFavoriteGallery','outputPromptHistory']){const el=document.getElementById(id);if(el)el.hidden=true;}}
    window.CanvasFullscreenPreview={update,loadMode,saveMode,closeGallery,clear(){context=null;closeGallery();}};
    void loadMode();
    const options=[...document.querySelectorAll('[name="fullscreenViewMode"]')],settingStatus=document.getElementById('fullscreenViewStatus');
    options.forEach(input=>input.addEventListener('change',async()=>{
        if(!input.checked)return;options.forEach(el=>el.disabled=true);
        try{await saveMode(input.value);if(settingStatus)settingStatus.textContent='已保存';}
        catch(error){if(settingStatus)settingStatus.textContent=error.message;applyMode();}
        finally{options.forEach(el=>el.disabled=false);}
    }));
})();
