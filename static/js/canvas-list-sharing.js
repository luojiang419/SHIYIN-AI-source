/* 项目工作台：共享项目、共享作品、工程搜索。
 * 由 canvas-list.js 在启动时调用 CanvasListSharing.init(api) 注入依赖，本文件不直接读取其内部变量。 */
(function(root){
    'use strict';
    let ctx = null;
    const VIEW_KEY = 'canvasListSharedView';
    const state = {
        view: 'project',
        mine: {shares:{}, forks:{}, counts:{projects:0, works:0}, workKeys:{}},
        projects: {items:[], cursor:'', loading:false, done:false, filter:'all', sort:'updated', owner:null, token:0, loaded:false},
        works: {items:[], cursor:'', loading:false, done:false, kind:'image', filter:'all', query:'', token:0, loaded:false},
        browse: {id:'', detail:null, filter:'all', limit:0, stale:false},
        deferred: false,
        search: {query:'', data:null, prev:'project'},
    };
    const timers = {};
    let panel = null, sidebar = null, searchController = null, observer = null, account = '';

    const L = (zh, en) => ctx ? ctx.L(zh, en) : zh;
    const esc = value => ctx ? ctx.escapeHtml(value) : String(value == null ? '' : value);
    const enc = encodeURIComponent;
    const icons = () => { try { ctx?.refreshIcons(); } catch(e){} };
    const status = message => ctx?.setStatus(message);
    const debounce = (key, fn, delay) => { clearTimeout(timers[key]); timers[key] = setTimeout(fn, delay); };

    async function api(path, options = {}){
        const response = await fetch(path, {cache:'no-store', ...options,
            headers:{...(options.body ? {'Content-Type':'application/json'} : {}), ...(options.headers || {})}});
        let data = null;
        try { data = await response.json(); } catch(e) {}
        if(!response.ok){
            const error = new Error(typeof data?.detail === 'string' ? data.detail : `HTTP ${response.status}`);
            error.status = response.status;
            throw error;
        }
        return data || {};
    }
    function timeText(value){
        const raw = Number(value || 0);
        return raw ? ctx.formatTime(raw) : '--';
    }
    function isVideo(url){ return /\.(mp4|webm|mov|m4v|avi|mkv)(?:$|\?)/i.test(String(url || '')); }
    function extOf(url){ return (String(url || '').split(/[?#]/)[0].match(/\.([0-9a-z]{1,8})$/i) || [,''])[1].toLowerCase(); }
    function avatar(name){
        const text = String(name || '?').trim();
        const hue = [...text].reduce((sum, ch) => (sum * 31 + ch.codePointAt(0)) % 360, 17);
        return `<span class="wsh-avatar" style="--hue:${hue}">${esc(Array.from(text)[0] || '?')}</span>`;
    }
    function mediaThumb(url, width = 480, alt = ''){
        if(!url) return `<span class="wsh-cover-empty"><i data-lucide="image-off"></i></span>`;
        // 列表和只读浏览只请求图片封面；视频原文件留给用户点击预览或下载。
        return `<img loading="lazy" decoding="async" alt="${esc(alt)}" src="/api/media-preview?url=${enc(url)}&w=${width}">${isVideo(url) ? '<span class="wsh-play"><i data-lucide="play"></i></span>' : ''}`;
    }
    function downloadName(title, url, index = 1, total = 1, date){
        const naming = root.ShiyinResourceNaming;
        return naming.build({title, ext: extOf(url), date: date || new Date(), index, total});
    }
    async function download(items){
        if(!items.length) return;
        try {
            if(root.ShiyinQuickSave?.saveAll) await root.ShiyinQuickSave.saveAll(items);
            else items.forEach((item, i) => setTimeout(() => {
                const a = document.createElement('a');
                a.href = `/api/download-output?url=${enc(item.url)}&name=${enc(item.name)}`;
                a.download = item.name; a.dataset.quickSaveBypass = '1';
                document.body.appendChild(a); a.click(); a.remove();
            }, i * 150));
        } catch(error) {
            status(L('下载失败：', 'Download failed: ') + (error.message || error));
        }
    }
    function confirmDialog({title, body, ok, danger = false}){
        return new Promise(resolve => {
            const el = document.createElement('div');
            el.className = 'ws-create-modal-backdrop';
            el.innerHTML = `<div class="ws-create-card" role="dialog" aria-modal="true">
                <div class="ws-create-title">${esc(title)}</div>
                <div class="ws-create-subtitle" style="white-space:pre-line;margin-top:0">${esc(body)}</div>
                <div class="ws-create-actions"><button class="ws-create-confirm${danger ? ' wsh-danger' : ''}" type="button">${esc(ok)}</button>
                <button class="ws-create-cancel" type="button">${esc(L('取消', 'Cancel'))}</button></div></div>`;
            const done = value => { el.remove(); document.removeEventListener('keydown', onKey, true); resolve(value); };
            const onKey = event => { if(event.key === 'Escape'){ event.stopPropagation(); done(false); } };
            el.addEventListener('mousedown', event => { event.stopPropagation(); if(event.target === el) done(false); });
            el.querySelector('.ws-create-confirm').onclick = () => done(true);
            el.querySelector('.ws-create-cancel').onclick = () => done(false);
            document.addEventListener('keydown', onKey, true);
            document.body.appendChild(el);
            el.querySelector('.ws-create-confirm').focus();
        });
    }

    /* ===== 视图切换 ===== */
    function active(){ return state.view !== 'project'; }
    function viewKey(){ return account ? `${VIEW_KEY}:${account}` : ''; }
    function setView(view, {silent = false} = {}){
        if(view === state.view && !silent) return;
        state.view = view;
        const shared = view !== 'project';
        document.body.classList.toggle('view-shared', shared);
        panel.hidden = !shared;
        panel.dataset.view = view;
        try { if(viewKey() && view !== 'search') localStorage.setItem(viewKey(), view); } catch(e) {}
        ctx.onViewChanged?.(shared);
        renderSidebar();
        if(view === 'shared-projects'){ renderProjectsView(); if(!state.projects.loaded) loadProjects(true); else debounce('proj-refresh', () => loadProjects(true, true), 0); }
        if(view === 'shared-works'){ renderWorksView(); if(!state.works.loaded) loadWorks(true); else debounce('work-refresh', () => loadWorks(true, true), 0); }
        if(view === 'search') renderSearchResults();
        updateHeader();
        ctx.afterViewChanged?.();
    }
    function leave(){
        if(state.view === 'project') return false;
        if(state.view === 'search'){ clearSearch(); if(state.view === 'project') return true; }
        closeBrowse();
        closePreview();
        setView('project');
        return true;
    }
    function updateHeader(){
        if(!active()) return;
        const name = document.getElementById('boardProjectName');
        const count = document.getElementById('boardCanvasCount');
        if(state.view === 'search'){
            name.textContent = L('搜索结果', 'Search results');
            const data = state.search.data;
            count.textContent = String(data ? (data.personal || []).length + (data.shared || []).length : 0);
        } else if(state.view === 'shared-projects'){
            name.textContent = state.projects.owner ? L(`${state.projects.owner.name} 的共享项目`, `${state.projects.owner.name}'s shared projects`) : L('共享项目', 'Shared projects');
            count.textContent = String(state.mine.counts.projects || 0);
        } else {
            name.textContent = L('共享作品', 'Shared works');
            count.textContent = String(state.mine.counts.works || 0);
        }
    }
    function renderSidebar(){
        sidebar.innerHTML = `<div class="wsh-side-title">${esc(L('共享', 'Shared'))}</div>
            <div class="ws-project-row wsh-row${state.view === 'shared-projects' ? ' active' : ''}" data-view="shared-projects" role="button" tabindex="0">
                <span class="ws-project-icon"><i data-lucide="users" class="w-4 h-4"></i></span>
                <span class="ws-project-name">${esc(L('共享项目', 'Shared projects'))}</span>
                <span class="ws-project-count">${state.mine.counts.projects || 0}</span></div>
            <div class="ws-project-row wsh-row${state.view === 'shared-works' ? ' active' : ''}" data-view="shared-works" role="button" tabindex="0">
                <span class="ws-project-icon"><i data-lucide="images" class="w-4 h-4"></i></span>
                <span class="ws-project-name">${esc(L('共享作品', 'Shared works'))}</span>
                <span class="ws-project-count">${state.mine.counts.works || 0}</span></div>`;
        sidebar.querySelectorAll('.wsh-row').forEach(row => {
            const go = () => { closeBrowse(); if(state.view === row.dataset.view && !state.browse.id) return; setView(row.dataset.view); };
            row.onclick = go;
            row.onkeydown = event => { if(event.key === 'Enter' || event.key === ' '){ event.preventDefault(); go(); } };
        });
        icons();
    }

    /* ===== 与我有关的共享状态（卡片标记、侧栏数量） ===== */
    async function refreshMine(){
        try {
            const data = await api('/api/shared/projects/mine-index');
            const before = JSON.stringify(state.mine);
            state.mine = {shares:data.shares || {}, forks:data.forks || {}, counts:data.counts || {projects:0, works:0}, workKeys:data.work_keys || {}};
            if(before !== JSON.stringify(state.mine)){
                renderSidebar();
                updateHeader();
                ctx.getCards().forEach((card, id) => decorateCard(card, ctx.getCanvas(id)));
            }
            // 有共享正在发布（首次入库较大工程需要几秒）：短间隔轮询进度，完成后自动停止。
            const busy = Object.values(state.mine.shares).some(share => share.status === 'publishing' || share.progress);
            clearTimeout(timers.minePoll);
            if(busy) timers.minePoll = setTimeout(refreshMine, 1000);
        } catch(error) { /* 共享服务不可用时保持静默，不影响画布列表 */ }
    }
    const STATUS_TEXT = () => ({
        active: L('已同步', 'Synced'), publishing: L('发布中…', 'Publishing…'),
        publishing_failed: L('发布失败', 'Publish failed'), paused: L('已暂停（画布在回收站）', 'Paused (canvas in trash)'),
    });
    function decorateCard(card, canvas){
        if(!card || !canvas) return;
        const share = state.mine.shares[canvas.id];
        const fork = state.mine.forks[canvas.id];
        const button = card.querySelector('.ws-card-share');
        if(button){
            button.classList.toggle('shared', !!share);
            button.dataset.status = share?.status || '';
            const label = share ? L('已共享，点击管理', 'Shared. Click to manage') : L('共享到“共享项目”', 'Share to Shared projects');
            button.title = label; button.setAttribute('aria-label', label);
        }
        const line = card.querySelector('.ws-card-sharing');
        if(!line) return;
        let text = '';
        if(share){
            const progress = share.progress && share.progress.total ? ` ${share.progress.done}/${share.progress.total}` : '';
            text = L('由 我 共享', 'Shared by me') + ' · ' + (share.progress ? L('正在发布', 'Publishing') + progress : (STATUS_TEXT()[share.status] || share.status));
        } else if(fork){
            text = L(`来自 ${fork.owner_name || ''}`, `From ${fork.owner_name || ''}`);
            if(fork.latest === null) text += L('（已取消共享）', ' (no longer shared)');
            else if(fork.latest > fork.revision) text += ' · ' + L('源项目有更新', 'Source updated');
        }
        line.textContent = text;
        line.hidden = !text;
        line.classList.toggle('update', !!fork && !share && fork.latest !== null && fork.latest > fork.revision);
        line.classList.toggle('failed', share?.status === 'publishing_failed');
    }
    function onShareClick(canvasId, anchor){
        const share = state.mine.shares[canvasId];
        if(!share) return shareCanvas(canvasId);
        openShareMenu(canvasId, share, anchor);
    }
    async function shareCanvas(canvasId){
        const canvas = ctx.getCanvas(canvasId);
        const ok = await confirmDialog({
            title: L('共享这个工程？', 'Share this project?'),
            body: L(`「${canvas?.title || ''}」共享后，其他账号可以查看并拉取工程中的全部节点、提示词和资源。\n资源不会复制，其他账号直接使用你账号里的原文件（不额外占用磁盘），你随后的修改对方随时能拉取到最新；删除或移走原文件后对方将看不到。随时可以取消共享。`,
                `Once shared, other accounts can view and pull every node, prompt and asset in "${canvas?.title || ''}".\nAssets are not copied: others use your original files directly (no extra disk space), and can always pull your latest edits. If you delete or move a file, they will no longer see it. You can stop sharing at any time.`),
            ok: L('共享', 'Share'),
        });
        if(!ok) return;
        try {
            await api('/api/shared/projects', {method:'POST', body:JSON.stringify({canvas_id:canvasId})});
            status(L('已共享，正在发布，进度见卡片', 'Shared. Publishing — see the card for progress'));
            await refreshMine();
        } catch(error) { status(L('共享失败：', 'Share failed: ') + error.message); }
    }
    async function unshareProject(shareId){
        try {
            await api(`/api/shared/projects/${enc(shareId)}`, {method:'DELETE'});
            status(L('已取消共享', 'Sharing stopped'));
            await refreshMine();
            if(state.view === 'shared-projects') loadProjects(true, true);
        } catch(error) { status(L('取消共享失败：', 'Failed: ') + error.message); }
    }
    function closeShareMenu(){ document.querySelector('.ws-card-pop.wsh-menu')?.remove(); }
    function openShareMenu(canvasId, share, anchor){
        closeShareMenu();
        const pop = document.createElement('div');
        pop.className = 'ws-card-pop wsh-menu';
        const text = STATUS_TEXT()[share.status] || share.status;
        pop.innerHTML = `<div class="ws-pop-sub-title">${esc(L('共享状态', 'Sharing status'))}：${esc(text)}${share.last_error ? ' · ' + esc(share.last_error) : ''}</div>
            <button class="ws-pop-item" data-act="view"><i data-lucide="external-link" class="w-4 h-4"></i><span>${esc(L('查看共享页', 'Open shared page'))}</span></button>
            <button class="ws-pop-item" data-act="copy"><i data-lucide="copy" class="w-4 h-4"></i><span>${esc(L('复制共享名称', 'Copy shared name'))}</span></button>
            <div class="ws-pop-sep"></div>
            <button class="ws-pop-item danger" data-act="stop"><i data-lucide="share-2" class="w-4 h-4"></i><span>${esc(L('取消共享', 'Stop sharing'))}</span></button>`;
        document.body.appendChild(pop);
        const r = anchor.getBoundingClientRect();
        pop.style.left = Math.round(Math.max(12, Math.min(r.left, innerWidth - pop.offsetWidth - 12))) + 'px';
        let top = r.bottom + 6; if(top + pop.offsetHeight > innerHeight - 12) top = r.top - pop.offsetHeight - 6;
        pop.style.top = Math.round(Math.max(12, top)) + 'px';
        const close = () => { pop.remove(); document.removeEventListener('mousedown', outside, true); };
        const outside = event => { if(!pop.contains(event.target) && !event.target.closest('.ws-card-share')) close(); };
        document.addEventListener('mousedown', outside, true);
        pop.querySelector('[data-act="view"]').onclick = () => { close(); setView('shared-projects'); openBrowse(share.share_id); };
        pop.querySelector('[data-act="copy"]').onclick = async () => {
            close();
            const canvas = ctx.getCanvas(canvasId);
            try { await navigator.clipboard.writeText(`${canvas?.title || ''}`); status(L('已复制共享名称', 'Name copied')); }
            catch(e) { status(L('复制失败', 'Copy failed')); }
        };
        pop.querySelector('[data-act="stop"]').onclick = async () => {
            close();
            const canvas = ctx.getCanvas(canvasId);
            if(await confirmDialog({title:L('取消共享？', 'Stop sharing?'),
                body:L(`其他账号将无法再查看「${canvas?.title || ''}」。已拉取的副本不受影响。`, `Other accounts will no longer see "${canvas?.title || ''}". Copies they already pulled are not affected.`),
                ok:L('取消共享', 'Stop sharing'), danger:true})) unshareProject(share.share_id);
        };
        icons();
    }

    /* ===== 共享项目视图 ===== */
    function renderShell(){
        panel.innerHTML = `<div class="wsh-view" data-role="projects" hidden></div><div class="wsh-view" data-role="works" hidden></div><div class="wsh-view" data-role="search" hidden></div><div class="wsh-browse" hidden></div>`;
    }
    const pane = role => panel.querySelector(`.wsh-view[data-role="${role}"]`);
    function showPane(role){
        panel.querySelectorAll('.wsh-view').forEach(item => { item.hidden = item.dataset.role !== role; });
        return pane(role);
    }
    function renderProjectsView(){
        const view = showPane('projects');
        const s = state.projects;
        view.innerHTML = `<div class="wsh-toolbar">
            <div class="wsh-seg" role="tablist">
                <button type="button" data-filter="all" class="${s.filter === 'all' ? 'on' : ''}">${esc(L('全部', 'All'))}</button>
                <button type="button" data-filter="mine" class="${s.filter === 'mine' ? 'on' : ''}">${esc(L('我共享的', 'Mine'))}</button></div>
            <label class="wsh-select"><span>${esc(L('排序', 'Sort'))}</span><select data-role="sort">
                <option value="updated"${s.sort === 'updated' ? ' selected' : ''}>${esc(L('最近更新', 'Recently updated'))}</option>
                <option value="forks"${s.sort === 'forks' ? ' selected' : ''}>${esc(L('最多拉取', 'Most pulled'))}</option></select></label>
            ${s.owner ? `<button type="button" class="wsh-chip" data-role="clear-owner">${esc(s.owner.name)} <i data-lucide="x"></i></button>` : ''}
        </div><div class="wsh-scroll" data-role="scroll"><div class="wsh-grid" data-role="grid"></div><div class="wsh-empty" data-role="empty" hidden></div><div class="wsh-sentinel" data-role="sentinel"></div></div>`;
        view.querySelectorAll('[data-filter]').forEach(button => button.onclick = () => { s.filter = button.dataset.filter; renderProjectsView(); loadProjects(true); });
        view.querySelector('[data-role="sort"]').onchange = event => { s.sort = event.target.value; loadProjects(true); };
        const clear = view.querySelector('[data-role="clear-owner"]');
        if(clear) clear.onclick = () => { s.owner = null; renderProjectsView(); loadProjects(true); updateHeader(); };
        observe(view.querySelector('[data-role="sentinel"]'), view.querySelector('[data-role="scroll"]'), () => loadProjects(false));
        paintProjects();
        icons();
    }
    function observe(sentinel, scroller, callback){
        observer?.disconnect();
        if(!('IntersectionObserver' in root)) return;
        observer = new IntersectionObserver(entries => { if(entries.some(entry => entry.isIntersecting)) callback(); }, {root:scroller, rootMargin:'400px'});
        observer.observe(sentinel);
    }
    async function loadProjects(reset, keepLoaded = false){
        const s = state.projects;
        if(reset){
            s.token += 1;
            s.loading = false;
            if(!keepLoaded){ s.items = []; s.cursor = ''; s.done = false; }
        }
        if(s.loading || (s.done && !reset)) return;
        s.loading = true;
        const token = s.token;
        const keep = keepLoaded && reset ? Math.min(200, Math.max(60, s.items.length)) : 60;
        try {
            const params = new URLSearchParams({limit:String(keep), sort:s.sort});
            if(s.filter === 'mine') params.set('mine', '1');
            if(s.owner) params.set('owner', s.owner.id);
            if(!reset && s.cursor) params.set('cursor', s.cursor);
            const data = await api('/api/shared/projects?' + params);
            if(token !== s.token) return;
            s.items = reset ? data.items : s.items.concat(data.items);
            s.cursor = data.next_cursor || '';
            s.done = !s.cursor;
            s.loaded = true;
            paintProjects();
        } catch(error) {
            if(token === s.token) status(L('共享项目加载失败：', 'Failed to load shared projects: ') + error.message);
        } finally {
            if(token === s.token) s.loading = false;
        }
    }
    function projectCard(item){
        const mine = item.is_mine;
        const stateText = mine && item.status !== 'active' ? (STATUS_TEXT()[item.status] || item.status) : '';
        return `<article class="wsh-card" data-id="${esc(item.id)}" tabindex="0" title="${esc(mine ? L('点击打开原画布', 'Click to open the original canvas') : L('点击拉取到我的画布', 'Click to pull to my canvas'))}">
            <div class="wsh-cover">${mediaThumb(item.cover_url, 480, item.title)}
                ${mine ? `<span class="wsh-tag">${esc(L('我共享的', 'Mine'))}${stateText ? ' · ' + esc(stateText) : ''}</span>` : ''}
            </div>
            <div class="wsh-card-body">
                <div class="wsh-card-title" title="${esc(item.title)}">${esc(item.title)}</div>
                <div class="wsh-card-owner">${avatar(item.owner_name)}<span class="wsh-owner-name">${esc(item.owner_name)}</span>
                    ${item.forked_from?.owner_name ? `<span class="wsh-from">${esc(L('来自 ', 'from '))}${esc(item.forked_from.owner_name)}</span>` : ''}</div>
                <div class="wsh-card-meta"><span>${esc(L(`图片 ${item.image_count}`, `${item.image_count} images`))} · ${esc(L(`视频 ${item.video_count}`, `${item.video_count} videos`))}</span>
                    <span>${item.node_count} ${esc(L('节点', 'nodes'))}</span><span>${esc(timeText(item.updated_at))}</span></div>
            </div>
            <div class="wsh-card-actions">
                <button type="button" data-act="browse"><i data-lucide="eye"></i><span>${esc(L('浏览', 'Browse'))}</span></button>
                ${item.status === 'active' || mine ? `<button type="button" data-act="fork" class="primary" title="${esc(L('拉取到我的画布', 'Pull to my canvas'))}"><i data-lucide="copy-plus"></i><span>${esc(mine ? L('拉取', 'Pull') : L('拉取到我的画布', 'Pull to my canvas'))}</span></button>` : ''}
                ${mine ? `<button type="button" data-act="stop" class="danger" title="${esc(L('取消共享', 'Stop sharing'))}"><i data-lucide="share-2"></i><span>${esc(L('取消共享', 'Stop sharing'))}</span></button>` : ''}
            </div></article>`;
    }
    function paintProjects(){
        const view = pane('projects');
        if(!view || view.hidden) return;
        const s = state.projects;
        const grid = view.querySelector('[data-role="grid"]');
        const empty = view.querySelector('[data-role="empty"]');
        grid.innerHTML = s.items.map(projectCard).join('');
        empty.hidden = !(s.loaded && !s.items.length);
        empty.textContent = s.filter === 'mine' ? L('你还没有共享任何工程。点击画布卡片上的共享按钮即可共享。', 'You have not shared any project yet. Use the share button on a canvas card.')
            : L('还没有共享项目', 'No shared projects yet');
        grid.querySelectorAll('.wsh-card').forEach(card => {
            const id = card.dataset.id;
            const item = s.items.find(entry => entry.id === id);
            card.onclick = event => {
                const act = event.target.closest('[data-act]')?.dataset.act;
                if(act === 'fork') return forkProject(item);
                if(act === 'stop') return confirmStop(item);
                if(act === 'browse') return openBrowse(id);
                pullOrOpen(item);
            };
            card.onkeydown = event => { if(event.key === 'Enter' && event.target === card) pullOrOpen(item); };
        });
        updateHeader();
        icons();
    }
    /* 点击共享卡片：直接拉取为本地副本（不进入浏览页；要看资源点“浏览”）。
       已经拉取过且源项目没有更新时，直接打开此前的副本，避免重复生成；自己共享的项目打开原画布。 */
    function pullOrOpen(item){
        if(item.is_mine){
            const own = ctx.getCanvas(item.canvas_id);
            if(own){ leave(); ctx.openCanvas(own); return; }
            return openBrowse(item.id);
        }
        const existing = Object.entries(state.mine.forks || {}).find(([canvasId, fork]) =>
            fork.share_id === item.id && Number(fork.revision) >= Number(item.revision) && ctx.getCanvas(canvasId));
        if(existing){
            status(L('已拉取过此项目，正在打开你的副本', 'Already pulled. Opening your copy'));
            leave();
            ctx.openCanvas(ctx.getCanvas(existing[0]));
            return;
        }
        return forkProject(item);
    }
    async function confirmStop(item){
        if(await confirmDialog({title:L('取消共享？', 'Stop sharing?'), body:L(`其他账号将无法再查看「${item.title}」。`, `Others will no longer see "${item.title}".`),
            ok:L('取消共享', 'Stop sharing'), danger:true})) unshareProject(item.id);
    }

    /* ===== 只读浏览页 ===== */
    const BROWSE_PAGE = 120;
    async function openBrowse(shareId){
        const view = panel.querySelector('.wsh-browse');
        state.browse = {id:shareId, detail:null, filter:'all', limit:BROWSE_PAGE, stale:false};
        view.hidden = false;
        view.innerHTML = `<div class="wsh-browse-loading">${esc(L('正在加载…', 'Loading…'))}</div>`;
        pane('projects').dataset.scroll = pane('projects').querySelector('[data-role="scroll"]')?.scrollTop || 0;
        try {
            if(state.view === 'project') setView('shared-projects');
            state.browse.detail = await api(`/api/shared/projects/${enc(shareId)}`);
            renderBrowse();
        } catch(error) {
            view.innerHTML = `<div class="wsh-browse-loading">${esc(error.message)}</div>`;
            setTimeout(() => { if(state.browse.id === shareId) closeBrowse(); }, 1600);
        }
    }
    function closeBrowse(){
        const view = panel?.querySelector('.wsh-browse');
        if(!view || view.hidden) return false;
        view.hidden = true; view.innerHTML = '';
        state.browse = {id:'', detail:null, filter:'all', limit:0, stale:false};
        closePreview();
        const scroller = pane('projects')?.querySelector('[data-role="scroll"]');
        if(scroller) scroller.scrollTop = Number(pane('projects').dataset.scroll || 0);
        return true;
    }
    function browseResources(){
        const detail = state.browse.detail;
        if(!detail) return [];
        return detail.resources.filter(item => state.browse.filter === 'all' || item.kind === state.browse.filter);
    }
    function renderBrowse(){
        const view = panel.querySelector('.wsh-browse');
        const detail = state.browse.detail;
        if(!detail || view.hidden) return;
        const share = detail.share;
        const list = browseResources();
        const shown = list.slice(0, state.browse.limit);
        const images = detail.resources.filter(item => item.kind === 'image').length;
        const videos = detail.resources.filter(item => item.kind === 'video').length;
        view.innerHTML = `<header class="wsh-browse-head">
            <button type="button" class="ws-icon-btn" data-act="back" title="${esc(L('返回', 'Back'))}"><i data-lucide="arrow-left" class="w-4 h-4"></i></button>
            <div class="wsh-browse-title"><div class="wsh-browse-name" title="${esc(share.title)}">${esc(share.title)}</div>
                <div class="wsh-browse-sub">${avatar(share.owner_name)}<span>${esc(share.owner_name)}</span><span>·</span><span>${esc(timeText(share.updated_at))}</span><span>·</span><span>v${detail.revision}</span>
                ${share.skipped_count ? `<span class="wsh-warn">${esc(L(`${share.skipped_count} 个资源过大未共享`, `${share.skipped_count} large assets not shared`))}</span>` : ''}</div></div>
            <div class="wsh-browse-actions">
                <button type="button" class="ws-secondary-btn" data-act="download-all"><i data-lucide="download"></i><span>${esc(L('下载全部', 'Download all'))}</span></button>
                <button type="button" class="ws-primary-btn" data-act="fork"><i data-lucide="copy-plus"></i><span>${esc(L('拉取到我的画布', 'Pull to my canvas'))}</span></button></div></header>
            ${state.browse.stale ? `<div class="wsh-banner"><span>${esc(L('作者更新了这个项目', 'The author updated this project'))}</span><button type="button" data-act="reload">${esc(L('刷新', 'Refresh'))}</button></div>` : ''}
            <div class="wsh-toolbar"><div class="wsh-seg">
                ${[['all', L('全部', 'All'), detail.resources.length], ['image', L('图片', 'Images'), images], ['video', L('视频', 'Videos'), videos]]
                    .map(([key, label, count]) => `<button type="button" data-filter="${key}" class="${state.browse.filter === key ? 'on' : ''}">${esc(label)} ${count}</button>`).join('')}</div>
                <span class="wsh-readonly"><i data-lucide="lock"></i>${esc(L('只读浏览：可预览、下载，或拉取为自己的副本', 'Read-only: preview, download, or pull your own copy'))}</span></div>
            <div class="wsh-scroll" data-role="browse-scroll"><div class="wsh-res-grid">
                ${shown.map((item, index) => `<figure class="wsh-res" data-index="${index}" tabindex="0">
                    <div class="wsh-res-media">${mediaThumb(item.url, 360, item.name)}</div>
                    <figcaption>${esc(item.name || '')}</figcaption>
                    <button type="button" class="wsh-res-dl" data-act="dl" title="${esc(L('下载', 'Download'))}"><i data-lucide="download"></i></button></figure>`).join('')}
            </div>${list.length === 0 ? `<div class="wsh-empty">${esc(L('这个项目没有可浏览的图片或视频', 'Nothing to browse in this project'))}</div>` : ''}
            <div class="wsh-sentinel" data-role="browse-sentinel"></div></div>`;
        view.querySelector('[data-act="back"]').onclick = closeBrowse;
        view.querySelector('[data-act="fork"]').onclick = () => forkProject(share);
        view.querySelector('[data-act="download-all"]').onclick = () => downloadAll();
        view.querySelector('[data-act="reload"]')?.addEventListener('click', () => reloadBrowse());
        view.querySelectorAll('[data-filter]').forEach(button => button.onclick = () => { state.browse.filter = button.dataset.filter; state.browse.limit = BROWSE_PAGE; renderBrowse(); });
        view.querySelectorAll('.wsh-res').forEach(figure => {
            const index = Number(figure.dataset.index);
            figure.onclick = event => {
                if(event.target.closest('[data-act="dl"]')){
                    const item = list[index];
                    return download([{url:item.url, name:downloadName(share.title, item.url)}]);
                }
                openPreview(list.map(item => ({url:item.url, kind:item.kind, name:item.name})), index, share.title);
            };
            figure.onkeydown = event => { if(event.key === 'Enter') figure.click(); };
        });
        if(list.length > shown.length){
            observe(view.querySelector('[data-role="browse-sentinel"]'), view.querySelector('[data-role="browse-scroll"]'), () => {
                if(state.browse.limit >= list.length) return;
                state.browse.limit += BROWSE_PAGE;
                const scroller = view.querySelector('[data-role="browse-scroll"]');
                const top = scroller.scrollTop;
                renderBrowse();
                view.querySelector('[data-role="browse-scroll"]').scrollTop = top;
            });
        }
        icons();
    }
    async function reloadBrowse(){
        const id = state.browse.id;
        if(!id) return;
        try {
            const detail = await api(`/api/shared/projects/${enc(id)}`);
            if(state.browse.id !== id) return;
            state.browse.detail = detail; state.browse.stale = false;
            renderBrowse();
        } catch(error) {
            if(error.status === 404){ status(L('这个共享项目已被取消共享', 'This project is no longer shared')); closeBrowse(); loadProjects(true, true); }
        }
    }
    async function downloadAll(){
        const detail = state.browse.detail;
        if(!detail) return;
        const list = browseResources();
        const date = new Date();
        await download(list.map((item, i) => ({url:item.url, name:downloadName(detail.share.title, item.url, i + 1, list.length, date)})));
    }

    /* ===== 拉取到我的画布 ===== */
    let forking = false;
    function progressDialog(title){
        const el = document.createElement('div');
        el.className = 'ws-package-progress-backdrop';
        el.innerHTML = `<div class="ws-package-progress" role="dialog" aria-modal="true"><div class="ws-package-progress-head">
            <div class="ws-package-progress-icon"><i data-lucide="copy-plus" class="w-5 h-5"></i></div>
            <div><div class="ws-package-progress-title">${esc(title)}</div></div></div>
            <div class="ws-package-progress-value">0%</div><div class="ws-package-progress-track"><span class="ws-package-progress-bar"></span></div>
            <div class="ws-package-progress-message"></div></div>`;
        document.body.appendChild(el);
        icons();
        return {
            update(value, message){ el.querySelector('.ws-package-progress-bar').style.width = `${Math.round(value * 100)}%`; el.querySelector('.ws-package-progress-value').textContent = `${Math.round(value * 100)}%`; el.querySelector('.ws-package-progress-message').textContent = message || ''; },
            close(){ el.remove(); },
        };
    }
    async function forkProject(item){
        if(forking) return;
        forking = true;
        const dialog = progressDialog(L('正在拉取到我的画布', 'Pulling to my canvas'));
        dialog.update(0.05, L('正在准备…', 'Preparing…'));
        try {
            let result = await api(`/api/shared/projects/${enc(item.id)}/fork`, {method:'POST', body:JSON.stringify({project: ctx.getCurrentProjectId()})});
            while(result.task_id){
                await new Promise(resolve => setTimeout(resolve, 800));
                const job = await api(`/api/shared/forks/${enc(result.task_id)}`);
                dialog.update(job.progress || 0, job.message);
                if(job.status === 'error') throw new Error(job.message || L('拉取失败', 'Pull failed'));
                if(job.status === 'done'){ result = {canvas:job.canvas}; break; }
            }
            dialog.update(1, L('完成', 'Done'));
            dialog.close();
            await ctx.loadAll({preserveViewport:true});
            await refreshMine();
            // 副本是当前项目里的独立画布，拉取完成后直接进入。
            status(L(`已拉取「${result.canvas.title}」到当前项目，正在打开`, `Pulled "${result.canvas.title}" to the current project. Opening…`));
            const copy = ctx.getCanvas(result.canvas.id) || {id:result.canvas.id, project:result.canvas.project || ctx.getCurrentProjectId()};
            leave();
            ctx.openCanvas(copy);
        } catch(error) {
            dialog.close();
            status(L('拉取失败：', 'Pull failed: ') + (error.message || error));
        } finally { forking = false; }
    }

    /* ===== 预览灯箱 ===== */
    let preview = null;
    function openPreview(items, index, title){
        closePreview();
        const el = document.createElement('div');
        el.className = 'wsh-lightbox';
        el.innerHTML = `<button type="button" class="wsh-lb-close" aria-label="close"><i data-lucide="x"></i></button>
            <button type="button" class="wsh-lb-nav prev" aria-label="prev"><i data-lucide="chevron-left"></i></button>
            <div class="wsh-lb-stage"></div>
            <button type="button" class="wsh-lb-nav next" aria-label="next"><i data-lucide="chevron-right"></i></button>
            <div class="wsh-lb-bar"><span class="wsh-lb-name"></span><span class="wsh-lb-count"></span>
              <button type="button" class="ws-secondary-btn" data-act="dl"><i data-lucide="download"></i><span>${esc(L('下载', 'Download'))}</span></button></div>`;
        document.body.appendChild(el);
        preview = {el, items, index, title};
        const show = () => {
            const item = preview.items[preview.index];
            const stage = el.querySelector('.wsh-lb-stage');
            stage.innerHTML = item.kind === 'video' || isVideo(item.url)
                ? `<video src="${esc(item.url)}" controls autoplay playsinline></video>`
                : `<img alt="" src="${esc(item.url)}">`;
            el.querySelector('.wsh-lb-name').textContent = item.name || '';
            el.querySelector('.wsh-lb-count').textContent = `${preview.index + 1} / ${preview.items.length}`;
            el.querySelector('.prev').hidden = el.querySelector('.next').hidden = preview.items.length < 2;
        };
        const step = delta => { preview.index = (preview.index + delta + preview.items.length) % preview.items.length; show(); };
        el.querySelector('.wsh-lb-close').onclick = closePreview;
        el.querySelector('.prev').onclick = () => step(-1);
        el.querySelector('.next').onclick = () => step(1);
        el.querySelector('[data-act="dl"]').onclick = () => { const item = preview.items[preview.index]; download([{url:item.url, name:downloadName(preview.title, item.url)}]); };
        el.addEventListener('mousedown', event => { if(event.target === el || event.target.classList.contains('wsh-lb-stage')) closePreview(); });
        preview.onKey = event => {
            if(event.key === 'Escape'){ event.preventDefault(); event.stopPropagation(); closePreview(); }
            else if(event.key === 'ArrowLeft'){ event.preventDefault(); step(-1); }
            else if(event.key === 'ArrowRight'){ event.preventDefault(); step(1); }
        };
        document.addEventListener('keydown', preview.onKey, true);
        show();
        icons();
    }
    function closePreview(){
        if(!preview) return;
        document.removeEventListener('keydown', preview.onKey, true);
        preview.el.querySelector('video')?.pause();
        preview.el.remove();
        preview = null;
    }

    /* ===== 共享作品视图 ===== */
    function renderWorksView(){
        const view = showPane('works');
        const s = state.works;
        view.innerHTML = `<div class="wsh-toolbar">
            <div class="wsh-seg"><button type="button" data-kind="image" class="${s.kind === 'image' ? 'on' : ''}">${esc(L('图片', 'Images'))}</button>
                <button type="button" data-kind="video" class="${s.kind === 'video' ? 'on' : ''}">${esc(L('视频', 'Videos'))}</button></div>
            <div class="wsh-seg"><button type="button" data-filter="all" class="${s.filter === 'all' ? 'on' : ''}">${esc(L('全部', 'All'))}</button>
                <button type="button" data-filter="mine" class="${s.filter === 'mine' ? 'on' : ''}">${esc(L('我共享的', 'Mine'))}</button></div>
            <input class="wsh-input" data-role="query" type="search" maxlength="80" placeholder="${esc(L('筛选名称、工程或共享者', 'Filter by name, project or sharer'))}" value="${esc(s.query)}">
        </div><div class="wsh-scroll" data-role="scroll"><div class="wsh-work-grid" data-role="grid"></div><div class="wsh-empty" data-role="empty" hidden></div><div class="wsh-sentinel" data-role="sentinel"></div></div>`;
        view.querySelectorAll('[data-kind]').forEach(b => b.onclick = () => { s.kind = b.dataset.kind; renderWorksView(); loadWorks(true); });
        view.querySelectorAll('[data-filter]').forEach(b => b.onclick = () => { s.filter = b.dataset.filter; renderWorksView(); loadWorks(true); });
        const input = view.querySelector('[data-role="query"]');
        let composing = false;
        input.addEventListener('compositionstart', () => { composing = true; });
        input.addEventListener('compositionend', () => { composing = false; s.query = input.value.trim(); debounce('work-query', () => loadWorks(true), 200); });
        input.addEventListener('input', () => { if(composing) return; s.query = input.value.trim(); debounce('work-query', () => loadWorks(true), 200); });
        observe(view.querySelector('[data-role="sentinel"]'), view.querySelector('[data-role="scroll"]'), () => loadWorks(false));
        paintWorks();
    }
    async function loadWorks(reset, keepLoaded = false){
        const s = state.works;
        if(reset){ s.token += 1; s.loading = false; if(!keepLoaded){ s.items = []; s.cursor = ''; s.done = false; } }
        if(s.loading || (s.done && !reset)) return;
        s.loading = true;
        const token = s.token;
        try {
            const params = new URLSearchParams({kind:s.kind, limit: keepLoaded && reset ? String(Math.min(200, Math.max(80, s.items.length))) : '80'});
            if(s.filter === 'mine') params.set('mine', '1');
            if(s.query) params.set('q', s.query);
            if(!reset && s.cursor) params.set('cursor', s.cursor);
            const data = await api('/api/shared/works?' + params);
            if(token !== s.token) return;
            s.items = reset ? data.items : s.items.concat(data.items);
            s.cursor = data.next_cursor || ''; s.done = !s.cursor; s.loaded = true;
            paintWorks();
        } catch(error) {
            if(token === s.token) status(L('共享作品加载失败：', 'Failed to load shared works: ') + error.message);
        } finally { if(token === s.token) s.loading = false; }
    }
    function paintWorks(){
        const view = pane('works');
        if(!view || view.hidden) return;
        const s = state.works;
        const grid = view.querySelector('[data-role="grid"]');
        const empty = view.querySelector('[data-role="empty"]');
        grid.innerHTML = s.items.map((item, index) => `<figure class="wsh-work" data-index="${index}" tabindex="0">
            <div class="wsh-work-media">${mediaThumb(item.url, 360, item.name)}</div>
            <figcaption><span class="wsh-work-name" title="${esc(item.name)}">${esc(item.name)}</span>
              <span class="wsh-work-by">${avatar(item.owner_name)}${esc(item.owner_name)}${item.source_canvas_title ? ' · ' + esc(item.source_canvas_title) : ''}</span></figcaption>
            <div class="wsh-work-actions">
              <button type="button" data-act="dl" title="${esc(L('下载', 'Download'))}"><i data-lucide="download"></i></button>
              <button type="button" data-act="import" title="${esc(L('加入我的素材', 'Add to my assets'))}"><i data-lucide="folder-plus"></i></button>
              ${item.is_mine ? `<button type="button" data-act="stop" class="danger" title="${esc(L('取消共享', 'Stop sharing'))}"><i data-lucide="share-2"></i></button>` : ''}</div></figure>`).join('');
        empty.hidden = !(s.loaded && !s.items.length);
        empty.textContent = s.filter === 'mine' ? L('你还没有共享作品。在画布中悬浮图片或视频节点，点击共享按钮即可。', 'No shared works yet. Hover an image or video node on a canvas and click Share.')
            : L('还没有共享作品', 'No shared works yet');
        grid.querySelectorAll('.wsh-work').forEach(figure => {
            const item = s.items[Number(figure.dataset.index)];
            figure.onclick = async event => {
                const act = event.target.closest('[data-act]')?.dataset.act;
                if(act === 'dl') return download([{url:item.url, name:downloadName(item.source_canvas_title || 'SHIYIN', item.url)}]);
                if(act === 'import') return importWork(item);
                if(act === 'stop') return stopWork(item);
                openPreview(s.items.map(entry => ({url:entry.url, kind:entry.kind, name:entry.name})), Number(figure.dataset.index), item.source_canvas_title || 'SHIYIN');
            };
            figure.onkeydown = event => { if(event.key === 'Enter' && event.target === figure) figure.click(); };
        });
        updateHeader();
        icons();
    }
    async function importWork(item){
        try {
            await api(`/api/shared/works/${enc(item.id)}/import`, {method:'POST'});
            status(L('已加入我的素材，可在画布“本地素材”中使用', 'Added to my assets. Find it under Local assets in a canvas.'));
        } catch(error) { status(L('加入素材失败：', 'Failed: ') + error.message); }
    }
    async function stopWork(item){
        try {
            await api(`/api/shared/works/${enc(item.id)}`, {method:'DELETE'});
            status(L('已取消共享', 'Sharing stopped'));
            refreshMine();
            loadWorks(true, true);
        } catch(error) { status(L('取消共享失败：', 'Failed: ') + error.message); }
    }

    /* ===== 搜索结果：在主体区域以卡片展示（我的工程 / 共享项目） ===== */
    const highlight = (text, query) => root.CanvasSearch ? root.CanvasSearch.highlight(text, query) : esc(text);
    function personalCard(item, query){
        const project = ctx.getProjectName(item.project);
        return `<article class="wsh-card wsh-pcard" data-kind="personal" data-id="${esc(item.id)}" tabindex="0">
            <div class="wsh-pcard-top"><span class="wsh-pcard-kind">${esc(L('画布', 'Canvas'))}</span>
                <span class="wsh-pcard-actions"><button type="button" data-act="locate" title="${esc(L('在看板中定位', 'Show on board'))}"><i data-lucide="locate-fixed"></i></button></span></div>
            <div class="wsh-pcard-title" title="${esc(item.title)}">${highlight(item.title, query)}</div>
            <div class="wsh-pcard-project"><i data-lucide="folder"></i><span>${esc(project || item.project_name || '')}</span></div>
            <div class="wsh-card-meta"><span>${item.node_count || 0} ${esc(L('节点', 'nodes'))}</span><span>${esc(timeText(item.updated_at))}</span></div></article>`;
    }
    function renderSearchResults(){
        const view = showPane('search');
        const {data, query} = state.search;
        if(!data){ view.innerHTML = `<div class="wsh-empty">${esc(L('正在搜索…', 'Searching…'))}</div>`; return; }
        const personal = data.personal || [], shared = data.shared || [], owners = data.owners || [];
        const empty = !personal.length && !shared.length && !owners.length;
        view.innerHTML = `<div class="wsh-toolbar"><span class="wsh-search-title">${esc(L('搜索', 'Search'))}「${esc(query)}」</span>
            <button type="button" class="wsh-chip" data-role="exit-search">${esc(L('清除搜索', 'Clear'))} <i data-lucide="x"></i></button></div>
            <div class="wsh-scroll" data-role="search-scroll">
            ${data.error ? `<div class="wsh-empty">${esc(L('搜索失败，请稍后重试', 'Search failed. Please try again.'))}</div>` : empty ? `<div class="wsh-empty">${esc(L('没有找到相关工程', 'No matching projects'))}</div>` : ''}
            ${personal.length ? `<section class="wsh-section"><h3>${esc(L('我的工程', 'My projects'))}<span>${personal.length}</span></h3>
                <div class="wsh-grid">${personal.map(item => personalCard(item, query)).join('')}</div></section>` : ''}
            ${personal.length && (shared.length || owners.length) ? '<div class="wsh-divider" role="separator"></div>' : ''}
            ${shared.length || owners.length ? `<section class="wsh-section"><h3>${esc(L('共享项目', 'Shared projects'))}<span>${shared.length}</span></h3>
                ${owners.length ? `<div class="wsh-owner-row">${owners.map(owner => `<button type="button" class="wsh-chip" data-owner="${esc(owner.owner_id)}" data-owner-name="${esc(owner.owner_name)}">${avatar(owner.owner_name)}${esc(owner.owner_name)}${esc(L(' 的全部共享项目', "'s shared projects"))} <b>${owner.count}</b></button>`).join('')}</div>` : ''}
                <div class="wsh-grid">${shared.map(projectCard).join('')}</div></section>` : ''}
            </div>`;
        view.querySelector('[data-role="exit-search"]').onclick = () => clearSearch();
        view.querySelectorAll('[data-owner]').forEach(button => button.onclick = () => {
            const owner = {owner_id:button.dataset.owner, owner_name:button.dataset.ownerName};
            clearSearch();
            searchHandlers().owner(owner);
        });
        view.querySelectorAll('.wsh-pcard').forEach(card => {
            const item = personal.find(entry => entry.id === card.dataset.id);
            card.onclick = event => {
                const locate = event.target.closest('[data-act="locate"]');
                leave();
                ctx.locateCanvas(item.id, {open: !locate});
            };
            card.onkeydown = event => { if(event.key === 'Enter' && event.target === card) card.click(); };
        });
        view.querySelectorAll('.wsh-card[data-id]:not(.wsh-pcard)').forEach(card => {
            const item = shared.find(entry => entry.id === card.dataset.id);
            card.onclick = event => {
                const act = event.target.closest('[data-act]')?.dataset.act;
                if(act === 'fork') return forkProject(item);
                if(act === 'stop') return confirmStop(item);
                if(act === 'browse'){
                    clearSearch();
                    setView('shared-projects');
                    openBrowse(item.id);
                    return;
                }
                clearSearch();
                pullOrOpen(item);
            };
            card.onkeydown = event => { if(event.key === 'Enter' && event.target === card) card.click(); };
        });
        updateHeader();
        icons();
    }
    function showSearchResults(data, query){
        state.search.data = data; state.search.query = query;
        if(state.view !== 'search'){
            state.search.prev = state.view;
            closeBrowse();
            setView('search');
        } else renderSearchResults();
    }
    /* 退出搜索：清空输入并回到进入搜索前的视图。 */
    function clearSearch(){
        const input = document.getElementById('canvasSearchInput');
        if(input) input.value = '';
        searchController?.cancel();
        const previous = state.search.prev || 'project';
        state.search.data = null; state.search.query = '';
        if(state.view === 'search') setView(previous);
    }

    /* ===== 搜索与 Ctrl+F ===== */
    function searchHandlers(){
        return {
            personal(item, query, via){
                leave();
                ctx.locateCanvas(item.id, {open: via === 'enter'});
            },
            shared(item){ setView('shared-projects'); openBrowse(item.id); },
            owner(owner){
                closeBrowse();
                state.projects.owner = {id:owner.owner_id, name:owner.owner_name};
                state.projects.filter = 'all';
                if(state.view === 'shared-projects') renderProjectsView(); else setView('shared-projects', {silent:false});
                loadProjects(true);
                updateHeader();
            },
        };
    }
    function bindSearch(){
        const input = document.getElementById('canvasSearchInput');
        const panelEl = document.getElementById('canvasSearchPanel');
        if(!input || !root.CanvasSearch) return;
        const localize = () => {
            input.placeholder = L('搜索工程、项目、共享者', 'Search projects, sharers');
            input.setAttribute('aria-label', input.placeholder);
        };
        localize();
        searchController = root.CanvasSearch.attach({
            input, panel:panelEl, handlers:searchHandlers(), limit:50,
            onResults:(data, query) => showSearchResults(data, query),
            onClear:() => { if(state.view === 'search') clearSearch(); },
        });
        state.localizeSearch = localize;
    }
    function focusSearch(){
        const input = document.getElementById('canvasSearchInput');
        if(!input) return;
        input.focus();
        input.select();
    }
    function onFindShortcut(event){
        if(!root.CanvasSearch?.isFindShortcut(event)) return;
        event.preventDefault();
        event.stopPropagation();
        focusSearch();
    }

    /* ===== 实时同步 ===== */
    function onRealtime(message){
        if(ctx.isHidden()){ state.deferred = true; return; }
        debounce('mine', refreshMine, 400);
        if(state.view === 'search' && state.search.query) debounce('search-refresh', () => searchController?.search(state.search.query), 300);
        if(message.topic === 'shared-project'){
            if(state.view === 'shared-projects') debounce('proj-refresh', () => loadProjects(true, true), 250);
            if(state.browse.id && (message.entity_id === state.browse.id || message.entity_id === 'global')){
                if(message.revision === 0 && message.entity_id !== 'global') reloadBrowse();
                else { state.browse.stale = true; renderBrowse(); }
            }
        }
        if(message.topic === 'shared-work' && state.view === 'shared-works') debounce('work-refresh', () => loadWorks(true, true), 250);
    }
    function onRouteActive(){
        if(!state.deferred) return;
        state.deferred = false;
        onRealtime({topic:'shared-project', entity_id:'global', revision:0});
        if(state.view === 'shared-works') loadWorks(true, true);
    }
    /* 从画布编辑器的快捷搜索回到工作台后，打开共享项目浏览页或某个共享者的全部共享项目。 */
    function applyAction(action){
        if(!action) return;
        if(action.type === 'browse' && action.id){ setView('shared-projects'); openBrowse(action.id); }
        else if(action.type === 'owner' && action.id) searchHandlers().owner({owner_id:action.id, owner_name:action.name || ''});
    }
    function relocalize(){
        renderSidebar();
        state.localizeSearch?.();
        if(state.view === 'shared-projects'){ renderProjectsView(); if(state.browse.detail) renderBrowse(); }
        if(state.view === 'shared-works') renderWorksView();
        if(state.view === 'search') renderSearchResults();
        updateHeader();
    }

    function init(api){
        ctx = api;
        sidebar = document.getElementById('sharedSidebar');
        panel = document.getElementById('sharedPanel');
        if(!sidebar || !panel) return;
        renderShell();
        renderSidebar();
        bindSearch();
        document.addEventListener('keydown', onFindShortcut, true);
        document.addEventListener('keydown', event => {
            if(event.key === 'Escape' && state.browse.id && !preview && !document.querySelector('.ws-create-modal-backdrop')){ event.preventDefault(); closeBrowse(); }
        });
        panel.addEventListener('mousedown', event => event.stopPropagation());
        void refreshMine();
        Promise.resolve(root.StudioPageState?.ready?.()).then(value => {
            account = value || '';
            const saved = viewKey() ? localStorage.getItem(viewKey()) : '';
            if(saved === 'shared-projects' || saved === 'shared-works') setView(saved);
            try {
                const requested = new URLSearchParams(location.search).get('shared');
                if(requested) applyAction(JSON.parse(requested));
            } catch(e) {}
        }).catch(() => {});
    }

    root.CanvasListSharing = {
        init, active, leave, applyAction, refreshMine, decorateCard, onShareClick, onRealtime, onRouteActive, relocalize, focusSearch,
        setView, openBrowse, closeBrowse, _state: state,
    };
    if(typeof module === 'object' && module.exports) module.exports = root.CanvasListSharing;
})(typeof window !== 'undefined' ? window : globalThis);
