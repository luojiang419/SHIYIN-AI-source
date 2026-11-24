(function(){
    'use strict';
    const pageSession = window.StudioPageState?.session('works');
    const WORKS_VIEW_SETTINGS_KEY = 'works_view_settings_v1';
    function readViewSettings(){
        try { const value=JSON.parse(localStorage.getItem(WORKS_VIEW_SETTINGS_KEY) || '{}'); return value && typeof value === 'object' ? value : {}; }
        catch(_) { return {}; }
    }
    function writeViewSettings(){
        try { localStorage.setItem(WORKS_VIEW_SETTINGS_KEY, JSON.stringify({sortOrder:state.sortOrder,mediaType:state.mediaType})); } catch(_) {}
    }
    const savedViewSettings = readViewSettings();
    const PAGE_LIMIT = 120;
    const OVERSCAN_ROWS = 3;
    const CARD_MIN_WIDTH = 210;
    const CARD_HEIGHT = 334;
    const GRID_GAP = 13;
    const state = {
        works:[],
        total:0,
        nextCursor:'',
        loading:false,
        loadError:'',
        tab:'all',
        search:'',
        kind:'',
        sortOrder: savedViewSettings.sortOrder === 'asc' ? 'asc' : 'desc',
        mediaType: ['all','image','video'].includes(savedViewSettings.mediaType) ? savedViewSettings.mediaType : 'all',
        compareWork:null,
        compareViewer:null,
        previewController:null,
        preview:null,
        localBaseUrl:'',
        localTargetUrl:'',
        selectedIds:new Set(),
        selectionMode:false,
        shiftPressed:false,
        batchBusy:false,
        batchBusyAction:'',
        selectionDrag:null,
        suppressCardClickUntil:0,
        renderStart:-1,
        renderEnd:-1,
        revision:'',
        restoreCount:0,
        restoreScroll:null,
    };
    const el = {};
    const previewReruns = new Set();
    const byId = id => document.getElementById(id);
    const t = key => window.StudioI18n?.t?.(key) || key;
    const escapeHtml = value => String(value ?? '').replace(/[&<>'"]/g,ch => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[ch]));
    function workMediaType(item){
        const explicit = String(item?.media_type || item?.mediaKind || '').toLowerCase();
        const kind = String(item?.kind || '').toLowerCase();
        const mediaNames = [item?.url, item?.name, item?.original_name, item?.filename]
            .map(value => String(value || '').toLowerCase());
        const hasExtension = (pattern) => mediaNames.some(value => pattern.test(value));
        if(explicit.includes('video') || kind.includes('video') || hasExtension(/\.(mp4|webm|mov|m4v|avi|mkv|flv)(\?|#|$)/)) return 'video';
        if(explicit.includes('audio') || kind.includes('audio') || hasExtension(/\.(mp3|wav|flac|ogg|m4a|aac)(\?|#|$)/)) return 'audio';
        return 'image';
    }
    // 远程视频不能直接交给 WebView 播放：很多上游地址不返回可用的 CORS/Range 响应。
    // 统一交给后端流式代理，代理会保留 Range、Content-Type 与 Content-Range。
    function mediaPlaybackUrl(url, name='video.mp4'){
        const raw = String(url || '').trim();
        if(!raw || raw.startsWith('data:') || raw.startsWith('blob:')) return raw;
        // 本地媒体也统一经过后端流式接口：桌面 WebView 的页面 origin 可能不是
        // 后端端口，直接使用 /assets 或 /output 会请求到不存在的虚拟目录。
        if(raw.startsWith('/api/')) return raw;
        if(raw.startsWith('/assets/') || raw.startsWith('/output/')){
            const filename = String(name || '').trim() || 'video.mp4';
            return `/api/download-output?inline=1&url=${encodeURIComponent(raw)}&name=${encodeURIComponent(filename)}`;
        }
        if(!/^https?:\/\//i.test(raw)) return raw;
        let filename = String(name || '').trim();
        if(!filename){
            try { filename = decodeURIComponent(new URL(raw).pathname.split('/').filter(Boolean).pop() || 'video.mp4'); }
            catch(_) { filename = 'video.mp4'; }
        }
        return `/api/download-output?inline=1&url=${encodeURIComponent(raw)}&name=${encodeURIComponent(filename)}`;
    }
    // 图片与视频统一经过后端资源代理，避免桌面 WebView 将 /assets、/output
    // 解析到错误的页面 origin，或因远程站点缺少 CORS 而显示损坏图标。
    function mediaDisplayUrl(url, name='image.png'){
        return mediaPlaybackUrl(url, name || 'image.png');
    }

    function workThumbnail(item,eager=true){
        if (['missing','invalid'].includes(item.resource_status)) return '<span class="works-media-unavailable">' + (item.resource_status === 'missing' ? '原文件缺失' : '文件内容无效') + '</span>';
        const source = item.preview_url || mediaDisplayUrl(item.url, item.name);
        // 卡片统一使用小预览；打开作品后才创建视频播放器或解码原图。
        if (workMediaType(item) === 'video' && !item.preview_url) return '<span class="works-media-unavailable">点击播放视频</span>';
        // 可视行立即加载；上下缓冲行交给浏览器懒加载，避免一次排队几十张缩略图生成。
        return `<img src="${escapeHtml(source)}" alt="${escapeHtml(item.name)}" loading="${eager?'eager':'lazy'}" decoding="async" data-work-thumbnail="1">`;
    }
    // 卡片内容签名：相同 id 且签名未变的卡片直接复用 DOM，<img> 不重新创建、不重新加载。
    function cardSignature(item){
        return [item.id,item.trashed?1:0,item.favorite?1:0,item.name,item.prompt,item.model,item.created_at,item.kind,item.operation,
            item.resource_status,item.preview_url,item.url,item.media_type,item.mediaKind,item.original_name,item.filename,
            document.documentElement.lang].map(value=>String(value ?? '')).join('\u0001');
    }
    // 列表数据签名：卡片字段之外再包含预览、下载、对比使用的字段，用于判断刷新结果是否真的变化。
    function workSignature(item){
        return cardSignature(item)+'\u0002'+[item.download_name,item.download_sequence,item.width,item.height,item.source_url,item.media_revision,
            item.trashed_at,item.favorite_updated_at,item.metadata_updated_at,item.references_omitted,Array.isArray(item.references)?item.references.length:0]
            .map(value=>String(value ?? '')).join('\u0001');
    }
    function sameWorks(next,current){
        if(next.length!==current.length) return false;
        const known=new Map(current.map(item=>[item.id,workSignature(item)]));
        return next.every(item=>known.get(item.id)===workSignature(item));
    }

    function cache(){
        ['worksCount','worksTabs','worksSearch','worksKind','worksMediaFilter','worksSortOrder','worksRefresh','worksQuickCompare','worksClearAll','worksDownloadAll','worksGrid','worksEmpty','worksSelectionModeToggle','worksSelectionActions','worksSelectionCount','worksBatchFavorite','worksBatchDelete','worksBatchTrash','worksClearSelection','worksCompareDialog','compareWorkName','compareFavorite','closeWorksCompare','compareTargetSelect','compareTargetFileButton','compareTargetFile','compareBaseSelect','compareBaseFileButton','compareBaseFile','compareHint','worksCompareStage','worksBeforeImage','worksAfterImage','worksAfterClip','worksCompareHandle','worksZoomOut','compareWork','worksZoomReset','worksZoomIn','worksFullscreen','compareMeta','compareDownload','worksToast'].forEach(id => el[id]=byId(id));
        el.worksPreviewDialog=byId('outputLightbox');
        ['closeWorksPreview','worksPreviewFrame','worksPreviewImage','worksPreviewVideo','worksPreviewAudio','worksPreviewName','worksPreviewDownload','worksPreviewFullscreen','worksPreviewFit','worksPreviewCopy','worksPreviewPrevious','worksPreviewNext','worksPreviewMessage','outputGroupNumber','outputResolution','outputPromptText','outputCopyPromptBtn','outputRerunBtn','outputCompactRerunBtn'].forEach(id => el[id]=byId(id));
    }
    async function fetchJson(url,options={}){
        const response = await fetch(url,options);
        if(!response.ok){
            const data = await response.json().catch(() => ({}));
            throw new Error(data.detail || `HTTP ${response.status}`);
        }
        return response.json();
    }
    async function fetchListJson(url, signal, timeout=30000){
        const request = new AbortController();
        const cancel = () => request.abort();
        if(signal?.aborted) cancel();
        signal?.addEventListener('abort',cancel,{once:true});
        const timer = setTimeout(cancel,timeout);
        try {
            return await fetchJson(url,{cache:'no-store',signal:request.signal});
        } catch(error){
            if(request.signal.aborted && !signal?.aborted) throw new Error('作品更新超时，请重试');
            throw error;
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort',cancel);
        }
    }
    function toast(message){
        el.worksToast.textContent = message;
        el.worksToast.classList.add('show');
        clearTimeout(toast.timer);
        toast.timer=setTimeout(()=>el.worksToast.classList.remove('show'),2200);
    }
    function kindLabel(item){
        if(item.kind==='atlas') return '重构视界';
        const operations={try_on:'works.tryOn',pose_transfer:'works.poseTransfer',prop_replace:'works.propReplace',angle_change:'works.angleChange',background_change:'works.backgroundChange',universal:'works.universal'};
        if(item.kind==='ecommerce') return operations[item.operation] ? t(operations[item.operation]) : t('works.ecommerce');
        if(item.kind==='online') return t('works.online');
        return item.kind || t('works.image');
    }
    function dateText(timestamp){
        const value=Number(timestamp || 0);
        return value ? new Date(value*1000).toLocaleString() : '-';
    }
    function queryParams(cursor=''){
        const params = new URLSearchParams({limit:String(PAGE_LIMIT),include_trashed:state.tab === 'trash' ? 'true' : 'false'});
        if(cursor) params.set('cursor', cursor);
        if(state.tab === 'favorite') params.set('favorite','true');
        if(state.tab === 'trash') params.set('trashed_only','true');
        if(state.kind) params.set('kind', state.kind);
        if(state.search.trim()) params.set('search', state.search.trim());
        params.set('sort_order', state.sortOrder);
        params.set('media_type', state.mediaType);
        return params;
    }
    function serverVisible(item){
        if(state.tab === 'trash') return item.trashed;
        if(item.trashed) return false;
        if(state.tab === 'favorite' && !item.favorite) return false;
        return true;
    }
    function renderKinds(keepCurrent=false){
        const current=state.kind;
        const kinds=[...new Set(state.works.filter(serverVisible).map(item=>item.kind).filter(Boolean))].sort();
        // 恢复页面状态时作品尚未重新请求，保留已保存的类型筛选，等列表返回后再按实际类型校正。
        if(keepCurrent && current && !kinds.includes(current)) kinds.push(current);
        el.worksKind.innerHTML=`<option value="">${escapeHtml(t('works.allTypes'))}</option>`+kinds.map(kind=>`<option value="${escapeHtml(kind)}">${escapeHtml(kind==='ecommerce'?t('works.ecommerce'):kind==='online'?t('works.online'):kind==='atlas'?'重构视界':kind)}</option>`).join('');
        state.kind=kinds.includes(current)?current:'';
        el.worksKind.value=state.kind;
    }
    function renderViewControls(){
        el.worksMediaFilter?.querySelectorAll('[data-media-type]').forEach(button=>button.classList.toggle('active',button.dataset.mediaType===state.mediaType));
        el.worksSortOrder?.querySelectorAll('[data-sort-order]').forEach(button=>button.classList.toggle('active',button.dataset.sortOrder===state.sortOrder));
    }
    function workTimestamp(item){
        const value=Number(item?.created_at || 0);
        return Number.isFinite(value) ? (value > 10000000000 ? value / 1000 : value) : 0;
    }
    function sortWorksForDisplay(){
        state.works.sort((a,b)=>{
            const delta=workTimestamp(a)-workTimestamp(b);
            if(delta) return state.sortOrder === 'desc' ? -delta : delta;
            const left=String(a?.id || ''), right=String(b?.id || '');
            return state.sortOrder === 'desc' ? right.localeCompare(left) : left.localeCompare(right);
        });
    }
    function gridMetrics(){
        const width = Math.max(1, el.worksGrid.clientWidth || 1);
        const columns = Math.max(1, Math.floor((width + GRID_GAP) / (CARD_MIN_WIDTH + GRID_GAP)));
        const cardWidth = Math.floor((width - GRID_GAP * (columns - 1)) / columns);
        return {columns,cardWidth,rowHeight:CARD_HEIGHT + GRID_GAP};
    }
    function renderCard(item,index,metrics,eager=true){
        const col = index % metrics.columns;
        const row = Math.floor(index / metrics.columns);
        const left = col * (metrics.cardWidth + GRID_GAP);
        const top = row * metrics.rowHeight;
        const isVideo = workMediaType(item) === 'video';
        const selected = state.selectedIds.has(item.id);
        return `<article class="works-card ${item.trashed?'trashed':''} ${selected?'selected':''}" data-work-id="${escapeHtml(item.id)}" aria-selected="${selected?'true':'false'}" style="position:absolute;width:${metrics.cardWidth}px;left:${left}px;top:${top}px">
            <label class="works-card-checkbox" title="选择作品"><input type="checkbox" data-select-work="${escapeHtml(item.id)}" ${selected?'checked':''}><span aria-hidden="true">${selected?'✓':''}</span></label>
            <button class="works-card-media" type="button" data-preview-work="${escapeHtml(item.id)}">${workThumbnail(item,eager)}<span class="works-kind">${escapeHtml(kindLabel(item))}</span></button>
            ${item.trashed?'':`<button class="works-favorite ${item.favorite?'active':''}" type="button" data-favorite-work="${escapeHtml(item.id)}" aria-label="${escapeHtml(t('works.favorite'))}">${item.favorite?'★':'☆'}</button>`}
            <div class="works-card-body"><h2 title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</h2><p>${escapeHtml(item.prompt || t('works.noPrompt'))}</p>
                <div class="works-card-meta"><span>${escapeHtml(item.model || '-')}</span><span>${escapeHtml(dateText(item.created_at))}</span></div>
                <div class="works-card-actions"><button class="primary" type="button" data-compare-work="${escapeHtml(item.id)}">${escapeHtml(t('works.compare'))}</button><button type="button" data-download-work="${escapeHtml(item.id)}">${escapeHtml(t('works.download'))}</button><button type="button" data-reveal-work="${escapeHtml(item.id)}">${escapeHtml(t('works.openDirectory'))}</button><button type="button" data-trash-work="${escapeHtml(item.id)}" data-trash-value="${item.trashed?'false':'true'}">${escapeHtml(t(item.trashed?'works.restore':'works.moveToTrash'))}</button></div>
            </div></article>`;
    }
    // 卡片事件统一委托到网格容器，卡片复用或新建时都不需要重新绑定监听器。
    function handleGridClick(event){
        const target=event.target instanceof Element ? event.target : null;
        if(!target || !el.worksGrid.contains(target)) return;
        if(target.closest('[data-works-load-more]')){ loadWorks({reset:!state.nextCursor}); return; }
        const preview=target.closest('[data-preview-work]');
        if(preview){
            if(Date.now()<state.suppressCardClickUntil) return;
            if(state.selectionMode || state.shiftPressed || event.shiftKey){ event.preventDefault(); toggleSelection(preview.dataset.previewWork); return; }
            openPreview(preview.dataset.previewWork);
            return;
        }
        const action=target.closest('[data-compare-work],[data-favorite-work],[data-download-work],[data-reveal-work],[data-trash-work]');
        if(!action) return;
        if(action.dataset.compareWork!==undefined) openCompare(action.dataset.compareWork);
        else if(action.dataset.favoriteWork!==undefined) toggleFavorite(action.dataset.favoriteWork);
        else if(action.dataset.downloadWork!==undefined) downloadWork(state.works.find(item=>item.id===action.dataset.downloadWork));
        else if(action.dataset.revealWork!==undefined) revealWork(action.dataset.revealWork);
        else if(action.dataset.trashWork!==undefined) setTrashed(action.dataset.trashWork,action.dataset.trashValue==='true');
    }
    function handleGridChange(event){
        const input=event.target instanceof Element ? event.target.closest('[data-select-work]') : null;
        if(!input || !el.worksGrid.contains(input)) return;
        event.stopPropagation();
        const id=input.dataset.selectWork;
        if(input.checked) state.selectedIds.add(id); else state.selectedIds.delete(id);
        syncSelectionVisuals();
    }
    function applyCardSelection(card){
        const selected=state.selectedIds.has(card.dataset.workId);
        card.classList.toggle('selected',selected);
        card.setAttribute('aria-selected',selected?'true':'false');
        const input=card.querySelector('[data-select-work]');
        if(input) input.checked=selected;
        const indicator=input?.nextElementSibling;
        if(indicator) indicator.textContent=selected?'✓':'';
    }
    function syncSelectionVisuals(){
        el.worksGrid.querySelectorAll('[data-work-id]').forEach(applyCardSelection);
        renderSelectionActions();
    }
    function renderSelectionActions(){
        const count=state.selectedIds.size;
        el.worksSelectionActions?.classList.toggle('hidden',count===0);
        if(el.worksSelectionCount) el.worksSelectionCount.textContent=state.batchBusy ? `正在${state.batchBusyAction || '处理'} ${count} 项…` : `已选择 ${count} 项`;
        [el.worksBatchFavorite,el.worksBatchDelete,el.worksBatchTrash,el.worksClearSelection].forEach(button=>{ if(button) button.disabled=state.batchBusy; });
        el.worksSelectionActions?.classList.toggle('is-busy',state.batchBusy);
        el.worksSelectionModeToggle?.classList.toggle('active',state.selectionMode);
        el.worksSelectionModeToggle?.setAttribute('aria-checked',state.selectionMode?'true':'false');
        const indicator=el.worksSelectionModeToggle?.querySelector('span');
        if(indicator) indicator.textContent=state.selectionMode?'☑':'☐';
        el.worksGrid?.classList.toggle('selection-mode',state.selectionMode);
    }
    function toggleSelection(workId){
        const id=String(workId || '').trim();
        if(!id) return;
        if(state.selectedIds.has(id)) state.selectedIds.delete(id); else state.selectedIds.add(id);
        syncSelectionVisuals();
    }
    function clearSelection(){
        if(state.batchBusy) return;
        state.selectedIds.clear();
        syncSelectionVisuals();
    }
    function toggleSelectionMode(){
        state.selectionMode=!state.selectionMode;
        if(!state.selectionMode) state.selectedIds.clear();
        renderVirtual(true);
    }
    function updateSelectionRect(drag,event){
        const left=Math.min(drag.startX,event.clientX), top=Math.min(drag.startY,event.clientY);
        const right=Math.max(drag.startX,event.clientX), bottom=Math.max(drag.startY,event.clientY);
        Object.assign(drag.rect.style,{left:`${left}px`,top:`${top}px`,width:`${Math.max(1,right-left)}px`,height:`${Math.max(1,bottom-top)}px`});
        const selected=new Set(drag.base);
        el.worksGrid.querySelectorAll('[data-work-id]').forEach(card=>{
            const box=card.getBoundingClientRect();
            if(left<box.right && right>box.left && top<box.bottom && bottom>box.top) selected.add(card.dataset.workId);
        });
        state.selectedIds=selected;
        syncSelectionVisuals();
    }
    function endSelectionDrag(event){
        const drag=state.selectionDrag;
        if(!drag) return;
        document.removeEventListener('mousemove',drag.onMove);
        document.removeEventListener('mouseup',drag.onUp);
        if(drag.raf) cancelAnimationFrame(drag.raf);
        if(drag.lastEvent && drag.moved) updateSelectionRect(drag,drag.lastEvent);
        drag.rect.remove();
        if(!drag.moved){
            const card=drag.startTarget?.closest?.('[data-work-id]');
            if(card) toggleSelection(card.dataset.workId);
        }
        state.suppressCardClickUntil=Date.now()+80;
        state.selectionDrag=null;
    }
    function beginSelectionDrag(event){
        const selectionGesture=state.selectionMode || state.shiftPressed || event.shiftKey;
        if(!selectionGesture || event.button!==0 || event.target.closest?.('.works-card-checkbox,input,select,textarea,button:not(.works-card-media)')) return;
        event.preventDefault();
        event.stopPropagation();
        const rect=document.createElement('div');
        rect.className='works-selection-rect';
        document.body.appendChild(rect);
        const drag={startX:event.clientX,startY:event.clientY,startTarget:event.target,base:new Set(state.selectedIds),rect,moved:false,onMove:null,onUp:null};
        drag.onMove=moveEvent=>{
            if(Math.abs(moveEvent.clientX-drag.startX)>3 || Math.abs(moveEvent.clientY-drag.startY)>3) drag.moved=true;
            drag.lastEvent=moveEvent;
            if(drag.raf) return;
            drag.raf=requestAnimationFrame(()=>{
                drag.raf=0;
                if(state.selectionDrag===drag && drag.lastEvent) updateSelectionRect(drag,drag.lastEvent);
            });
        };
        drag.onUp=upEvent=>endSelectionDrag(upEvent);
        state.selectionDrag=drag;
        document.addEventListener('mousemove',drag.onMove);
        document.addEventListener('mouseup',drag.onUp,{once:true});
    }
    function renderVirtual(force=false){
        const metrics = gridMetrics();
        // API total 仅用于计数；未收到的作品不能撑开可滚动的空白占位区。
        const visibleWorks = state.works.filter(serverVisible);
        const visibleTotal = Math.max(0, state.total - (state.works.length - visibleWorks.length));
        const totalRows = Math.ceil(visibleWorks.length / metrics.columns);
        const scrollTop = el.worksGrid.scrollTop || 0;
        const visibleRows = Math.ceil((el.worksGrid.clientHeight || 600) / metrics.rowHeight);
        const startRow = Math.max(0, Math.floor(scrollTop / metrics.rowHeight) - OVERSCAN_ROWS);
        const endRow = Math.min(totalRows, startRow + visibleRows + OVERSCAN_ROWS * 2);
        const start = startRow * metrics.columns;
        const end = Math.min(visibleWorks.length, endRow * metrics.columns);
        el.worksCount.textContent=String(visibleTotal);
        el.worksGrid.classList.toggle('hidden',visibleTotal===0 && !state.loading && !state.loadError);
        el.worksEmpty.classList.toggle('hidden',visibleTotal!==0 || state.loading || Boolean(state.loadError));
        if(el.worksDownloadAll) el.worksDownloadAll.disabled = !visibleTotal;
        if(el.worksClearAll) el.worksClearAll.disabled = !visibleTotal;
        el.worksTabs.querySelectorAll('[data-tab]').forEach(button=>button.classList.toggle('active',button.dataset.tab===state.tab));
        renderViewControls();
        renderSelectionActions();
        if(!force && state.renderStart === start && state.renderEnd === end) return;
        state.renderStart = start;
        state.renderEnd = end;
        const contentHeight = Math.max(0, totalRows * metrics.rowHeight - GRID_GAP);
        const hasFooter = state.loading || state.nextCursor || state.loadError;
        const spacerHeight = contentHeight + (hasFooter ? 64 : 0);
        const footerStyle = `top:${contentHeight + 12}px;bottom:auto`;
        const loading = state.loading ? `<div class="works-loading" role="status" style="${footerStyle}">加载中...</div>`
            : hasFooter ? `<button type="button" class="works-loading" data-works-load-more style="${footerStyle}">${state.loadError ? `${escapeHtml(state.loadError)} · 点击重试` : '加载更多'}</button>` : '';
        const spacer = ensureVirtualSpacer();
        spacer.style.height = `${spacerHeight}px`;
        const firstVisibleRow = Math.floor(scrollTop / metrics.rowHeight);
        const lastVisibleRow = firstVisibleRow + visibleRows;
        const nodes = [];
        visibleWorks.slice(start,end).forEach((item,i)=>{
            const index = start + i;
            const row = Math.floor(index / metrics.columns);
            nodes.push(cardNode(item,index,metrics,row>=firstVisibleRow && row<=lastVisibleRow));
        });
        const wanted = new Set(nodes);
        [...spacer.children].forEach(child=>{ if(!wanted.has(child)) child.remove(); });
        let reference = spacer.firstElementChild;
        for(const node of nodes){
            if(node === reference){ reference = reference.nextElementSibling; continue; }
            spacer.insertBefore(node, reference);
        }
        if(loading){
            if(virtualFooterHtml !== loading || !virtualFooter){
                const template = document.createElement('template');
                template.innerHTML = loading;
                virtualFooter = template.content.firstElementChild;
                virtualFooterHtml = loading;
            }
            spacer.appendChild(virtualFooter);
        }
        trimCardCache();
    }
    const CARD_CACHE_LIMIT = 360;
    const cardCache = new Map();
    let virtualSpacer = null;
    let virtualFooter = null;
    let virtualFooterHtml = '';
    function ensureVirtualSpacer(){
        if(virtualSpacer && virtualSpacer.parentNode === el.worksGrid) return virtualSpacer;
        virtualSpacer = document.createElement('div');
        virtualSpacer.className = 'works-virtual-spacer';
        virtualSpacer.style.position = 'relative';
        el.worksGrid.replaceChildren(virtualSpacer);
        cardCache.clear();
        return virtualSpacer;
    }
    function cardNode(item,index,metrics,eager){
        const signature = cardSignature(item);
        let entry = cardCache.get(item.id);
        // 缩略图曾加载失败的卡片在重新进入视口时重建，给缩略图一次重试机会；仍在视口内的不打扰。
        const retry = entry && !entry.node.isConnected && entry.node.dataset.thumbnailFailed === '1';
        if(!entry || entry.signature !== signature || retry){
            const template = document.createElement('template');
            template.innerHTML = renderCard(item,index,metrics,eager);
            entry = {node:template.content.firstElementChild, signature, layout:''};
        }
        cardCache.delete(item.id);
        cardCache.set(item.id, entry);
        const col = index % metrics.columns;
        const layout = `${col * (metrics.cardWidth + GRID_GAP)}:${Math.floor(index / metrics.columns) * metrics.rowHeight}:${metrics.cardWidth}`;
        if(entry.layout !== layout){
            const [left,top,width] = layout.split(':');
            Object.assign(entry.node.style,{position:'absolute',left:`${left}px`,top:`${top}px`,width:`${width}px`});
            entry.layout = layout;
        }
        applyCardSelection(entry.node);
        return entry.node;
    }
    function trimCardCache(){
        if(cardCache.size <= CARD_CACHE_LIMIT) return;
        for(const [id,entry] of cardCache){
            if(cardCache.size <= CARD_CACHE_LIMIT) break;
            if(!entry.node.isConnected) cardCache.delete(id);
        }
    }
    let worksLoadId = 0;
    let worksLoadController = null;
    let initialViewReady = false;
    let lastForegroundRefresh = 0;
    // 修订号未变时不重新拉列表；仍按此间隔做一次完整刷新，让外部删除/替换文件最多滞后约两分钟。
    const FULL_REFRESH_INTERVAL_MS = 120000;
    let lastFullLoadAt = 0;
    let revisionCheck = null;
    function refreshOnForeground(force=false){
        if(window.frameElement && !window.frameElement.classList.contains('active')) return;
        if(!initialViewReady || document.hidden || (!force && Date.now()-lastForegroundRefresh<1500)) return;
        lastForegroundRefresh=Date.now();
        void refreshIfChanged();
    }
    function refreshIfChanged(){
        if(revisionCheck || state.loading) return revisionCheck;
        revisionCheck=(async()=>{
            let revision='';
            // 旧后端没有修订号接口时请求失败，回退为原来的完整刷新。
            try { revision=String((await fetchListJson('/api/works/revision',null,10000)).revision || ''); } catch(_) {}
            const stale=Date.now()-lastFullLoadAt>=FULL_REFRESH_INTERVAL_MS;
            if((revision && revision===state.revision && !stale) || state.loading) return;
            await loadWorks({reset:true,preserve:true});
        })().finally(()=>{revisionCheck=null;});
        return revisionCheck;
    }
    const completedPageCursors = new Set();
    let currentWorksLoad;
    function loadWorks(options={}){
        if(!options.reset && currentWorksLoad) return currentWorksLoad;
        const loading=loadWorksPage(options).finally(()=>{
            if(currentWorksLoad===loading) currentWorksLoad=null;
        });
        currentWorksLoad=loading;
        return loading;
    }
    async function loadWorksPage({reset=false,preserve=false}={}){
        if(!reset && !state.nextCursor) return;
        worksLoadController?.abort();
        const controller = new AbortController();
        worksLoadController = controller;
        const loadId = ++worksLoadId;
        state.loading = true;
        state.loadError = '';
        let received = false;
        let unchanged = false;
        const valid = pageSession?.guard() || (()=>true);
        // 页面状态只保存条数与滚动位置；恢复时按这些信息重新请求，而不是使用快照里的作品数组。
        const hadWorks = state.works.length > 0;
        const previousScroll = state.restoreScroll ?? el.worksGrid.scrollTop;
        const metrics = gridMetrics();
        const visibleCount = metrics.columns * Math.ceil((previousScroll + el.worksGrid.clientHeight) / metrics.rowHeight);
        const previousCount = Math.max(state.works.length, Math.min(state.restoreCount, visibleCount));
        state.restoreScroll = null;
        state.restoreCount = 0;
        el.worksRefresh.disabled=true;
        try {
            if(reset && !preserve){
                state.works=[];
                state.total=0;
                state.nextCursor='';
                completedPageCursors.clear();
                state.selectedIds.clear();
                state.renderStart=-1;
                state.renderEnd=-1;
                el.worksGrid.scrollTop=0;
            }
            if(!preserve || !hadWorks) renderVirtual(true);
            const requestedCursor = reset ? '' : state.nextCursor;
            const params = queryParams(requestedCursor);
            const fetchPage = cursorParams => fetchListJson(`/api/works?${cursorParams}`,controller.signal);
            if(reset && (!hadWorks || !preserve)){
                // 即使全量核对正被写事务或另一请求占用，也能先展示已提交的账号索引。
                void fetchJson(`/api/works/indexed-page?${params}`, {cache:'no-store',signal:controller.signal})
                    .then(page=>{
                        if(loadId !== worksLoadId || !state.loading || state.works.length || !page.works?.length) return;
                        state.works=page.works;
                        state.total=page.total;
                        renderKinds();
                        renderVirtual(true);
                    }).catch(()=>{});
            }
            let data=await fetchPage(params);
            if(loadId !== worksLoadId) return;
            const revisions=new Set([String(data.revision || '')]);
            if(preserve){
                const seen=new Set();
                if(!hadWorks && data.works?.length){
                    state.works=data.works;
                    state.total=data.total;
                    renderKinds();
                    renderVirtual(true);
                }
                while(data.next_cursor && (data.works || []).length < previousCount && !seen.has(data.next_cursor)){
                    seen.add(data.next_cursor);
                    const next=await fetchPage(queryParams(data.next_cursor));
                    if(loadId !== worksLoadId) return;
                    revisions.add(String(next.revision || ''));
                    data={...next,works:[...(data.works || []),...(next.works || [])]};
                }
                // 刷新期间用户改过列表时丢弃旧结果；恢复中的空列表没有可保护的内容，直接采用。
                if(hadWorks && !valid()) { unchanged=true; return; }
                unchanged=hadWorks && sameWorks(data.works || [],state.works);
            }
            if(loadId !== worksLoadId) return;
            // 多页跨越了不同修订时置空，下一次检查必然重新拉取，避免把混合数据当成最新。
            const pageRevision=revisions.size===1 ? [...revisions][0] : '';
            if(reset){ state.revision=pageRevision; lastFullLoadAt=Date.now(); }
            else if(pageRevision!==state.revision) state.revision='';
            const merged = reset ? (data.works || []) : [...state.works, ...(data.works || [])];
            state.works = [...new Map(merged.map(item=>[item.id,item])).values()];
            sortWorksForDisplay();
            state.total = Number(data.total || state.works.length);
            state.nextCursor = data.next_cursor || '';
            if(reset) completedPageCursors.clear();
            completedPageCursors.add(requestedCursor);
            if(state.nextCursor && completedPageCursors.has(state.nextCursor)){
                state.nextCursor = '';
                throw new Error('作品分页未前进，请刷新列表');
            }
            renderKinds();
            if(preserve && !hadWorks){
                // 恢复路径：先按新数据撑开虚拟列表高度，再回到保存的滚动位置。
                state.loading=false;
                renderVirtual(true);
            }
            if(preserve) el.worksGrid.scrollTop=previousScroll;
            pageSession?.checkpoint();
            received = true;
        } catch(error){
            if(loadId === worksLoadId && error.name !== 'AbortError'){
                state.loadError = error.message;
                toast(state.loadError);
            }
        }
        finally {
            if(loadId !== worksLoadId) return;
            controller.abort();
            state.loading=false;
            el.worksRefresh.disabled=false;
            if(!unchanged) renderVirtual(true);
            // 短页或高屏幕可能没有新的 scroll 事件；成功后检查是否还需补足视口。
            if(received) requestAnimationFrame(handleScroll);
        }
    }
    function scheduleReload(){
        clearTimeout(scheduleReload.timer);
        scheduleReload.timer=setTimeout(()=>loadWorks({reset:true}),220);
    }
    async function toggleFavorite(workId){
        const work=state.works.find(item=>item.id===workId);
        if(!work) return;
        try {
            const data=await fetchJson(`/api/works/${encodeURIComponent(work.id)}/favorite`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({favorite:!work.favorite})});
            Object.assign(work,data.work || {favorite:!work.favorite});
            if(state.compareWork?.id===work.id) state.compareWork=work;
            renderVirtual(true);
            syncCompareFavorite();
            pageSession?.mark();pageSession?.checkpoint();
        } catch(error){ toast(error.message); }
    }
    async function updateMetadata(workId,changes){
        const data=await fetchJson(`/api/works/${encodeURIComponent(workId)}/metadata`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(changes)});
        const index=state.works.findIndex(item=>item.id===workId);
        if(index>=0) state.works[index]=data.work;
        if(state.compareWork?.id===workId) state.compareWork=data.work;
        renderKinds();renderVirtual(true);syncCompareFavorite();
        pageSession?.mark();pageSession?.checkpoint();
        return data.work;
    }
    async function setTrashed(workId,trashed){
        try {
            await updateMetadata(workId,{trashed});
            if(state.compareWork?.id===workId && trashed) closeCompare();
            toast(t(trashed?'works.trashedDone':'works.restoredDone'));
            state.selectedIds.delete(workId);
            scheduleReload();
        } catch(error){ toast(error.message); }
    }
    async function revealWork(workId){
        const work=state.works.find(item=>item.id===workId);if(!work)return;
        try {
            await fetchJson(`/api/works/${encodeURIComponent(work.id)}/reveal`,{method:'POST'});
            toast(t('works.openDirectoryDone'));
        } catch(error){ toast(error.message || t('works.openDirectoryFailed')); }
    }
    function availableWorks(){return state.works.filter(item=>!item.trashed);}
    function downloadableWorks(){return state.works.filter(item=>!item.trashed && item.url);}
    function comparisonOptions(work){
        const options=[];
        if(work?.source_url) options.push({value:'source',label:t('works.originalReference'),url:work.source_url});
        availableWorks().filter(item=>item.id!==work?.id).slice(0,200).forEach(item=>options.push({value:item.id,label:item.name,url:item.url}));
        return options;
    }
    function renderCompareMeta(work){
        const values=work?[work.model,work.width&&work.height?`${work.width}x${work.height}`:'',dateText(work.created_at)].filter(Boolean):[];
        el.compareMeta.innerHTML=values.map(value=>`<span>${escapeHtml(value)}</span>`).join('');
    }
    function syncCompareFavorite(){
        el.compareFavorite.disabled=!state.compareWork;
        el.compareFavorite.textContent=state.compareWork?.favorite?'★':'☆';
        el.compareFavorite.title=state.compareWork?t(state.compareWork.favorite?'works.unfavorite':'works.favorite'):t('works.localWork');
    }
    function renderTargetOptions(preferred=''){
        const targets=availableWorks().slice(0,500);
        const selectedTrash=state.works.find(item=>item.id===preferred && item.trashed);
        if(selectedTrash) targets.unshift(selectedTrash);
        const options=targets.map(item=>`<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`);
        if(state.localTargetUrl) options.unshift(`<option value="local">${escapeHtml(t('works.localWork'))}</option>`);
        if(!options.length) options.push(`<option value="">${escapeHtml(t('works.chooseTargetPrompt'))}</option>`);
        el.compareTargetSelect.innerHTML=options.join('');
        if(preferred && [...el.compareTargetSelect.options].some(item=>item.value===preferred)) el.compareTargetSelect.value=preferred;
    }
    function selectedTarget(){
        if(el.compareTargetSelect.value==='local' && state.localTargetUrl) return {id:'',name:t('works.localWork'),url:state.localTargetUrl,local:true};
        return state.works.find(item=>item.id===el.compareTargetSelect.value) || null;
    }
    function renderBaseOptions(work){
        const previous=el.compareBaseSelect.value;
        const options=comparisonOptions(work);
        if(state.localBaseUrl) options.unshift({value:'local',label:t('works.localBase'),url:state.localBaseUrl});
        el.compareBaseSelect.innerHTML=options.length?options.map(item=>`<option value="${escapeHtml(item.value)}" data-url="${escapeHtml(item.url)}">${escapeHtml(item.label)}</option>`).join(''):`<option value="">${escapeHtml(t('works.chooseBasePrompt'))}</option>`;
        if(previous && [...el.compareBaseSelect.options].some(item=>item.value===previous)) el.compareBaseSelect.value=previous;
    }
    function applyComparison(reset=true){
        const target=selectedTarget();
        state.compareWork=target && !target.local ? target : null;
        const baseUrl=el.compareBaseSelect.selectedOptions[0]?.dataset?.url || '';
        const targetUrl=target?.url || '';
        state.compareViewer.setImages(mediaDisplayUrl(baseUrl, 'compare-base.png'), mediaDisplayUrl(targetUrl, target?.name || 'compare-target.png'));
        if(reset) state.compareViewer.reset();
        el.compareWorkName.textContent=target?.name || t('works.freeCompare');
        el.compareHint.textContent=baseUrl&&targetUrl?t('works.compareHint'):t('works.chooseTwoImages');
        renderCompareMeta(state.compareWork);
        syncCompareFavorite();
        el.compareDownload.disabled=!targetUrl;
        el.compareDownload.onclick=()=>target&&downloadWork(target);
    }
    function syncCompareTarget(){
        const target=selectedTarget();
        renderBaseOptions(target);
        applyComparison();
    }
    function previewWorks(){
        return state.works.filter(work=>work.url && serverVisible(work));
    }
    function previewMessage(message, transient=false){
        clearTimeout(previewMessage.timer);
        el.worksPreviewMessage.textContent=message;
        if(transient) previewMessage.timer=setTimeout(()=>previewMessage(''),2600);
    }
    function previewRequest(preview, prompt){
        const run=preview.generation?.run;
        const request=run?.image_request || run?.request;
        const references=request?.reference_images || run?.refs || [];
        if(!prompt || !request?.provider_id || !request.model || !request.size || !request.quality || references.some(ref=>!ref?.url)) return null;
        const {provider_id,model,size,quality,operation}=request;
        const {style_reference_url,generation_parameters}={...preview.generation.parameters,...request};
        return {prompt,provider_id,model,size,quality,operation,style_reference_url,generation_parameters,
            reference_images:references,n:1,auto_optimize_prompt:false,prompt_context:{node_type:'fullscreen-rerun',reference_count:references.length}};
    }
    function renderPreviewDetails(preview){
        const {work,kind,generation,loadingMetadata,source}=preview;
        // 画布列表会用节点标题作搜索索引，详情仅显示确实保存的提示词。
        const listedPrompt=work.source==='canvas' ? '' : (work.prompt || '');
        const prompt=generation?.run?.request?.prompt_optimized || generation?.run?.prompt || listedPrompt;
        const meta=generation || {run:{prompt,refs:work.references || [],image_request:{
            provider_id:work.provider_id,model:work.model,size:work.width&&work.height?`${work.width}x${work.height}`:''
        }}};
        const payload=kind==='image' ? previewRequest(preview,prompt) : null;
        el.outputPromptText.textContent=prompt || (loadingMetadata ? '正在读取生成记录…' : '此图片未保存生成提示词。');
        el.outputCopyPromptBtn.onclick=async()=>{
            const copied=await window.copyTextToClipboard(prompt);
            if(state.preview===preview) previewMessage(copied?'已复制提示词':'复制失败，请选中提示词后手动复制',true);
        };
        el.outputRerunBtn.onclick=()=>void rerunPreviewWork(preview,payload);
        window.CanvasFullscreenPreview.update({
            meta:{...meta,url:source},prompt,url:source,name:work.name,kind,
            sourceKey:work.source_key || `works:${work.id}`,favoriteKey:work.favorite_key,
            platform:work.provider_name,downloadUrl:mediaDisplayUrl(source,work.name),
            canRerun:!!payload && !previewReruns.has(work.id),canFavorite:!loadingMetadata && !['missing','invalid'].includes(work.resource_status),
            allowMetadataLookup:false,
            openSaved:item=>openPreview('',item)
        });
    }
    async function loadPreviewMetadata(preview){
        try{
            const data=await fetchJson('/api/canvas-preview/metadata?url='+encodeURIComponent(preview.source));
            if(data.generation) preview.generation={...data.generation,generation_source:data.source};
        }catch(_){
            // 旧作品、非本地媒体继续显示作品列表中已保存的字段。
        }
        preview.loadingMetadata=false;
        if(state.preview===preview) renderPreviewDetails(preview);
    }
    function updatePreviewPosition(preview){
        const works=previewWorks();
        const index=preview.saved ? -1 : works.findIndex(work=>work.id===preview.work.id);
        const more=!!state.nextCursor || state.total>works.length;
        el.outputGroupNumber.hidden=index<0;
        el.outputGroupNumber.textContent=index<0 ? '' : String(index+1);
        el.outputGroupNumber.setAttribute('aria-label',index<0 ? '' : `列表第 ${index+1} 项`);
        el.worksPreviewPrevious.hidden=el.worksPreviewNext.hidden=index<0 || (!more && works.length<2);
    }
    function openPreview(workId='', saved=null){
        const work=saved || state.works.find(item=>item.id===workId && item.url);
        if(!work?.url) return;
        const kind=saved ? 'image' : workMediaType(work);
        const source=work.preview_source || work.url;
        const preview={work,kind,source,saved,generation:work.generation,loadingMetadata:kind==='image' && !work.generation};
        state.preview=preview;
        window.CanvasFullscreenPreview.closeGallery();
        previewMessage('');
        const dialog=el.worksPreviewDialog;
        const image=el.worksPreviewImage;
        const isVideo=kind==='video';
        dialog.dataset.mediaKind=kind;
        image.hidden=kind!=='image';
        el.worksPreviewVideo.hidden=!isVideo;
        el.worksPreviewAudio.hidden=kind!=='audio';
        el.worksPreviewFit.hidden=el.worksPreviewCopy.hidden=image.hidden;
        el.worksPreviewName.textContent=work.name || t('works.work');
        el.outputResolution.textContent=work.width&&work.height ? `${work.width} × ${work.height}` : '';
        image.alt=work.name || t('works.work');
        clearPreviewMedia(el.worksPreviewVideo);
        clearPreviewMedia(el.worksPreviewAudio);
        image.removeAttribute('src');
        if(kind==='image'){
            const url=mediaDisplayUrl(source,work.name);
            const original=new Image();
            original.src=url;
            preview.original=original.decode().then(()=>original);
            image.src=work.preview_url || url;
            void preview.original.then(decoded=>{
                if(state.preview!==preview) return;
                image.src=url;
                el.outputResolution.textContent=`${decoded.naturalWidth} × ${decoded.naturalHeight}`;
            },()=>{
                if(state.preview===preview) previewMessage('原图加载失败');
            });
        }else{
            const player=isVideo ? el.worksPreviewVideo : el.worksPreviewAudio;
            player.src=mediaPlaybackUrl(source,work.name);
        }
        state.previewController.reset();
        updatePreviewPosition(preview);
        renderPreviewDetails(preview);
        if(!dialog.open){
            dialog.showModal();
            el.closeWorksPreview.focus({preventScroll:true});
        }else if(!dialog.contains(document.activeElement)){
            el.closeWorksPreview.focus({preventScroll:true});
        }
        void window.CanvasFullscreenPreview.loadMode();
        if(preview.loadingMetadata) void loadPreviewMetadata(preview);
    }
    function clearPreviewMedia(player){
        if(!player.hasAttribute('src')) return;
        player.pause();
        player.removeAttribute('src');
        player.load();
    }
    function resetPreview(){
        if(el.worksPreviewDialog.open) return;
        if(isWorkPreviewFullscreen()) document.exitFullscreen?.().catch?.(()=>{});
        state.preview=null;
        window.CanvasFullscreenPreview.clear();
        el.worksPreviewImage.removeAttribute('src');
        clearPreviewMedia(el.worksPreviewVideo);
        clearPreviewMedia(el.worksPreviewAudio);
        state.previewController.reset();
    }
    function closePreview(){ el.worksPreviewDialog.close(); }
    async function copyPreviewText(text){
        try{
            await navigator.clipboard.writeText(text);
            return true;
        }catch(_){
            const field=document.createElement('textarea');
            const focus=document.activeElement;
            field.value=text;
            field.style.cssText='position:absolute;opacity:0;pointer-events:none';
            el.worksPreviewDialog.append(field);
            field.select();
            try{return document.execCommand('copy');}
            catch(_){return false;}
            finally{field.remove();focus?.focus({preventScroll:true});}
        }
    }
    async function copyPreviewImage(){
        const preview=state.preview;
        if(!preview?.original) return;
        const button=el.worksPreviewCopy;
        button.setAttribute('aria-busy','true');
        try{
            const png=preview.original.then(image=>{
                const canvas=document.createElement('canvas');
                canvas.width=image.naturalWidth;
                canvas.height=image.naturalHeight;
                canvas.getContext('2d').drawImage(image,0,0);
                return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob ? resolve(blob) : reject(new Error('无法读取原图')),'image/png'));
            });
            await navigator.clipboard.write([new ClipboardItem({'image/png':png})]);
            if(state.preview===preview) previewMessage('已复制原图',true);
        }catch(_){
            if(state.preview===preview) previewMessage('复制原图失败，可使用下载保存原图',true);
        }finally{
            button.removeAttribute('aria-busy');
        }
    }
    async function rerunPreviewWork(preview,payload){
        const id=preview.work.id;
        if(!payload || previewReruns.has(id)) return;
        previewReruns.add(id);
        renderPreviewDetails(preview);
        const report=(message,transient=true)=>{
            if(el.worksPreviewDialog.open && state.preview?.work.id===id) previewMessage(message,transient);
            else if(!el.worksPreviewDialog.open) toast(message);
        };
        try{
            report('正在提交重新生成…',false);
            const task=await fetchJson('/api/online-image-tasks',{
                method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)
            });
            report('已提交，成图后会出现在作品管理',false);
            const taskUrl='/api/online-image-tasks/'+encodeURIComponent(task.task_id);
            let status=task;
            while(['queued','running'].includes(status.status)){
                await new Promise(resolve=>setTimeout(resolve,1800));
                status=await fetchJson(taskUrl,{cache:'no-store'});
            }
            if(status.status==='succeeded'){
                await loadWorks({reset:true,preserve:true});
                if(el.worksPreviewDialog.open && state.preview) updatePreviewPosition(state.preview);
                report('重新生成完成，已更新作品列表');
            }else if(status.status==='jimeng_pending'){
                report(`即梦仍在排队，提交 ID：${status.submit_id}`,false);
            }else{
                throw new Error(status.error || '重新生成失败');
            }
        }catch(error){
            report(error.message || '重新生成失败',false);
        }finally{
            previewReruns.delete(id);
            if(el.worksPreviewDialog.open && state.preview?.work.id===id) renderPreviewDetails(state.preview);
        }
    }
    function isWorkPreviewFullscreen(){
        const fullscreen=document.fullscreenElement;
        return fullscreen === el.worksPreviewFrame || fullscreen === el.worksPreviewVideo;
    }
    async function navigatePreview(direction){
        const current=state.preview;
        if(!current || current.saved) return;
        let works=previewWorks();
        let index=works.findIndex(work=>work.id===current.work.id);
        if(index<0) return;
        if(works.length<2 && !(direction>0 && state.nextCursor)) return;
        // 视频自身的全屏仅能显示当前播放器，切换前将全屏交给作品预览容器。
        if(document.fullscreenElement===el.worksPreviewVideo){
            try { await el.worksPreviewFrame.requestFullscreen({navigationUI:'hide'}); }
            catch(error) { previewMessage(error.message || t('works.preview'),true); return; }
        }
        if(direction>0 && index===works.length-1 && state.nextCursor){
            await loadWorks();
            works=previewWorks();
            index=works.findIndex(work=>work.id===current.work.id);
            if(index===works.length-1 && (state.nextCursor || state.loadError)) return;
        }
        if(!el.worksPreviewDialog.open || state.preview!==current || index<0 || works.length<2) return;
        const next=works[(index+direction+works.length)%works.length];
        openPreview(next.id);
    }
    async function togglePreviewFullscreen(){
        if(document.fullscreenElement === el.worksPreviewFrame){
            await document.exitFullscreen?.();
            return;
        }
        try { await el.worksPreviewFrame.requestFullscreen?.({navigationUI:'hide'}); }
        catch(error) { previewMessage(error.message || t('works.preview'),true); }
    }
    function handlePreviewFullscreenKeydown(event){
        const video=el.worksPreviewVideo;
        const isSpace=event.code==='Space' || event.key===' ';
        const isPreviewVideoOpen=Boolean(el.worksPreviewDialog?.open && video && !video.hidden);
        const fullscreen=document.fullscreenElement;
        const isVideoFullscreen=Boolean(fullscreen && (fullscreen===video || fullscreen.contains(video)));
        const isEditableTarget=event.target?.matches?.('input,textarea,select,[contenteditable="true"]');
        if(!isPreviewVideoOpen || !isSpace || (!isVideoFullscreen && isEditableTarget) || event.altKey || event.ctrlKey || event.metaKey) return;
        // 在原生 video 控件处理之前接管；keyup 也消费，避免聚焦按钮再次触发 click。
        event.preventDefault();
        event.stopImmediatePropagation();
        if(event.type==='keyup' || event.repeat) return;
        if(video.paused || video.ended) video.play().catch(error=>toast(error.message || t('works.preview')));
        else video.pause();
    }
    function handlePreviewNavigationKeydown(event){
        if(!el.worksPreviewDialog.open) return;
        const overlay=[byId('outputFavoriteGallery'),byId('outputPromptHistory')].find(item=>!item.hidden);
        if(event.key==='Escape'){
            if(!overlay && isWorkPreviewFullscreen()) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            if(overlay){
                window.CanvasFullscreenPreview.closeGallery();
                byId(overlay.id==='outputFavoriteGallery' ? 'outputFavoritesOpen' : 'outputPromptHistoryBtn').focus();
            }else closePreview();
            return;
        }
        if(overlay || event.target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])')) return;
        if(event.key!=='ArrowLeft' && event.key!=='ArrowRight') return;
        const action=window.ShortcutActions?.findAction(event,'editor');
        if(action?.id!=='editor.previous' && action?.id!=='editor.next') return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if(!event.repeat) void navigatePreview(action.id==='editor.next' ? 1 : -1);
    }
    function openCompare(workId=''){
        const work=state.works.find(item=>item.id===workId) || state.works.find(item=>!item.trashed);
        if(!state.compareViewer) state.compareViewer=new window.CompareViewer({root:el.worksCompareStage,before:el.worksBeforeImage,after:el.worksAfterImage,afterClip:el.worksAfterClip,handle:el.worksCompareHandle,zoomOutButton:el.worksZoomOut,zoomLabel:el.worksZoomReset,zoomInButton:el.worksZoomIn,fullscreenButton:el.worksFullscreen});
        renderTargetOptions(work?.id || '');
        if(work) el.compareTargetSelect.value=work.id;
        syncCompareTarget();
        el.worksCompareDialog.showModal();
    }
    function closeCompare(){el.worksCompareDialog.close();}
    function extensionFromWork(work){
        const source=String(work?.original_name || work?.url || '').split('?')[0].split('#')[0];
        if(/\.(jpg|jpeg)_x$/i.test(source)) return '.jpg';
        const match=source.replace(/_x$/i,'').match(/\.(png|jpe?g|webp|gif|bmp|avif|tiff?|mp4|webm|mov|m4v|avi|mkv|mp3|wav|m4a|aac|ogg|flac)$/i);
        return match?match[0].toLowerCase().replace('.jpeg','.jpg'):'.png';
    }
    function workDatePart(work){
        const value=Number(work?.created_at || 0);
        const date=value?new Date(value*1000):new Date();
        const pad=n=>String(n).padStart(2,'0');
        return `${date.getFullYear()}${pad(date.getMonth()+1)}${pad(date.getDate())}`;
    }
    function padSequence(value){return String(Math.max(1,Number(value)||1)).padStart(6,'0');}
    function workDownloadName(work){
        return work?.download_name || `SHIYIN-${padSequence(work?.download_sequence || 1)}-${workDatePart(work)}${extensionFromWork(work)}`;
    }
    function resourceDownloadName(work){
        // 统一命名：画布工程名 + 时间（无连字符）+ 后缀；没有画布来源的作品用 SHIYIN。
        const naming=window.ShiyinResourceNaming;
        if(!naming) return workDownloadName(work);
        const ext=(workDownloadName(work).match(/\.([0-9a-z]{1,8})$/i)||[])[1]||'';
        return naming.build({title:work?.canvas_title||'SHIYIN',ext,date:new Date(),fallback:'SHIYIN'});
    }
    function downloadWork(work){
        if(!work?.url)return;
        const name=resourceDownloadName(work);
        const link=document.createElement('a');
        link.href=`/api/download-output?url=${encodeURIComponent(work.url)}&name=${encodeURIComponent(name)}`;
        link.download=name;
        document.body.appendChild(link);
        link.click();
        link.remove();
        toast(t('desktop.download.finished'));
    }
    async function downloadAll(){
        try {
            const payload=await fetchJson('/api/works/download-all');
            const result=await window.ShiyinQuickSave.saveAll(payload.items || []);
            if(!result.cancelled) toast(`${t('desktop.download.finished')} ${result.count || 0}`);
        } catch(error){ toast(error.message || t('desktop.download.failed')); }
    }
    async function clearAllWorks(){
        if(!window.confirm(t('works.clearAllConfirm'))) return;
        try {
            const result=await fetchJson('/api/works',{method:'DELETE'});
            state.works=[]; state.total=0; state.nextCursor='';
            renderKinds(); renderVirtual(true);
            toast(`${t('works.clearAllDone')} ${result.deleted_files || 0}`);
        } catch(error){ toast(error.message || t('works.clearAllFailed')); }
    }
    async function batchAction(action){
        const ids=[...state.selectedIds];
        if(!ids.length || state.batchBusy) return;
        if(action==='delete' && !window.confirm('删除后将永久删除选中的作品文件，无法恢复；如只想隐藏请使用“移到回收站”。确定继续吗？')) return;
        state.batchBusy=true;
        state.batchBusyAction=action==='delete'?'删除':action==='trash'?'移到回收站':'收藏';
        renderSelectionActions();
        toast(`${state.batchBusyAction}处理中，请稍候…`);
        try {
            const data=await fetchJson('/api/works/batch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids,action})});
            const selectedSet=new Set(ids);
            if(action==='delete'){
                const removedCount=state.works.reduce((count,item)=>count+(selectedSet.has(item.id)?1:0),0);
                state.works=state.works.filter(item=>!selectedSet.has(item.id));
                state.total=Math.max(0,state.total-removedCount);
            } else if(action==='favorite'){
                state.works.forEach(item=>{if(selectedSet.has(item.id)) item.favorite=true;});
            } else if(action==='trash'){
                state.works.forEach(item=>{if(selectedSet.has(item.id)) item.trashed=true;});
            }
            state.selectedIds.clear();
            state.batchBusy=false;
            state.batchBusyAction='';
            renderKinds();
            renderVirtual(true);
            pageSession?.mark();pageSession?.checkpoint();
            if(action==='trash') scheduleReload();
            toast(action==='delete' ? `已永久删除 ${data.deleted_files || data.deleted_records || ids.length} 个作品` : action==='trash' ? `已移到回收站 ${data.count || ids.length} 个作品` : `已收藏 ${data.count || ids.length} 个作品`);
        } catch(error){
            state.batchBusy=false;
            state.batchBusyAction='';
            renderSelectionActions();
            toast(error.message || '批量操作失败');
        }
    }
    function handleScroll(){
        renderVirtual();
        const remaining = el.worksGrid.scrollHeight - el.worksGrid.scrollTop - el.worksGrid.clientHeight;
        if(remaining < 1200 && state.nextCursor && !state.loading && !state.loadError) loadWorks();
    }
    function bind(){
        el.worksRefresh.addEventListener('click',()=>loadWorks({reset:true}));
        el.worksTabs.addEventListener('click',event=>{const btn=event.target.closest('[data-tab]');if(!btn)return;state.tab=btn.dataset.tab;loadWorks({reset:true});});
        el.worksSearch.addEventListener('input',event=>{state.search=event.target.value;scheduleReload();});
        el.worksKind.addEventListener('change',event=>{state.kind=event.target.value;loadWorks({reset:true});});
        el.worksMediaFilter?.addEventListener('click',event=>{const button=event.target.closest('[data-media-type]');if(!button)return;state.mediaType=button.dataset.mediaType || 'all';writeViewSettings();loadWorks({reset:true});});
        el.worksSortOrder?.addEventListener('click',event=>{const button=event.target.closest('[data-sort-order]');if(!button)return;state.sortOrder=button.dataset.sortOrder === 'asc' ? 'asc' : 'desc';writeViewSettings();loadWorks({reset:true});});
        el.worksQuickCompare.addEventListener('click',()=>openCompare());
        el.closeWorksCompare.addEventListener('click',closeCompare);
        el.compareTargetSelect.addEventListener('change',syncCompareTarget);
        el.compareBaseSelect.addEventListener('change',()=>applyComparison());
        el.compareFavorite.addEventListener('click',()=>state.compareWork&&toggleFavorite(state.compareWork.id));
        el.compareBaseFileButton.addEventListener('click',()=>el.compareBaseFile.click());
        el.compareTargetFileButton.addEventListener('click',()=>el.compareTargetFile.click());
        el.compareBaseFile.addEventListener('change',event=>{const file=event.target.files?.[0];if(!file)return;state.localBaseUrl=URL.createObjectURL(file);renderBaseOptions(selectedTarget());applyComparison();});
        el.compareTargetFile.addEventListener('change',event=>{const file=event.target.files?.[0];if(!file)return;state.localTargetUrl=URL.createObjectURL(file);renderTargetOptions('local');syncCompareTarget();});
        state.previewController=window.StudioImagePreview.attach(el.worksPreviewFrame,{img:el.worksPreviewImage,maxZoom:8,middleButtonPan:true});
        window.copyTextToClipboard=copyPreviewText;
        window.lucide.createIcons({root:el.worksPreviewDialog});
        el.closeWorksPreview.addEventListener('click',closePreview);
        el.worksPreviewDialog.addEventListener('click',event=>{if(event.target===el.worksPreviewDialog)closePreview();});
        el.worksPreviewDialog.addEventListener('close',resetPreview);
        el.worksPreviewFullscreen.addEventListener('click',togglePreviewFullscreen);
        el.worksPreviewFit.addEventListener('click',()=>state.previewController.reset());
        el.worksPreviewCopy.addEventListener('click',()=>void copyPreviewImage());
        el.worksPreviewDownload.addEventListener('click',()=>downloadWork(state.preview?.work));
        el.worksPreviewPrevious.addEventListener('click',()=>void navigatePreview(-1));
        el.worksPreviewNext.addEventListener('click',()=>void navigatePreview(1));
        el.worksPreviewVideo.addEventListener('loadedmetadata',()=>{
            const {videoWidth,videoHeight}=el.worksPreviewVideo;
            if(videoWidth && videoHeight) el.outputResolution.textContent=`${videoWidth} × ${videoHeight}`;
        });
        window.addEventListener('keydown',handlePreviewNavigationKeydown,true);
        window.addEventListener('keydown',handlePreviewFullscreenKeydown,true);
        window.addEventListener('keyup',handlePreviewFullscreenKeydown,true);
        el.worksGrid.addEventListener('scroll',handleScroll,{passive:true});
        window.addEventListener('resize',()=>renderVirtual(true));
        el.worksDownloadAll.addEventListener('click',downloadAll);
        el.worksClearAll.addEventListener('click',clearAllWorks);
        el.worksBatchFavorite?.addEventListener('click',()=>batchAction('favorite'));
        el.worksBatchDelete?.addEventListener('click',()=>batchAction('delete'));
        el.worksBatchTrash?.addEventListener('click',()=>batchAction('trash'));
        el.worksClearSelection?.addEventListener('click',clearSelection);
        el.worksSelectionModeToggle?.addEventListener('click',toggleSelectionMode);
        el.worksGrid.addEventListener('mousedown',beginSelectionDrag);
        el.worksGrid.addEventListener('click',handleGridClick);
        el.worksGrid.addEventListener('change',handleGridChange);
        document.addEventListener('keydown',event=>{if(event.key==='Shift')state.shiftPressed=true;});
        document.addEventListener('keyup',event=>{if(event.key==='Shift')state.shiftPressed=false;});
        window.addEventListener('blur',()=>{state.shiftPressed=false;});
        window.addEventListener('focus',refreshOnForeground);
        document.addEventListener('visibilitychange',refreshOnForeground);
        window.addEventListener('message',event=>{
            if(event.origin && event.origin !== location.origin) return;
            if(event.data?.type === 'studio-route-active' && event.data.active) refreshOnForeground(true);
        });
        window.StudioRouteActivity.poll(()=>refreshOnForeground(),60000,{immediate:false});
    }
    document.addEventListener('DOMContentLoaded',async ()=>{
        cache();bind();
        el.worksGrid.addEventListener('error', event => {
            if (!event.target.matches?.('[data-work-thumbnail]')) return;
            const card = event.target.closest('[data-work-id]');
            if (card) card.dataset.thumbnailFailed = '1';
            const message = document.createElement('span');
            message.className = 'works-media-unavailable';
            message.textContent = '预览不可用，请刷新重试';
            event.target.replaceWith(message);
        }, true);
        // 只保存恢复所需的筛选、条数、滚动和选中项；作品数组可达数千条，每次交互克隆写 IndexedDB 代价很高。
        let restorePending = true;
        const initialViewUnchanged = pageSession?.guard();
        pageSession?.watch(()=>restorePending && initialViewUnchanged?.() ? undefined : ({
            tab:state.tab,search:state.search,kind:state.kind,sortOrder:state.sortOrder,mediaType:state.mediaType,
            selectedIds:[...state.selectedIds],selectionMode:state.selectionMode,
            loadedCount:state.works.length,total:state.total,scroll:el.worksGrid.scrollTop
        }));
        let defaultLoadId = 0;
        const startDefault = ()=>{
            initialViewReady=true;
            if(!worksLoadId){
                void loadWorks({reset:true});
                defaultLoadId=worksLoadId;
            }
        };
        const restoreTimer=setTimeout(startDefault,350);
        let applied=false;
        try {
            await pageSession?.restore(saved=>{
                if(worksLoadId && worksLoadId!==defaultLoadId) return;
                const previousQuery=queryParams().toString();
                const text=value=>typeof value==='string' ? value : '';
                Object.assign(state,{
                    tab:['all','favorite','trash'].includes(saved.tab) ? saved.tab : state.tab,
                    search:text(saved.search),kind:text(saved.kind),
                    sortOrder:saved.sortOrder==='asc' ? 'asc' : saved.sortOrder==='desc' ? 'desc' : state.sortOrder,
                    mediaType:['all','image','video'].includes(saved.mediaType) ? saved.mediaType : state.mediaType,
                    selectedIds:new Set(saved.selectedIds || []),selectionMode:Boolean(saved.selectionMode),loading:false,
                });
                if(previousQuery!==queryParams().toString()){
                    state.works=[];
                    state.total=0;
                    state.nextCursor='';
                }
                // 兼容旧快照，已有卡片可先显示。
                const legacyWorks=Array.isArray(saved.works) ? saved.works : null;
                if(legacyWorks){
                    state.works=legacyWorks;
                    state.total=Number(saved.total || legacyWorks.length);
                    state.nextCursor=text(saved.nextCursor);
                }
                state.restoreCount=Math.max(legacyWorks?.length || 0, Number(saved.loadedCount) || 0);
                state.restoreScroll=Number(saved.scroll) || 0;
                el.worksSearch.value=state.search;renderKinds(true);el.worksKind.value=state.kind;
                renderVirtual(true);el.worksGrid.scrollTop=state.restoreScroll;renderVirtual(true);
                applied=true;
            });
        } catch(error){
            console.warn('作品视图状态恢复失败',error);
        } finally {
            clearTimeout(restoreTimer);
            restorePending=false;
            initialViewReady=true;
        }
        if(applied) void loadWorks({reset:true,preserve:true});
        else startDefault();
        lastForegroundRefresh=Date.now();
    });
})();
