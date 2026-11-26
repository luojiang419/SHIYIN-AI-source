const listPageSession=window.StudioPageState?.session('canvas-list');
// canvas-list.js — Project Workspace.
// Two-pane: LEFT project list, RIGHT pannable/zoomable board of canvas cards.
// Self-contained; relies only on global fetch / StudioI18n / lucide.

/* ===== Small helpers (copied from the previous gate file) ===== */
function refreshIcons(){ if(window.lucide) lucide.createIcons(); }
function tr(key){ return window.StudioI18n ? StudioI18n.t(key) : key; }
function langIsEn(){ return window.StudioI18n?.lang?.() === 'en'; }
function escapeHtml(str){ return String(str == null ? '' : str).replace(/[&<>"']/g, s => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s])); }
function escapeAttr(str){ return escapeHtml(str); }
function L(zh, en){ return langIsEn() ? en : zh; }
function compactLabel(fullZh, compactZh, en){ return window.innerWidth <= 760 ? L(compactZh, en) : L(fullZh, en); }
const CANVAS_LIST_PROJECT_KEY = 'canvasListCurrentProjectId';

function rememberedProjectId(){
    try {
        return new URLSearchParams(window.location.search).get('project') || localStorage.getItem(CANVAS_LIST_PROJECT_KEY) || 'default';
    } catch(e){
        return 'default';
    }
}

function rememberProjectId(pid){
    if(!pid) return;
    try { localStorage.setItem(CANVAS_LIST_PROJECT_KEY, pid); } catch(e){}
}

function formatCanvasTime(value){
    if(!value) return '--';
    const raw = Number(value);
    const time = raw < 10000000000 ? raw * 1000 : raw;
    const date = new Date(time);
    if(Number.isNaN(date.getTime())) return '--';
    return date.toLocaleString(langIsEn() ? 'en-US' : 'zh-CN', { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit' });
}

function renderCanvasIcon(icon, size = 16){
    if(!icon || icon === '🧩') return `<i data-lucide="layers" style="width:${size}px;height:${size}px"></i>`;
    if(/[^\x00-\x7F]/.test(icon)) return escapeHtml(icon);
    return `<i data-lucide="${escapeHtml(icon)}" style="width:${size}px;height:${size}px"></i>`;
}

/* ===== DOM refs ===== */
const board = document.getElementById('board');
const boardWorld = document.getElementById('boardWorld');
const boardEmptyHint = document.getElementById('boardEmptyHint');
const boardProjectName = document.getElementById('boardProjectName');
const boardCanvasCount = document.getElementById('boardCanvasCount');
const projectListEl = document.getElementById('projectList');
const trashEntryBtn = document.getElementById('trashEntry');
const trashBadge = document.getElementById('trashBadge');
const trashPanel = document.getElementById('trashPanel');
const trashListEl = document.getElementById('trashList');
const trashCloseBtn = document.getElementById('trashClose');
const newProjectBtn = document.getElementById('newProjectBtn');
const newProjectRow = document.getElementById('newProjectRow');
const newProjectInput = document.getElementById('newProjectInput');
const newProjectConfirm = document.getElementById('newProjectConfirm');
const newProjectCancel = document.getElementById('newProjectCancel');
const newCanvasBtn = document.getElementById('newCanvasBtn');
const boardRefreshBtn = document.getElementById('boardRefresh');
const boardResetViewBtn = document.getElementById('boardResetView');
const arrangeCanvasesBtn = document.getElementById('arrangeCanvasesBtn');
const importCanvasPackageBtn = document.getElementById('importCanvasPackageBtn');
const importCanvasPackageInput = document.getElementById('importCanvasPackageInput');
const pasteCanvasBtn = document.getElementById('pasteCanvasBtn');
const emptyCreateCanvasBtn = document.getElementById('emptyCreateCanvasBtn');
const emptyImportCanvasPackageBtn = document.getElementById('emptyImportCanvasPackageBtn');
const statusEl = document.getElementById('boardStatus');
const boardMarquee = document.getElementById('boardMarquee');
const boardSelection = document.getElementById('boardSelection');
const selectedCount = document.getElementById('boardSelectedCount');
const selectionButtons = Object.fromEntries([...boardSelection.querySelectorAll('button')]
    .map(button => [button.dataset.selectionAction, button]));
const boardDeleteDialog = document.getElementById('boardDeleteDialog');

/* ===== State ===== */
let projects = [];
let canvases = [];          // all canvases across projects
let deletedCanvases = [];
let currentProjectId = rememberedProjectId();
let pendingDeleteProjectId = null;
let statusTimer = null;
let clipboardCanvasId = null;   // 剪切的画布（切到别的项目后粘贴）
let renderedProjectId;
let selection = new Set();
let boardGesture = null;
let boardClickPending = false;
let boardGroups = [];
let boardGroupAccount = '';
let groupForCard = new Map();
const boardCards = new Map();
const pendingMeta = new Map();
let deletingCanvases = false;
let boardWriteVersion = 0;

// board viewport (mirrors smart-canvas math)
const viewport = { x: 0, y: 0, scale: 1 };
const MIN_SCALE = 0.3, MAX_SCALE = 2;

/* ===== Status toast ===== */
function setStatus(text){
    if(!statusEl) return;
    if(!text){ statusEl.classList.remove('show'); return; }
    statusEl.textContent = text;
    statusEl.classList.add('show');
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => statusEl.classList.remove('show'), 2200);
}

/* ===== Viewport math (shared with the canvas editor) ===== */
function applyViewport(){
    boardWorld.style.transform = `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.scale})`;
    board.style.backgroundSize = `${120 * viewport.scale}px ${120 * viewport.scale}px, ${120 * viewport.scale}px ${120 * viewport.scale}px, ${24 * viewport.scale}px ${24 * viewport.scale}px`;
    board.style.backgroundPosition = `${viewport.x}px ${viewport.y}px, ${viewport.x}px ${viewport.y}px, ${viewport.x}px ${viewport.y}px`;
}
function screenToWorld(clientX, clientY){
    const rect = board.getBoundingClientRect();
    return {
        x: (clientX - rect.left - viewport.x) / viewport.scale,
        y: (clientY - rect.top - viewport.y) / viewport.scale
    };
}
function boardCenterWorld(){
    return {
        x: (board.clientWidth / 2 - viewport.x) / viewport.scale,
        y: (board.clientHeight / 2 - viewport.y) / viewport.scale
    };
}
function resetView(){
    const items = canvasesInProject(currentProjectId);
    if(!items.length){
        viewport.x = 0; viewport.y = 0; viewport.scale = 1; applyViewport();
        return;
    }
    const boxes = [...items.map(cardBounds), ...boardGroups.map(group => group.bounds)];
    const bounds = boxes.reduce((acc, box) => {
        acc.minX = Math.min(acc.minX, box.x);
        acc.minY = Math.min(acc.minY, box.y);
        acc.maxX = Math.max(acc.maxX, box.x + box.width);
        acc.maxY = Math.max(acc.maxY, box.y + box.height);
        return acc;
    }, { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
    const padding = board.clientWidth < 640 ? 20 : 40;
    const width = Math.max(1, bounds.maxX - bounds.minX);
    const height = Math.max(1, bounds.maxY - bounds.minY);
    const fitScale = Math.min(1, (board.clientWidth - padding * 2) / width, (board.clientHeight - padding * 2) / height);
    viewport.scale = Math.max(MIN_SCALE, fitScale);
    const fitsX = width * viewport.scale <= board.clientWidth - padding * 2;
    const fitsY = height * viewport.scale <= board.clientHeight - padding * 2;
    viewport.x = Math.round((fitsX ? (board.clientWidth - width * viewport.scale) / 2 : padding) - bounds.minX * viewport.scale);
    viewport.y = Math.round((fitsY ? Math.max(padding, (board.clientHeight - height * viewport.scale) / 2) : padding) - bounds.minY * viewport.scale);
    applyViewport();
}

/* ===== Board pan & zoom ===== */
let panState = null;
let panClickPending = false;
let panClickTimer = null;
function updateBoardGestureHint(){
    const hint = document.getElementById('boardGestureHint');
    hint.textContent = L('左键拖动空白处框选 · Shift 加选 · 中键 / Ctrl＋左键平移 · 滚轮缩放',
        'Drag on blank space to select · Shift to add · Middle drag / Ctrl+drag to pan · Scroll to zoom');
    const labels = {
        arrange: L('整理选中','Arrange selection'), group: L('打组','Group'),
        ungroup: L('解组','Ungroup'), delete: L('删除','Delete')
    };
    for(const [action, button] of Object.entries(selectionButtons)) button.querySelector('span').textContent = labels[action];
    boardSelection.setAttribute('aria-label', L('选中的画布','Selected canvases'));
    boardDeleteDialog.querySelector('[value="cancel"]').textContent = L('取消','Cancel');
    boardDeleteDialog.querySelector('[value="delete"]').textContent = L('移入回收站','Move to trash');
}
function onBoardPanStart(e){
    const shortcutPan = e.button === 1 || (e.button === 0 && e.ctrlKey);
    if(panState || boardGesture || !shortcutPan) return;
    if(e.target.closest('.ws-board-selection,.ws-card-delete-confirm,input,textarea,select,a,[contenteditable],button:not(.ws-group-handle)')) return;
    // 捕获阶段先接管平移手势，避免卡片将 Ctrl + 左键解释成移动或打开工程。
    e.preventDefault();
    e.stopPropagation();
    closeCardMenu();
    panState = { button: e.button, startX: e.clientX, startY: e.clientY, ox: viewport.x, oy: viewport.y };
    board.classList.add('panning');
}
function onBoardPanMove(e){
    if(!panState) return;
    // 鼠标在窗口外松开后返回时，不能继续粘着视图拖动。
    const buttonMask = panState.button === 1 ? 4 : 1;
    if(!(e.buttons & buttonMask)){ onBoardPanEnd(); return; }
    e.preventDefault();
    viewport.x = panState.ox + (e.clientX - panState.startX);
    viewport.y = panState.oy + (e.clientY - panState.startY);
    applyViewport();
}
function onBoardPanEnd(e){
    if(!panState) return;
    if(e?.type === 'mouseup' && e.button !== panState.button) return;
    panState = null;
    board.classList.remove('panning');
    // mouseup 后的原生 click/auxclick 属于同一次手势，不能触发卡片或按钮。
    panClickPending = true;
    clearTimeout(panClickTimer);
    panClickTimer = setTimeout(() => { panClickPending = false; }, 0);
}
function suppressBoardPanClick(e){
    if(!panClickPending && !boardClickPending && e.button !== 1) return;
    e.preventDefault();
    e.stopPropagation();
}
function onBoardWheel(e){
    e.preventDefault();
    if(panState || boardGesture) return;
    const rect = board.getBoundingClientRect();
    const px = e.clientX - rect.left, py = e.clientY - rect.top;
    // world point under cursor before zoom
    const wx = (px - viewport.x) / viewport.scale;
    const wy = (py - viewport.y) / viewport.scale;
    const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
    const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, viewport.scale * factor));
    viewport.scale = next;
    // keep the same world point under the cursor
    viewport.x = px - wx * next;
    viewport.y = py - wy * next;
    applyViewport();
}

/* ===== Data loading ===== */
function currentProject(){ return projects.find(p => p.id === currentProjectId) || projects[0] || null; }
function canvasesInProject(pid){ return canvases.filter(c => (c.project || 'default') === pid); }

let canvasListLoadSequence=0;
let canvasListRequest=null;
let canvasListRetryTimer=0;
let canvasListRetryAttempt=0;
function canvasListFailureIsTemporary(error){
    return error?.name === 'AbortError' || error?.networkFailure === true
        || error?.status === 429 || error?.status >= 500;
}
async function fetchCanvasListData(url,isCurrent,signal){
    for(let attempt=0;attempt<3;attempt++){
        try {
            const response=await fetch(url,{signal,cache:'no-store'});
            if(!response.ok){const error=new Error(`Canvas list HTTP ${response.status}`);error.status=response.status;throw error;}
            return await response.json();
        } catch(error){
            if(error instanceof TypeError) error.networkFailure=true;
            if(signal.aborted || !isCurrent() || attempt===2 || (error.status && error.status<500 && error.status!==429)) throw error;
            window.canvasListEntryOverlay?.update(12,'正在等待服务就绪，自动重试中…');
            await new Promise(resolve=>setTimeout(resolve,500*(attempt+1)));
            if(!isCurrent()) throw error;
        }
    }
}
async function loadAll({preserveViewport = false} = {}){
    clearTimeout(canvasListRetryTimer);
    canvasListRetryTimer=0;
    if(boardGesture || panState || pendingMeta.size || deletingCanvases){
        handleCanvasListSync({type:'sync.reconnected'});
        return;
    }
    const writeVersion = boardWriteVersion;
    const sequence=++canvasListLoadSequence;
    canvasListRequest?.abort();
    const request=new AbortController();
    canvasListRequest=request;
    // 列表的全部重试共享预算，不能把一次 15 秒超时放大为近一分钟。
    const timer=setTimeout(()=>request.abort(),15000);
    const isCurrent=()=>sequence===canvasListLoadSequence;
    const valid=listPageSession?.guard() || (()=>true);
    void window.CanvasListSharing?.refreshMine();
    try {
        const [pData,cData]=await Promise.all([
            fetchCanvasListData('/api/projects',isCurrent,request.signal),
            fetchCanvasListData('/api/canvases',isCurrent,request.signal)
        ]);
        if(!isCurrent()) return;
        if(boardGesture || panState || pendingMeta.size || deletingCanvases || writeVersion !== boardWriteVersion){
            handleCanvasListSync({type:'sync.reconnected'});
            return;
        }
        if(!valid()) return;
        const before=JSON.stringify([projects,canvases]);
        // 服务器结果一旦应用，晚到的本地快照不能再覆盖它。
        listPageSession?.mark();
        projects = (pData.projects || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0));
        if(!projects.length) projects = [{ id: 'default', name: L('默认项目','Default'), order: 0, canvas_count: 0 }];
        canvases = cData.canvases || [];
        // pick first project (prefer default / order 0)
        if(!projects.find(p => p.id === currentProjectId)){
            const def = projects.find(p => p.id === 'default') || projects.slice().sort((a, b) => (a.order || 0) - (b.order || 0))[0];
            currentProjectId = def ? def.id : 'default';
        }
        rememberProjectId(currentProjectId);
        if(renderedProjectId !== currentProjectId || before!==JSON.stringify([projects,canvases])){renderProjects();renderBoard();}
        if(!(typeof preserveViewport==='function' ? preserveViewport() : preserveViewport)) resetView();
        listPageSession?.checkpoint();
        refreshTrashCount();
        canvasListRetryAttempt=0;
        window.canvasListEntryOverlay?.remove();
        window.canvasListEntryOverlay = null;
    } catch(e){
        if(!isCurrent()) return;
        if(canvasListFailureIsTemporary(e)){
            canvasListRetryAttempt+=1;
            const delay=Math.min(5000,500*2**Math.min(canvasListRetryAttempt-1,4));
            window.canvasListEntryOverlay?.update(12,'本地服务正在启动，画布列表将自动恢复');
            setStatus(L('正在等待画布列表','Waiting for canvases'));
            canvasListRetryTimer=setTimeout(()=>{
                canvasListRetryTimer=0;
                if(isCurrent()) void loadAll({preserveViewport});
            },delay);
            return;
        }
        console.error(e);
        setStatus(L('加载失败','Load failed'));
        window.canvasListEntryOverlay?.error('画布列表加载失败，请重试。', () => loadAll());
    } finally {
        clearTimeout(timer);request.abort();
        if(canvasListRequest===request) canvasListRequest=null;
    }
}

function projectCanvasCount(pid){
    const p = projects.find(x => x.id === pid);
    // prefer live count from canvases array; fall back to server count
    const live = canvasesInProject(pid).length;
    return canvases.length ? live : (p?.canvas_count || 0);
}

/* ===== Project sidebar rendering ===== */
function renderProjects(){
    projectListEl.innerHTML = '';
    projects.forEach(p => {
        if(pendingDeleteProjectId === p.id){
            const box = document.createElement('div');
            box.className = 'ws-project-confirm';
            box.innerHTML = `
                <div class="ws-project-confirm-title">${L('删除项目','Delete project')}「${escapeHtml(p.name)}」？${L('其画布将移回默认项目。','Canvases move back to Default.')}</div>
                <div class="ws-project-confirm-actions">
                    <button class="ws-confirm-btn" type="button">${L('删除','Delete')}</button>
                    <button class="ws-cancel-btn" type="button">${L('取消','Cancel')}</button>
                </div>`;
            box.querySelector('.ws-confirm-btn').onclick = () => deleteProject(p.id);
            box.querySelector('.ws-cancel-btn').onclick = () => { pendingDeleteProjectId = null; renderProjects(); };
            projectListEl.appendChild(box);
            return;
        }
        const row = document.createElement('div');
        row.className = 'ws-project-row' + (p.id === currentProjectId && !window.CanvasListSharing?.active() ? ' active' : '');
        row.dataset.projectId = p.id;
        const count = projectCanvasCount(p.id);
        const isDefault = p.id === 'default';
        row.innerHTML = `
            <span class="ws-project-icon"><i data-lucide="${isDefault ? 'folder' : 'folder-open'}" class="w-4 h-4"></i></span>
            <span class="ws-project-name">${escapeHtml(p.name)}</span>
            <span class="ws-project-count">${count}</span>
            <span class="ws-project-actions">
                <button class="ws-proj-act rename" type="button" title="${L('重命名','Rename')}" aria-label="${L('重命名','Rename')}"><i data-lucide="pencil" class="w-3.5 h-3.5"></i></button>
                ${isDefault ? '' : `<button class="ws-proj-act del" type="button" title="${L('删除','Delete')}" aria-label="${L('删除','Delete')}"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>`}
            </span>`;
        row.onclick = e => {
            if(e.target.closest('.ws-proj-act')) return;
            selectProject(p.id);
        };
        const renameBtn = row.querySelector('.ws-proj-act.rename');
        if(renameBtn) renameBtn.onclick = e => { e.stopPropagation(); startProjectRename(p.id, row); };
        const delBtn = row.querySelector('.ws-proj-act.del');
        if(delBtn) delBtn.onclick = e => { e.stopPropagation(); pendingDeleteProjectId = p.id; renderProjects(); };
        projectListEl.appendChild(row);
    });
    refreshIcons();
}

function selectProject(pid){
    // 从共享视图回到项目：恢复原看板视口，不重置。
    const leftShared = !!window.CanvasListSharing?.leave();
    if(pid === currentProjectId && !trashPanel.classList.contains('active')){
        if(leftShared) renderProjects();
        return;
    }
    currentProjectId = pid;
    rememberProjectId(pid);
    closeTrashView();
    renderProjects();
    renderBoard();
    resetView();
}

function startProjectRename(pid, row){
    const p = projects.find(x => x.id === pid);
    if(!p) return;
    const nameEl = row.querySelector('.ws-project-name');
    if(!nameEl || nameEl.querySelector('input')) return;
    const input = document.createElement('input');
    input.type = 'text'; input.maxLength = 60; input.value = p.name;
    input.className = 'ws-project-name-input';
    nameEl.replaceWith(input);
    input.focus(); input.select();
    input.onclick = e => e.stopPropagation();
    let done = false;
    const finish = commit => {
        if(done) return; done = true;
        const v = input.value.trim();
        if(commit && v && v !== p.name) renameProject(pid, v);
        else renderProjects();
    };
    input.onblur = () => finish(true);
    input.onkeydown = e => {
        e.stopPropagation();
        if(e.key === 'Enter'){ e.preventDefault(); finish(true); }
        if(e.key === 'Escape'){ e.preventDefault(); finish(false); }
    };
}

/* ===== Project CRUD ===== */
function openNewProject(){
    newProjectRow.classList.add('active');
    newProjectInput.value = '';
    newProjectInput.focus();
}
function closeNewProject(){
    newProjectRow.classList.remove('active');
    newProjectInput.value = '';
}
async function createProject(){
    const name = newProjectInput.value.trim() || L('新项目','New project');
    closeNewProject();
    try {
        const res = await fetch('/api/projects', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name })
        });
        if(!res.ok) throw new Error('create project failed');
        const data = await res.json();
        const proj = data.project;
        if(proj){
            projects.push(proj);
            projects.sort((a, b) => (a.order || 0) - (b.order || 0));
            selectProject(proj.id);
            renderProjects();
        }
    } catch(e){
        console.error(e); setStatus(L('创建项目失败','Create project failed'));
    }
}
async function renameProject(pid, name){
    const p = projects.find(x => x.id === pid);
    if(p) p.name = name;
    renderProjects();
    if(pid === currentProjectId) updateBoardHeader();
    try {
        const res = await fetch(`/api/projects/${encodeURIComponent(pid)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name })
        });
        if(!res.ok) throw new Error('rename project failed');
    } catch(e){ console.error(e); setStatus(L('重命名失败','Rename failed')); loadAll(); }
}
async function deleteProject(pid){
    pendingDeleteProjectId = null;
    try {
        const res = await fetch(`/api/projects/${encodeURIComponent(pid)}`, { method: 'DELETE' });
        if(!res.ok) throw new Error('delete project failed');
        // canvases of deleted project move back to default
        canvases.forEach(c => { if((c.project || 'default') === pid) c.project = 'default'; });
        projects = projects.filter(p => p.id !== pid);
        if(currentProjectId === pid) currentProjectId = 'default';
        rememberProjectId(currentProjectId);
        renderProjects();
        renderBoard();
    } catch(e){ console.error(e); setStatus(L('删除项目失败','Delete project failed')); loadAll(); }
}

/* ===== Board rendering ===== */
function updateBoardHeader(){
    if(window.CanvasListSharing?.active()) return;
    const p = currentProject();
    boardProjectName.textContent = p ? p.name : L('默认项目','Default');
    boardCanvasCount.textContent = String(canvasesInProject(currentProjectId).length);
}

function cardBounds(canvas){
    const card = boardCards.get(canvas.id);
    return { x:canvas.board_x ?? 0, y:canvas.board_y ?? 0, width:card?.offsetWidth || 248, height:card?.offsetHeight || 150 };
}

function overlaps(a, b){
    return a.x < b.x + b.width && a.x + a.width > b.x
        && a.y < b.y + b.height && a.y + a.height > b.y;
}

function groupBounds(items){
    const boxes = items.map(cardBounds);
    const left = Math.min(...boxes.map(box => box.x));
    const top = Math.min(...boxes.map(box => box.y));
    const right = Math.max(...boxes.map(box => box.x + box.width));
    const bottom = Math.max(...boxes.map(box => box.y + box.height));
    return { x: left - 12, y: top - 38, width: right - left + 24, height: bottom - top + 50 };
}

function placeBoardElement(element, {x, y, width, height}){
    element.style.left = x + 'px';
    element.style.top = y + 'px';
    if(width != null) element.style.width = width + 'px';
    if(height != null) element.style.height = height + 'px';
}

function autoLayoutNulls(items){
    const unplaced = items.filter(c => c.board_x == null || c.board_y == null);
    if(!unplaced.length) return;
    const strideX = cardBounds(items[0]).width + 28;
    const strideY = Math.max(...items.map(c => cardBounds(c).height)) + 26;
    const occupied = items.filter(c => c.board_x != null && c.board_y != null).map(cardBounds);
    let slot = 0;
    for(const canvas of unplaced){
        const size = cardBounds(canvas);
        let box;
        do {
            box = { ...size, x: 40 + (slot % 4) * strideX, y: 40 + Math.floor(slot / 4) * strideY };
            slot++;
        } while(occupied.some(other => overlaps(box, other)));
        canvas.board_x = box.x;
        canvas.board_y = box.y;
        placeBoardElement(boardCards.get(canvas.id), {x:box.x, y:box.y});
        occupied.push(box);
        void persistMeta(canvas.id, {board_x:box.x, board_y:box.y});
    }
}

async function arrangeCanvasesInProject(selectedOnly = false){
    const all = canvasesInProject(currentProjectId);
    const items = selectedOnly ? all.filter(c => selection.has(c.id)) : all;
    if(!items.length){
        setStatus(L('当前项目暂无画布','No canvases in this project'));
        return;
    }
    const size = { width:cardBounds(items[0]).width, height:Math.max(...items.map(c => cardBounds(c).height)) };
    const strideX = size.width + 48, strideY = size.height + 60;
    const columns = Math.max(1, Math.min(6, Math.floor((board.clientWidth / viewport.scale - 48) / strideX)));
    const ordered = [...items].sort((a, b) =>
        Number(a.updated_at || a.created_at || 0) - Number(b.updated_at || b.created_at || 0)
        || String(a.title || '').localeCompare(String(b.title || ''), langIsEn() ? 'en' : 'zh-CN'));
    const originX = selectedOnly ? Math.min(...items.map(c => c.board_x)) : 48;
    const originY = selectedOnly ? Math.min(...items.map(c => c.board_y)) : 48;
    const occupied = selectedOnly ? all.filter(c => !selection.has(c.id)).map(cardBounds) : [];
    if(selectedOnly) occupied.push(...boardGroups.filter(g => !g.cards.some(c => selection.has(c.id))).map(g => g.bounds));
    const blocks = new Map();
    for(const canvas of ordered){
        const key = groupForCard.get(canvas.id) || canvas;
        if(!blocks.has(key)) blocks.set(key, []);
        blocks.get(key).push(canvas);
    }
    const positions = [];
    for(const block of blocks.values()){
        const cols = Math.min(columns, block.length);
        const rows = Math.ceil(block.length / cols);
        for(let slot = 0; ; slot++){
            if(slot % columns + cols > columns) continue;
            const x = originX + (slot % columns) * strideX;
            const y = originY + Math.floor(slot / columns) * strideY;
            const box = {x:x-12, y:y-38, width:(cols-1)*strideX+size.width+24, height:(rows-1)*strideY+size.height+50};
            if(occupied.some(other => overlaps(box, other))) continue;
            occupied.push(box);
            block.forEach((canvas, i) => positions.push({
                canvas, x:x + (i % cols) * strideX, y:y + Math.floor(i / cols) * strideY
            }));
            break;
        }
    }
    const saved = saveBoardPositions(positions);
    if(!selectedOnly) resetView();
    if(await saved) setStatus(L(`已整理 ${items.length} 个画布`, `Arranged ${items.length} canvases`));
}

function boardGroupKey(){
    return boardGroupAccount ? `shiyin:canvas-board-groups:${encodeURIComponent(boardGroupAccount)}:${encodeURIComponent(currentProjectId)}` : '';
}

function readBoardGroups(key){
    if(!key) return [];
    try {
        const groups = JSON.parse(localStorage.getItem(key) || '[]');
        return Array.isArray(groups) ? groups.filter(ids => Array.isArray(ids) && ids.length > 1) : [];
    } catch(e){ return []; }
}

function changeBoardGroups(makeGroup){
    const key = boardGroupKey();
    if(!key) return;
    const groups = readBoardGroups(key).map(ids => ids.filter(id => !selection.has(id))).filter(ids => ids.length > 1);
    if(makeGroup) groups.push([...selection]);
    try {
        localStorage.setItem(key, JSON.stringify(groups));
        renderBoard();
    } catch(e){ setStatus(L('分组保存失败','Could not save groups')); }
}

function renderBoardGroups(items){
    const byId = new Map(items.map(c => [c.id, c]));
    groupForCard = new Map();
    boardGroups = [];
    for(const ids of readBoardGroups(boardGroupKey())){
        const cards = [...new Set(ids)].map(id => byId.get(id)).filter(c => c && !groupForCard.has(c.id));
        if(!cards.length) continue;
        const el = document.createElement('div');
        const bounds = groupBounds(cards);
        const group = {cards, el, bounds};
        el.className = 'ws-board-group';
        placeBoardElement(el, bounds);
        el.innerHTML = `<button type="button" class="ws-group-handle"><i data-lucide="grip-horizontal"></i><span>${L('分组','Group')} · ${cards.length}</span></button>`;
        el.firstElementChild.addEventListener('click', e => {
            const ids = cards.map(c => c.id);
            if(e.shiftKey) toggleBoardSelection(ids);
            else setBoardSelection(ids);
        });
        boardWorld.prepend(el);
        boardGroups.push(group);
        cards.forEach(c => groupForCard.set(c.id, group));
    }
}

function setBoardSelection(ids){
    selection = new Set();
    for(const id of ids){
        const group = groupForCard.get(id);
        if(group) group.cards.forEach(c => selection.add(c.id));
        else if(boardCards.has(id)) selection.add(id);
    }
    for(const [id, card] of boardCards) card.classList.toggle('selected', selection.has(id));
    const groups = boardGroups.filter(group => group.cards.some(c => selection.has(c.id)));
    for(const group of boardGroups) group.el.classList.toggle('selected', groups.includes(group));
    selectedCount.textContent = L(`已选 ${selection.size} 个`, `${selection.size} selected`);
    boardSelection.hidden = !selection.size || !!boardGesture?.moved;
    selectionButtons.group.hidden = !boardGroupKey() || selection.size < 2
        || (groups.length === 1 && groups[0].cards.length === selection.size);
    selectionButtons.ungroup.hidden = !groups.length;
    selectionButtons.delete.disabled = deletingCanvases;
}

const cardResizeObserver = new ResizeObserver(updateGroupBounds);

function renderBoard(){
    finishBoardGesture(true);
    if(renderedProjectId !== currentProjectId) selection.clear();
    renderedProjectId = currentProjectId;
    updateBoardHeader();
    const items = canvasesInProject(currentProjectId);
    cardResizeObserver.disconnect();
    boardWorld.innerHTML = '';
    boardCards.clear();
    for(const canvas of items){
        const card = buildCard(canvas);
        boardCards.set(canvas.id, card);
        boardWorld.appendChild(card);
        cardResizeObserver.observe(card);
    }
    autoLayoutNulls(items);
    renderBoardGroups(items);
    setBoardSelection(selection);
    boardEmptyHint.classList.toggle('hidden', items.length > 0);
    updatePasteBtn();
    refreshIcons();
}

function buildCard(c){
    const card = document.createElement('div');
    card.className = 'ws-card'
        + (String(c.color || '').trim() ? ' cc-marked' : '')
        + (clipboardCanvasId === c.id ? ' cut' : '');
    card.dataset.canvasId = c.id;
    placeBoardElement(card, {x:c.board_x ?? 0, y:c.board_y ?? 0});
    // 卡片布局：顶部=类型标签+更多按钮；中部=标题；底部=节点数·时间。已移除图标。
    card.innerHTML = `
        <div class="ws-card-top">
            <span class="ws-card-kind">${compactLabel('画布','画布','Canvas')}</span>
            <button class="ws-card-share" type="button" title="${L('共享','Share')}" aria-label="${L('共享','Share')}"><i data-lucide="share-2" class="w-4 h-4"></i></button>
            <button class="ws-card-menu" type="button" title="${L('更多','More')}" aria-label="${L('更多','More')}"><i data-lucide="more-horizontal" class="w-4 h-4"></i></button>
        </div>
        <div class="ws-card-title">${escapeHtml(c.title)}</div>
        <div class="ws-card-sharing" hidden></div>
        <div class="ws-card-meta">
            <span class="ws-card-nodes">${(c.node_count != null ? c.node_count : 0)} ${L('节点','nodes')}</span>
            <span class="ws-card-meta-dot"></span>
            <span class="ws-card-time">${formatCanvasTime(c.updated_at || c.created_at)}</span>
        </div>
        <div class="ws-card-delete-confirm">
            <div class="ws-card-delete-title">${L('移入回收站？','Move to trash?')}</div>
            <div class="ws-card-delete-actions">
                <button class="ws-card-delete-yes" type="button">${L('删除','Delete')}</button>
                <button class="ws-card-delete-no" type="button">${L('取消','Cancel')}</button>
            </div>
        </div>`;
    card.querySelector('.ws-card-title').tabIndex = 0;
    card.querySelector('.ws-card-title').setAttribute('role', 'button');
    const menuBtn = card.querySelector('.ws-card-menu');
    menuBtn.onmousedown = e => e.stopPropagation();
    menuBtn.onclick = e => { e.stopPropagation(); openCardMenu(c.id, menuBtn); };
    const shareBtn = card.querySelector('.ws-card-share');
    // 共享按钮不能触发卡片拖动、框选或打开画布。
    shareBtn.onmousedown = e => e.stopPropagation();
    shareBtn.onclick = e => { e.stopPropagation(); window.CanvasListSharing?.onShareClick(c.id, shareBtn); };
    window.CanvasListSharing?.decorateCard(card, c);
    card.querySelector('.ws-card-delete-confirm').onmousedown = e => e.stopPropagation();
    card.querySelector('.ws-card-delete-yes').onclick = e => { e.stopPropagation(); deleteCanvas(c.id); };
    card.querySelector('.ws-card-delete-no').onclick = e => { e.stopPropagation(); card.classList.remove('confirming-delete'); };
    return card;
}

/* ===== Board selection and card dragging ===== */
function idsForTarget(target){
    const id = target.closest('.ws-card')?.dataset.canvasId;
    if(id) return groupForCard.get(id)?.cards.map(c => c.id) || [id];
    const handle = target.closest('.ws-group-handle');
    return boardGroups.find(group => group.el === handle?.parentElement)?.cards.map(c => c.id) || [];
}

function toggleBoardSelection(ids){
    const next = new Set(selection);
    const remove = ids.every(id => selection.has(id));
    for(const id of ids) remove ? next.delete(id) : next.add(id);
    setBoardSelection(next);
}

function onBoardGestureStart(e){
    if(e.button !== 0 || e.ctrlKey || boardGesture || deletingCanvases) return;
    if(e.target.closest('.ws-board-selection,.ws-card-delete-confirm,button:not(.ws-group-handle),input,textarea,select,a,[contenteditable]')) return;
    closeCardMenu();
    const ids = idsForTarget(e.target);
    boardGesture = {
        ids, startX:e.clientX, startY:e.clientY, original:new Set(selection), additive:e.shiftKey,
        items:canvasesInProject(currentProjectId), world:screenToWorld(e.clientX, e.clientY), moved:false
    };
}

function onBoardGestureMove(e){
    const gesture = boardGesture;
    if(!gesture) return;
    if(!(e.buttons & 1)){ finishBoardGesture(true); return; }
    const dx = e.clientX - gesture.startX, dy = e.clientY - gesture.startY;
    if(!gesture.moved){
        if(Math.hypot(dx, dy) < 5) return;
        gesture.moved = true;
        if(gesture.ids.length){
            const carrySelection = gesture.additive || gesture.ids.some(id => gesture.original.has(id));
            setBoardSelection(carrySelection ? [...gesture.original, ...gesture.ids] : gesture.ids);
            const cards = [...selection].map(id => boardCards.get(id));
            const groups = boardGroups.filter(group => group.cards.some(c => selection.has(c.id))).map(group => group.el);
            gesture.moving = [...cards, ...groups];
            gesture.moving.forEach(el => el.classList.add('dragging'));
        } else {
            board.classList.add('selecting');
            boardMarquee.hidden = false;
            gesture.boxes = gesture.items.map(c => ({id:c.id, ...cardBounds(c)}));
        }
    }
    e.preventDefault();
    gesture.dx = dx / viewport.scale;
    gesture.dy = dy / viewport.scale;
    if(gesture.moving){
        gesture.moving.forEach(el => el.style.translate = `${gesture.dx}px ${gesture.dy}px`);
        return;
    }

    const rect = board.getBoundingClientRect();
    placeBoardElement(boardMarquee, {
        x:Math.min(gesture.startX, e.clientX) - rect.left,
        y:Math.min(gesture.startY, e.clientY) - rect.top,
        width:Math.abs(dx), height:Math.abs(dy)
    });
    const area = {
        x:gesture.world.x + Math.min(0, gesture.dx), y:gesture.world.y + Math.min(0, gesture.dy),
        width:Math.abs(gesture.dx), height:Math.abs(gesture.dy)
    };
    const hits = gesture.boxes.filter(box => overlaps(area, box)).map(box => box.id);
    setBoardSelection(gesture.additive ? [...gesture.original, ...hits] : hits);
}

function finishBoardGesture(cancel = false){
    const gesture = boardGesture;
    if(!gesture) return;
    boardGesture = null;
    board.classList.remove('selecting');
    boardMarquee.hidden = true;
    if(gesture.moved){
        boardClickPending = true;
        setTimeout(() => { boardClickPending = false; }, 0);
    }
    gesture.moving?.forEach(el => {
        el.style.translate = '';
        el.classList.remove('dragging');
    });
    if(cancel) setBoardSelection(gesture.original);
    else if(gesture.moving){
        const positions = gesture.items.filter(c => selection.has(c.id)).map(canvas => ({
            canvas, x:canvas.board_x + gesture.dx, y:canvas.board_y + gesture.dy
        }));
        void saveBoardPositions(positions);
    } else if(!gesture.moved && !gesture.ids.length && !gesture.additive) setBoardSelection([]);
    else setBoardSelection(selection);
}

async function saveBoardPositions(positions){
    const writes = [];
    for(const {canvas, x, y} of positions){
        const board_x = Math.round(x), board_y = Math.round(y);
        if(board_x === canvas.board_x && board_y === canvas.board_y) continue;
        Object.assign(canvas, {board_x, board_y});
        placeBoardElement(boardCards.get(canvas.id), {x:board_x, y:board_y});
        writes.push(persistMeta(canvas.id, {board_x, board_y}));
    }
    updateGroupBounds();
    setBoardSelection(selection);
    const saved = (await Promise.all(writes)).every(Boolean);
    if(!saved) handleCanvasListSync({type:'sync.reconnected'});
    return saved;
}

function updateGroupBounds(){
    boardGroups.forEach(group => {
        group.bounds = groupBounds(group.cards);
        placeBoardElement(group.el, group.bounds);
    });
}

function onBoardClick(e){
    if(e.target.closest('button,input,.ws-card-delete-confirm')) return;
    const id = e.target.closest('.ws-card')?.dataset.canvasId;
    if(!id) return;
    if(e.shiftKey) toggleBoardSelection(idsForTarget(e.target));
    else if(!deletingCanvases){
        const canvas = canvases.find(c => c.id === id);
        if(canvas) openCanvas(canvas);
    }
}

function openCanvas(c){
    const enc = encodeURIComponent(c.id);
    const project = encodeURIComponent(c.project || currentProjectId || 'default');
    rememberProjectId(c.project || currentProjectId || 'default');
    // 画布编辑器是当前页面最重的入口；点击后立即让宿主停止其它 iframe 预热，
    // 避免列表导航与 ecommerce/works 等页面同时争用 WebView 主线程和连接池。
    try { window.parent?.postMessage({type:'studio-preload-pause', reason:'canvas-navigation'}, '*'); } catch(e) {}
    const url = `/static/canvas.html?id=${enc}&project=${project}&v=2026.08.14.canvas-neutral-no-blue.1&feature=shortcuts-runtime.2`;
    try {
        const host = window.parent === window ? window.CanvasSessionHost : window.parent.CanvasSessionHost;
        if(host?.open(url)) return;
    } catch(e) {}
    window.location.href = url;
}

function invalidateCanvasSession(id){
    try {
        const host = window.parent === window ? window.CanvasSessionHost : window.parent.CanvasSessionHost;
        host?.invalidate(id);
    } catch(e) {}
}

/* ===== Card create flow ===== */
let createCardEl = null;
function closeCreateCard(){ createCardEl?.remove(); createCardEl = null; }
function openCreateCard(worldPt){
    closeCreateCard();
    closeCardMenu();
    const el = document.createElement('div');
    el.className = 'ws-create-modal-backdrop';
    el.innerHTML = `<div class="ws-create-card" role="dialog" aria-modal="true" aria-labelledby="wsCreateTitle">
        <div class="ws-create-title" id="wsCreateTitle">${L('新建画布','New canvas')}</div>
        <div class="ws-create-subtitle">${L('输入名称后按回车即可进入画布','Press Enter after naming it to open the canvas')}</div>
        <input class="ws-create-input" type="text" maxlength="80" placeholder="${L('画布名称（可留空）','Canvas name (optional)')}">
        <div class="ws-create-actions">
            <button class="ws-create-confirm" type="button">${L('创建并进入','Create and open')}</button>
            <button class="ws-create-cancel" type="button">${L('取消','Cancel')}</button>
        </div>
    </div>`;
    document.body.appendChild(el);
    createCardEl = el;
    el.addEventListener('mousedown', e => e.stopPropagation());
    el.addEventListener('click', e => { if(e.target === el) closeCreateCard(); });
    const input = el.querySelector('.ws-create-input');
    input.focus();
    const confirm = () => createCanvasOnBoard(input.value.trim(), worldPt);
    el.querySelector('.ws-create-confirm').onclick = confirm;
    el.querySelector('.ws-create-cancel').onclick = closeCreateCard;
    input.onkeydown = e => {
        e.stopPropagation();
        if(e.key === 'Enter'){ e.preventDefault(); confirm(); }
        if(e.key === 'Escape'){ e.preventDefault(); closeCreateCard(); }
    };
}

async function createCanvasOnBoard(title, worldPt){
    const base = L('画布','Canvas');
    const name = title || `${base} ${new Date().toLocaleTimeString(langIsEn() ? 'en-US' : 'zh-CN', { hour: '2-digit', minute: '2-digit' })}`;
    closeCreateCard();
    try {
        const res = await fetch('/api/canvases', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: name,
                icon: '🧩',
                kind: 'classic',
                project: currentProjectId,
                board_x: Math.round(worldPt.x),
                board_y: Math.round(worldPt.y)
            })
        });
        if(!res.ok) throw new Error('create canvas failed');
        const data = await res.json();
        const nc = data.canvas;
        if(nc){
            if(nc.project == null) nc.project = currentProjectId;
            if(nc.board_x == null) nc.board_x = Math.round(worldPt.x);
            if(nc.board_y == null) nc.board_y = Math.round(worldPt.y);
            canvases.push(nc);
            renderBoard();
            renderProjects();
            openCanvas(nc);
        }
    } catch(e){ console.error(e); setStatus(L('创建失败','Create failed')); }
}

/* ===== Import complete canvas package ===== */
let canvasPackageProgressEl = null;
let canvasPackageImporting = false;
let canvasPackageExportController = null;
let cancelCanvasPackageSavePrompt = null;

function closeCanvasPackageProgress(){
    if(canvasPackageImporting) return;
    canvasPackageProgressEl?.remove();
    canvasPackageProgressEl = null;
}

function updateCanvasPackageProgress(percent, message, state = 'busy', savedPath = ''){
    if(!canvasPackageProgressEl) return;
    const value = percent === null ? null : Math.max(0, Math.min(100, Math.round(percent)));
    const bar = canvasPackageProgressEl.querySelector('.ws-package-progress-bar');
    const valueEl = canvasPackageProgressEl.querySelector('.ws-package-progress-value');
    const messageEl = canvasPackageProgressEl.querySelector('.ws-package-progress-message');
    const closeBtn = canvasPackageProgressEl.querySelector('.ws-package-progress-close');
    const saveBtn = canvasPackageProgressEl.querySelector('.ws-package-progress-save');
    const revealBtn = canvasPackageProgressEl.querySelector('.ws-package-progress-reveal');
    const exported = state === 'success' && canvasPackageProgressEl.dataset.exporting === 'true';
    if(revealBtn){
        revealBtn.hidden = !(exported && savedPath && canvasExportHost());
        revealBtn.title = revealBtn.hidden ? '' : savedPath;
        revealBtn.onclick = revealBtn.hidden ? null : () => revealCanvasExport(savedPath);
    }
    if(saveBtn) saveBtn.hidden = state !== 'ready';
    if(bar) bar.style.width = value === null ? '' : `${value}%`;
    if(valueEl) valueEl.textContent = value === null ? '…' : `${value}%`;
    canvasPackageProgressEl.dataset.indeterminate = String(value === null);
    if(messageEl && messageEl.textContent !== (message || '')) messageEl.textContent = message || '';
    canvasPackageProgressEl.dataset.state = state;
    if(closeBtn){
        const cancellable = state === 'ready' || (state === 'busy' && !!canvasPackageExportController);
        closeBtn.hidden = state === 'busy' && !cancellable;
        closeBtn.textContent = cancellable ? L('取消导出','Cancel export') : L('关闭','Close');
    }
}

function openCanvasPackageProgress(file, exporting = false){
    canvasPackageProgressEl?.remove();
    const el = document.createElement('div');
    el.className = 'ws-package-progress-backdrop';
    el.dataset.exporting = String(exporting);
    el.innerHTML = `<div class="ws-package-progress" role="dialog" aria-modal="true" aria-labelledby="wsPackageProgressTitle">
        <div class="ws-package-progress-head">
            <div class="ws-package-progress-icon"><i data-lucide="package" class="w-5 h-5"></i></div>
            <div><div id="wsPackageProgressTitle" class="ws-package-progress-title">${exporting ? L('正在导出工程包','Exporting project package') : L('正在导入工程包','Importing project package')}</div><div class="ws-package-progress-file"></div></div>
        </div>
        <div class="ws-package-progress-value">0%</div>
        <div class="ws-package-progress-track"><span class="ws-package-progress-bar"></span></div>
        <div class="ws-package-progress-message" role="status">${L('正在准备上传...','Preparing upload...')}</div>
        ${exporting ? `<div class="ws-package-progress-detail" hidden></div>
            <div class="ws-package-progress-elapsed"></div>` : ''}
        <div class="ws-package-progress-actions">
            <button class="ws-package-progress-save" type="button" hidden>${L('选择保存位置','Choose save location')}</button>
            ${exporting ? `<button class="ws-package-progress-reveal" type="button" hidden>${L('打开导出路径','Open export location')}</button>` : ''}
            <button class="ws-package-progress-close" type="button" hidden>${L('关闭','Close')}</button>
        </div>
    </div>`;
    el.querySelector('.ws-package-progress-file').textContent = file?.name || '';
    el.addEventListener('click', event => { if(event.target === el && !canvasPackageImporting) closeCanvasPackageProgress(); });
    el.querySelector('.ws-package-progress-close').onclick = () => {
        if(canvasPackageExportController) canvasPackageExportController.abort();
        else if(cancelCanvasPackageSavePrompt) cancelCanvasPackageSavePrompt();
        else closeCanvasPackageProgress();
    };
    document.body.appendChild(el);
    canvasPackageProgressEl = el;
    refreshIcons();
}

function packageImportError(xhr){
    try {
        const payload = JSON.parse(xhr.responseText || '{}');
        return payload.detail || payload.message || '';
    } catch(e) { return ''; }
}

function importCanvasPackage(file){
    if(canvasPackageImporting || !file) return;
    if(!/\.zip$/i.test(file.name || '') && file.type !== 'application/zip'){
        setStatus(L('请选择 ZIP 工程包','Choose a ZIP project package'));
        return;
    }
    canvasPackageImporting = true;
    openCanvasPackageProgress(file);
    updateCanvasPackageProgress(2, L('正在准备上传...','Preparing upload...'));
    const form = new FormData();
    form.append('file', file, file.name || 'canvas-project.zip');
    form.append('project', currentProjectId || 'default');
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/canvas-packages/import');
    xhr.timeout = 300000;
    xhr.upload.onprogress = event => {
        if(!event.lengthComputable) return;
        updateCanvasPackageProgress(Math.min(90, Math.max(4, event.loaded / event.total * 90)), L('正在上传工程包...','Uploading project package...'));
    };
    xhr.upload.onload = () => updateCanvasPackageProgress(92, L('上传完成，正在解析并恢复资源...','Upload complete. Restoring canvas and assets...'));
    xhr.onerror = () => finishCanvasPackageImport(null, L('网络连接失败','Network error'));
    xhr.ontimeout = () => finishCanvasPackageImport(null, L('导入超时，请重试','Import timed out. Please try again'));
    xhr.onload = () => {
        if(xhr.status < 200 || xhr.status >= 300){
            finishCanvasPackageImport(null, packageImportError(xhr) || L('工程包无法导入','Project package could not be imported'));
            return;
        }
        updateCanvasPackageProgress(96, L('正在打开导入的画布...','Opening imported canvas...'));
        let payload = null;
        try { payload = JSON.parse(xhr.responseText || '{}'); } catch(e) {}
        if(!payload?.canvas?.id){
            finishCanvasPackageImport(null, L('服务器返回的数据无效','The server returned invalid data'));
            return;
        }
        updateCanvasPackageProgress(100, L('导入完成，正在进入画布...','Import complete. Opening canvas...'), 'success');
        setTimeout(() => {
            canvasPackageImporting = false;
            canvasPackageProgressEl?.remove();
            canvasPackageProgressEl = null;
            canvases = canvases.filter(item => item.id !== payload.canvas.id);
            canvases.push(payload.canvas);
            renderProjects();
            renderBoard();
            openCanvas(payload.canvas);
        }, 260);
    };
    xhr.send(form);
}

function finishCanvasPackageImport(canvas, message){
    canvasPackageImporting = false;
    updateCanvasPackageProgress(0, message, 'error');
    setStatus(message);
}

/* ===== Card context menu (rename / delete / move) ===== */
function closeCardMenu(){ document.querySelector('.ws-card-pop')?.remove(); }
function openCardMenu(canvasId, anchorBtn){
    closeCardMenu();
    const c = canvases.find(x => x.id === canvasId);
    if(!c) return;
    const pop = document.createElement('div');
    pop.className = 'ws-card-pop';
    pop.innerHTML = `
        <button class="ws-pop-item" data-act="rename"><i data-lucide="pencil" class="w-4 h-4"></i><span>${L('重命名','Rename')}</span></button>
        <button class="ws-pop-item" data-act="export"><i data-lucide="download" class="w-4 h-4"></i><span>${L('导出画布','Export canvas')}</span></button>
        <button class="ws-pop-item" data-act="export-assets"><i data-lucide="archive" class="w-4 h-4"></i><span>${L('导出画布 + 资源','Export with assets')}</span></button>
        <button class="ws-pop-item" data-act="export-legacy"><i data-lucide="archive" class="w-4 h-4"></i><span>${L('导出旧版兼容资源包','Export legacy-compatible package')}</span></button>
        <button class="ws-pop-item" data-act="cut"><i data-lucide="scissors" class="w-4 h-4"></i><span>${L('剪切到其他项目','Cut to project')}</span></button>
        <div class="ws-pop-sep"></div>
        <button class="ws-pop-item danger" data-act="delete"><i data-lucide="trash-2" class="w-4 h-4"></i><span>${L('删除','Delete')}</span></button>`;
    document.body.appendChild(pop);
    const r = anchorBtn.getBoundingClientRect();
    const w = pop.offsetWidth || 188, h = pop.offsetHeight || 120;
    let left = Math.min(r.left, window.innerWidth - w - 12);
    let top = r.bottom + 6;
    if(top + h > window.innerHeight - 12) top = r.top - h - 6;
    pop.style.left = Math.round(Math.max(12, left)) + 'px';
    pop.style.top = Math.round(Math.max(12, top)) + 'px';
    pop.querySelector('[data-act="rename"]').onclick = () => { closeCardMenu(); startCardRename(canvasId); };
    pop.querySelector('[data-act="export"]').onclick = () => { closeCardMenu(); exportCanvas(canvasId); };
    pop.querySelector('[data-act="export-assets"]').onclick = () => { closeCardMenu(); exportCanvasWithResources(canvasId); };
    pop.querySelector('[data-act="export-legacy"]').onclick = () => { closeCardMenu(); exportCanvas(canvasId, {legacy:true}); };
    pop.querySelector('[data-act="cut"]').onclick = () => { closeCardMenu(); cutCanvas(canvasId); };
    pop.querySelector('[data-act="delete"]').onclick = () => { closeCardMenu(); showCardDeleteConfirm(canvasId); };
    refreshIcons();
}

function showCardDeleteConfirm(canvasId){
    const card = boardWorld.querySelector(`.ws-card[data-canvas-id="${CSS.escape(canvasId)}"]`);
    if(!card) return;
    boardWorld.querySelectorAll('.ws-card.confirming-delete').forEach(el => {
        if(el !== card) el.classList.remove('confirming-delete');
    });
    card.classList.add('confirming-delete');
}

// 2026.08.28（20261019-1642）的节点渲染器和工作流导入器支持的类型。
const LEGACY_CANVAS_NODE_TYPES = new Set([
    'image', 'prompt', 'loop', 'promptGroup', 'group', 'output', 'llm',
    'generator', 'midjourney', 'msgen', 'comfy', 'ltxDirector', 'video', 'rh', 'minimax'
]);
const LEGACY_CANVAS_LOCAL_ASSET = /^\/(?:assets|output)\/[^\s?#]+/;

function legacyCanvasResourceKind(url){
    const inlineKind = url.match(/^data:(image|video|audio)\//i)?.[1];
    if(inlineKind) return inlineKind.toLowerCase();
    const path = url.split(/[?#]/, 1)[0];
    if(/\.(png|jpe?g|webp|gif|avif|bmp|svg|tiff?)$/i.test(path)) return 'image';
    if(/\.(mp4|m4v|webm|mov|mkv|avi|ogv)$/i.test(path)) return 'video';
    if(/\.(mp3|wav|ogg|oga|aac|flac|m4a|opus)$/i.test(path)) return 'audio';
    return '';
}

function legacyCanvasLocalUrl(value){
    const url = value.trim();
    if(LEGACY_CANVAS_LOCAL_ASSET.test(url)) return url;
    if(!/^https?:\/\//i.test(url)) return '';
    try {
        const parsed = new URL(url);
        const local = parsed.origin === window.location.origin
            || /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i.test(parsed.hostname);
        return local && LEGACY_CANVAS_LOCAL_ASSET.test(parsed.pathname)
            ? parsed.pathname + parsed.search + parsed.hash : '';
    } catch {
        return '';
    }
}

function mapLegacyCanvasValues(value, mapString){
    if(typeof value === 'string') return mapString(value);
    if(Array.isArray(value)) return value.map(item => mapLegacyCanvasValues(item, mapString));
    if(value && typeof value === 'object'){
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapLegacyCanvasValues(item, mapString)]));
    }
    return value;
}

function* legacyCanvasStrings(value){
    if(typeof value === 'string') yield value;
    else if(value && typeof value === 'object'){
        for(const item of Object.values(value)) yield* legacyCanvasStrings(item);
    }
}

function legacyCanvasGroupLinks(nodesById, connections){
    // 旧版导入时会丢弃重新编号后的组成员。保留组连线，并补齐实际传入下游的成员连线。
    const linked = new Set(connections.map(link => JSON.stringify([link.from, link.to])));
    const members = [];
    for(const link of connections){
        const group = nodesById.get(link.from);
        if(!['group', 'promptGroup'].includes(group.type) || !Array.isArray(group.items)) continue;
        const target = nodesById.get(link.to);
        for(const id of group.items){
            const type = nodesById.get(id)?.type;
            if(type !== 'prompt' && !(type === 'image' && group.type === 'group')) continue;
            if(target.type === 'loop' && !(type === 'image' ? target.imageInput : target.showPrompt)) continue;
            const key = JSON.stringify([id, link.to]);
            if(linked.has(key)) continue;
            linked.add(key);
            members.push({...link, id:`legacy-member-${members.length + 1}-${link.id || ''}`, from:id});
        }
    }
    return members;
}

function legacyCanvasOutputChildren(nodes, connections, normalizeUrl){
    const outputs = new Map();
    const usedChildren = new Set();
    for(const node of nodes){
        if(node.type === 'output' && Array.isArray(node.images)){
            const urls = node.images.map(item => typeof item === 'string' ? item : item?.url).filter(Boolean);
            outputs.set(node.id, new Set(urls.map(normalizeUrl)));
        }
    }
    for(const connection of connections){
        usedChildren.add(connection?.from);
        usedChildren.add(connection?.to);
    }
    for(const node of nodes){
        if(node.type === 'output' || !Array.isArray(node.items)) continue;
        for(const id of node.items) usedChildren.add(id);
    }
    const duplicates = new Set();
    const detached = new Set();
    for(const node of nodes){
        const outputUrls = outputs.get(node.platformOwnerId);
        if(node.type !== 'image' || !node.url || !outputUrls) continue;
        // 旧版从 output.images 渲染结果。独立引用和未同步到输出列表的内容要保留。
        if(usedChildren.has(node.id) || !outputUrls.has(normalizeUrl(node.url))) detached.add(node.id);
        else duplicates.add(node.id);
    }
    return {duplicates, detached};
}

function legacyCanvasWorkflow(source, filename){
    const sourceNodes = source.nodes.filter(node => node?.id);
    const sourceConnections = source.connections || [];
    const normalizeUrl = value => legacyCanvasLocalUrl(value) || value;
    const supported = sourceNodes.filter(node => LEGACY_CANVAS_NODE_TYPES.has(node.type));
    const supportedIds = new Set(supported.map(node => node.id));
    const supportedConnections = sourceConnections.filter(link => supportedIds.has(link?.from) && supportedIds.has(link?.to));
    const {duplicates, detached} = legacyCanvasOutputChildren(supported, supportedConnections, normalizeUrl);
    const nodes = supported.filter(node => !duplicates.has(node.id));
    const nodesById = new Map(nodes.map(node => [node.id, node]));
    const connections = supportedConnections;
    connections.push(...legacyCanvasGroupLinks(nodesById, connections));
    const visibleUrls = new Set();
    for(const node of nodes){
        const urls = node.type === 'image' ? [node.url] : node.type === 'output' ? (node.images || []) : [];
        for(const item of urls){
            const url = typeof item === 'string' ? item : item?.url;
            if(url) visibleUrls.add(normalizeUrl(url));
        }
    }
    const resources = new Map();
    for(const node of sourceNodes.filter(node => !supportedIds.has(node.id))){
        for(const value of legacyCanvasStrings(node)){
            const local = legacyCanvasLocalUrl(value);
            const url = local || value.trim();
            const kind = legacyCanvasResourceKind(url);
            const remoteMedia = kind && /^(https?:\/\/\S+$|data:)/i.test(url);
            if((local || remoteMedia) && !visibleUrls.has(url)){
                resources.set(url, {url, kind:kind || 'file'});
            }
        }
    }
    // 现有打包接口从节点取资源引用，连线里的本地文件也要随包保存。
    for(const value of legacyCanvasStrings(sourceConnections)){
        const url = legacyCanvasLocalUrl(value);
        if(url && !visibleUrls.has(url) && !resources.has(url)){
            resources.set(url, {url, kind:legacyCanvasResourceKind(url) || 'file'});
        }
    }
    const workflowNodes = mapLegacyCanvasValues(nodes, normalizeUrl);
    if(duplicates.size || detached.size){
        const right = workflowNodes.reduce((edge, node) => Math.max(edge, (Number(node.x) || 0) + (Number(node.w) || 460)), 0);
        const top = Math.min(...workflowNodes.map(node => Number(node.y) || 0));
        let y = top;
        for(const node of workflowNodes){
            if(node.type === 'output'){
                if(Array.isArray(node.items)) node.items = node.items.filter(id => !duplicates.has(id) && !detached.has(id));
                if(Array.isArray(node.platformMedia)){
                    node.platformMedia = node.platformMedia.filter(record => !duplicates.has(record?.id) && !detached.has(record?.id));
                }
            } else if(detached.has(node.id)){
                delete node.platformOwnerId;
                delete node.platformMediaKey;
                node.x = right + 40;
                node.y = y;
                y += (Number(node.h) || 320) + 28;
            }
        }
    }
    for(const node of workflowNodes){
        if((node.type === 'group' || node.type === 'promptGroup') && Array.isArray(node.items)){
            node.items = node.items.filter(id => nodesById.has(id));
        }
    }
    if(resources.size){
        const sourceIds = new Set(sourceNodes.map(node => node.id));
        let id = 'legacy-resources';
        while(sourceIds.has(id)) id += '-output';
        const origin = nodes[0] || sourceNodes[0];
        const x = nodes.reduce((right, node) => Math.max(right, (Number(node.x) || 0) + (Number(node.w) || 320) + 40), Number(origin?.x) || 0);
        const y = Number(origin?.y) || 0;
        workflowNodes.push({id, type:'output', x, y, images:[...resources.values()]});
    }
    if(!workflowNodes.length){
        throw new Error(L('这个画布没有旧版可导入的节点或资源','This canvas has no nodes or assets the legacy version can import'));
    }
    return {nodes:workflowNodes, connections:mapLegacyCanvasValues(connections, normalizeUrl), include_resources:true, filename};
}

async function requestLegacyCanvasPackage(id, filename, signal){
    const response = await fetch(`/api/canvases/${encodeURIComponent(id)}`, {signal});
    const data = await response.json();
    if(!response.ok || !Array.isArray(data.canvas?.nodes)){
        throw new Error(data.detail || L('读取画布失败','Could not load the canvas'));
    }
    const workflow = legacyCanvasWorkflow(data.canvas, filename);
    return fetch('/api/canvas-workflows/export?progress=1', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(workflow), signal
    });
}

function canvasExportHost(){
    try {
        const host = window.top;
        if(host.__SHIYIN_REVEAL_CANVAS_EXPORT__ && typeof host.__TAURI__?.core?.invoke === 'function') return host;
    } catch(error) {}
    return null;
}

async function revealCanvasExport(path){
    const modal = canvasPackageProgressEl;
    try {
        const host = canvasExportHost();
        if(!host) throw new Error(L('桌面文件定位不可用','Desktop file location is unavailable'));
        await host.__TAURI__.core.invoke('reveal_canvas_export', {path});
    } catch(error){
        if(modal === canvasPackageProgressEl){
            modal.querySelector('.ws-package-progress-message').textContent =
                L('打开导出路径失败','Could not open the export location') + ' · ' + (error.message || error);
        }
    }
}

function downloadCanvasPackage(url, name){
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.dataset.quickSaveBypass = '1';
    document.body.appendChild(link);
    try { link.click(); }
    finally { link.remove(); }
}

function saveCanvasPackageNatively(url, name){
    let reportsResult = false;
    try { reportsResult = window.top.__SHIYIN_NATIVE_DOWNLOAD_RESULT__ === true; } catch(error) {}
    if(!reportsResult){
        downloadCanvasPackage(url, name);
        return {handled:true, mode:'download'};
    }
    return new Promise((resolve, reject) => {
        function cleanup(){
            clearTimeout(timer);
            window.removeEventListener('message', receive);
        }
        function receive(event){
            const data = event.data;
            if(event.origin !== location.origin || event.source !== window.top
                || data?.type !== 'desktop.download.finished' || data.url !== url) return;
            cleanup();
            if(data.cancelled || data.success) resolve({handled:true, cancelled:data.cancelled, mode:'manual', path:data.path});
            else reject(new Error(L('写入工程包失败，请检查目标位置后重试','Writing the project package failed. Check the destination and try again')));
        }
        const timer = setTimeout(() => {
            cleanup();
            reject(new Error(L('等待保存结果超时，请检查系统保存窗口','Timed out waiting for the system save dialog')));
        }, 600000);
        window.addEventListener('message', receive);
        try { downloadCanvasPackage(url, name); }
        catch(error){ cleanup(); reject(error); }
    });
}

function waitForCanvasPackageSave(save){
    const button = canvasPackageProgressEl.querySelector('.ws-package-progress-save');
    return new Promise(resolve => {
        const finish = result => {
            cancelCanvasPackageSavePrompt = null;
            button.onclick = null;
            resolve(result);
        };
        cancelCanvasPackageSavePrompt = () => finish({handled:true, cancelled:true});
        button.onclick = () => {
            updateCanvasPackageProgress(95, L('正在保存工程包...','Saving project package...'));
            try { finish(save()); }
            catch(error) { finish(Promise.reject(error)); }
        };
        updateCanvasPackageProgress(95, L('工程包已生成，请选择保存位置','Package ready. Choose where to save it'), 'ready');
        button.focus();
    });
}

function setCanvasExportDetail(text){
    const detail = canvasPackageProgressEl?.querySelector('.ws-package-progress-detail');
    if(!detail) return;
    detail.textContent = text;
    detail.hidden = !text;
}

function canvasExportBytes(bytes){
    const mib = bytes / (1024 * 1024);
    return mib >= 1 ? `${mib.toFixed(1)} MiB` : `${Math.round(bytes / 1024)} KiB`;
}

function showCanvasExportStage(event){
    if(event.stage === 'scan'){
        updateCanvasPackageProgress(null, L('正在扫描画布引用的本地资源…','Scanning local assets referenced by the canvas…'));
    } else if(event.stage === 'pack'){
        const fraction = event.size ? Math.min(1, event.written / event.size) : 0;
        updateCanvasPackageProgress(5 + 65 * (event.current - 1 + fraction) / event.total,
            L(`正在打包资源 ${event.current} / ${event.total}`, `Packing asset ${event.current} / ${event.total}`));
        const skipped = event.skipped ? L(` · 已跳过 ${event.skipped} 项`, ` · ${event.skipped} skipped`) : '';
        setCanvasExportDetail(`${event.file} · ${canvasExportBytes(event.written)} / ${canvasExportBytes(event.size)}${skipped}`);
    } else if(event.stage === 'finalize'){
        updateCanvasPackageProgress(70, L('正在写入清单并完成 ZIP…','Writing the manifest and finalizing the ZIP…'));
        setCanvasExportDetail(L(`已打包 ${event.packed} 项资源 · 跳过 ${event.skipped} 项`,
            `${event.packed} assets packed · ${event.skipped} skipped`));
    }
}

async function readCanvasExport(response, signal){
    const type = response.headers.get('content-type') || '';
    const streaming = type.includes('application/vnd.shiyin.canvas-export');
    if(!streaming && !type.includes('application/zip')){
        throw new Error(L('服务器未返回有效的 ZIP 工程包','The server did not return a ZIP project package'));
    }
    if(!response.body) throw new Error(L('导出数据为空','The export response is empty'));

    const reader = response.body.getReader();
    const decode = new TextDecoder();
    const chunks = [];
    let header = '';
    let receiving = !streaming;
    let total = receiving ? Number(response.headers.get('content-length')) || 0 : 0;
    let received = 0;
    try {
        while(true){
            signal.throwIfAborted();
            const {done, value} = await reader.read();
            if(done) break;
            let chunk = value;
            // 进度帧以换行分隔，收到长度声明后，剩余字节直接写入 ZIP。
            while(!receiving && chunk.length){
                const newline = chunk.indexOf(10);
                if(newline === -1){
                    header += decode.decode(chunk, {stream:true});
                    if(header.length > 16384) throw new Error(L('导出进度格式无效','Invalid export progress response'));
                    break;
                }
                const event = JSON.parse(header + decode.decode(chunk.subarray(0, newline)));
                header = '';
                chunk = chunk.subarray(newline + 1);
                if(event.stage === 'error') throw new Error(event.detail);
                if(event.stage === 'download'){
                    total = event.size;
                    if(!Number.isSafeInteger(total) || total <= 0) throw new Error(L('工程包大小无效','Invalid package size'));
                    receiving = true;
                    updateCanvasPackageProgress(72, L('正在接收工程包…','Receiving the project package…'));
                    setCanvasExportDetail(`0 KiB / ${canvasExportBytes(total)}`);
                } else {
                    showCanvasExportStage(event);
                }
            }
            if(receiving && chunk.length){
                chunks.push(chunk);
                received += chunk.length;
                if(streaming && received > total) throw new Error(L('工程包大小不匹配','The package size does not match'));
                updateCanvasPackageProgress(total ? 72 + 20 * received / total : null,
                    L('正在接收工程包…','Receiving the project package…'));
                setCanvasExportDetail(total
                    ? `${canvasExportBytes(received)} / ${canvasExportBytes(total)}`
                    : canvasExportBytes(received));
            }
        }
        if(!received || (streaming && received !== total)){
            throw new Error(L('工程包接收中断，请重新导出','The package download was interrupted. Export again to retry'));
        }
        return new Blob(chunks, {type:'application/zip'});
    } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
    }
}

/* ===== Export canvas package ===== */
async function exportCanvas(id, {legacy = false} = {}){
    if(canvasPackageImporting) return;
    const c = canvases.find(x => x.id === id);
    const suffix = legacy ? L('旧版兼容资源包','Legacy-compatible package') : '工程包';
    const filename = `${safeExportBase(c?.title || 'canvas')}-${suffix}.zip`;
    canvasPackageImporting = true;
    const controller = new AbortController();
    canvasPackageExportController = controller;
    openCanvasPackageProgress({name:filename}, true);
    updateCanvasPackageProgress(null, L('正在读取画布…','Reading the canvas…'));
    const started = performance.now();
    const elapsed = canvasPackageProgressEl.querySelector('.ws-package-progress-elapsed');
    const updateElapsed = () => {
        const seconds = Math.floor((performance.now() - started) / 1000);
        const time = new Intl.NumberFormat(L('zh-CN','en'), {style:'unit', unit:'second'}).format(seconds);
        elapsed.textContent = L(`已用时 ${time}`, `Elapsed ${time}`);
    };
    updateElapsed();
    const timer = setInterval(updateElapsed, 1000);
    let objectUrl = '';
    try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(300000)]);
        const response = legacy ? await requestLegacyCanvasPackage(id, filename, signal)
            : await fetch(`/api/canvases/${encodeURIComponent(id)}/export-package?progress=1&name=${encodeURIComponent(filename)}`, {signal});
        if(!response.ok){
            const error = await response.json().catch(() => ({}));
            throw new Error(error.detail || `HTTP ${response.status}`);
        }
        const blob = await readCanvasExport(response, signal);
        signal.throwIfAborted();
        setCanvasExportDetail(`ZIP · ${canvasExportBytes(blob.size)}`);
        const quickSave = window.ShiyinQuickSave;
        await quickSave?.ready;
        signal.throwIfAborted();
        canvasPackageExportController = null;
        let saved;
        if(quickSave?.isDesktop() && !quickSave.isSilent()){
            objectUrl = URL.createObjectURL(blob);
            // 原菜单点击可能已过期，使用保存按钮直接打开宿主的原生文件保存窗口。
            saved = await waitForCanvasPackageSave(() => saveCanvasPackageNatively(objectUrl, filename));
        } else if(quickSave?.isSilent()){
            updateCanvasPackageProgress(95, L('正在保存工程包...','Saving project package...'));
            saved = {...await quickSave.save({blob, name:filename}), mode:'silent'};
        } else {
            updateCanvasPackageProgress(95, L('工程包已生成，正在保存...','Package ready. Saving...'));
            saved = await quickSave?.saveAll([{blob, name:filename}]);
        }
        if(saved?.handled){
            if(saved.cancelled){
                updateCanvasPackageProgress(0, L('已取消保存工程包','Saving the project package was cancelled'), 'error');
            } else if(saved.mode === 'download'){
                updateCanvasPackageProgress(100, L('请在系统保存窗口中完成保存','Complete the download in the system save dialog'), 'success');
            } else {
                const message = saved.mode === 'silent'
                    ? L('工程包已保存到快捷保存目录','Package saved to quick-save directory')
                    : L('工程包已保存','Project package saved');
                updateCanvasPackageProgress(100, message, 'success', saved.path);
            }
            return;
        }
        objectUrl = URL.createObjectURL(blob);
        downloadCanvasPackage(objectUrl, filename);
        updateCanvasPackageProgress(100, L('工程包已生成，请在保存窗口或浏览器下载列表中查看','Package ready. Check the save dialog or browser downloads'), 'success');
    } catch(e){
        if(!controller.signal.aborted){
            console.error(e);
            updateCanvasPackageProgress(0, `${L('导出失败：','Export failed: ')}${e.message || e}`, 'error');
        }
    } finally {
        clearInterval(timer);
        canvasPackageExportController = null;
        canvasPackageImporting = false;
        if(controller.signal.aborted){
            closeCanvasPackageProgress();
            setStatus(L('已取消导出工程包','Project package export cancelled'));
        }
        // WebView 下载异步读取 Blob，不能在 click 后立即释放。
        if(objectUrl) setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    }
}

/* ===== Export canvas package (built by the backend) ===== */
function safeExportBase(name, fallback = 'canvas'){
    return String(name || fallback).replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 60) || fallback;
}

async function exportCanvasWithResources(id){
    return exportCanvas(id);
}

/* ===== Cut / paste a canvas across projects ===== */
function cutCanvas(id){
    clipboardCanvasId = id;
    setStatus(L('已剪切，切换到目标项目后点“粘贴到此项目”','Cut — open another project, then Paste'));
    renderBoard();
}
function updatePasteBtn(){
    if(!pasteCanvasBtn) return;
    const show = !!clipboardCanvasId && canvases.some(x => x.id === clipboardCanvasId);
    pasteCanvasBtn.style.display = show ? 'inline-flex' : 'none';
}
async function pasteCanvas(){
    if(!clipboardCanvasId) return;
    const c = canvases.find(x => x.id === clipboardCanvasId);
    const targetPid = currentProjectId;
    clipboardCanvasId = null;
    if(!c){ updatePasteBtn(); renderBoard(); return; }
    if((c.project || 'default') === targetPid){ renderBoard(); setStatus(L('已在当前项目','Already in this project')); return; }
    await moveCanvasToProject(c.id, targetPid);
}

function startCardRename(canvasId){
    const card = boardWorld.querySelector(`.ws-card[data-canvas-id="${CSS.escape(canvasId)}"]`);
    const c = canvases.find(x => x.id === canvasId);
    if(!card || !c) return;
    const titleEl = card.querySelector('.ws-card-title');
    if(!titleEl || titleEl.querySelector('input')) return;
    const input = document.createElement('input');
    input.type = 'text'; input.maxLength = 80; input.value = c.title || '';
    input.className = 'ws-card-title-input';
    titleEl.innerHTML = ''; titleEl.appendChild(input);
    input.onmousedown = e => e.stopPropagation();
    input.onclick = e => e.stopPropagation();
    input.focus(); input.select();
    let done = false;
    const finish = commit => {
        if(done) return; done = true;
        const v = input.value.trim();
        if(commit && v && v !== c.title) setCanvasTitle(canvasId, v);
        else renderBoard();
    };
    input.onblur = () => finish(true);
    input.onkeydown = e => {
        e.stopPropagation();
        if(e.key === 'Enter'){ e.preventDefault(); finish(true); }
        if(e.key === 'Escape'){ e.preventDefault(); finish(false); }
    };
}

async function setCanvasTitle(id, title){
    const c = canvases.find(x => x.id === id);
    if(c) c.title = title;
    renderBoard();
    await persistMeta(id, { title });
}

async function moveCanvasToProject(id, projectId){
    const c = canvases.find(x => x.id === id);
    if(c) c.project = projectId;
    renderBoard();
    renderProjects();
    setStatus(L('已移动','Moved'));
    await persistMeta(id, { project: projectId });
}

/* ===== Card meta persist (POST /meta) ===== */
function persistMeta(id, patch){
    boardWriteVersion++;
    const job = (pendingMeta.get(id) || Promise.resolve()).then(async () => {
        try {
            const res = await fetch(`/api/canvases/${encodeURIComponent(id)}/meta`, {
                method: 'POST',
                signal: AbortSignal.timeout(15000),
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(patch)
            });
            if(!res.ok) throw new Error('meta save failed');
            const {canvas} = await res.json();
            const record = canvases.find(c => c.id === id);
            if(record && canvas && pendingMeta.get(id) === job){
                for(const key of Object.keys(patch)){
                    if(record[key] === patch[key] && key in canvas) record[key] = canvas[key];
                }
            }
            return true;
        } catch(e){
            console.error(e);
            setStatus(L('保存失败','Save failed'));
            return false;
        } finally {
            if(pendingMeta.get(id) === job) pendingMeta.delete(id);
        }
    });
    pendingMeta.set(id, job);
    return job;
}

/* ===== Delete canvas (soft -> trash, with confirm) ===== */
function deleteCanvas(id){
    return deleteBoardCanvases([id]);
}

async function deleteBoardCanvases(ids){
    if(deletingCanvases) return;
    deletingCanvases = true;
    boardWriteVersion++;
    setBoardSelection(selection);
    const results = await Promise.allSettled(ids.map(async id => {
        await pendingMeta.get(id);
        const res = await fetch(`/api/canvases/${encodeURIComponent(id)}`, {method:'DELETE', signal:AbortSignal.timeout(15000)});
        if(!res.ok) throw new Error('delete failed');
        invalidateCanvasSession(id);
        return id;
    }));
    const deleted = new Set(results.filter(result => result.status === 'fulfilled').map(result => result.value));
    results.forEach(result => { if(result.status === 'rejected') console.error(result.reason); });
    canvases = canvases.filter(c => !deleted.has(c.id));
    deletingCanvases = false;
    renderBoard();
    renderProjects();
    refreshTrashCount();
    const failed = ids.length - deleted.size;
    if(failed){
        setStatus(L(`已移入回收站 ${deleted.size} 个，失败 ${failed} 个`, `Moved ${deleted.size} to trash, ${failed} failed`));
        handleCanvasListSync({type:'sync.reconnected'});
    }
    else setStatus(L(`已移入回收站 ${deleted.size} 个画布`, `Moved ${deleted.size} canvases to trash`));
}

function confirmSelectionDelete(){
    if(deletingCanvases || !selection.size || boardDeleteDialog.open) return;
    const ids = [...selection];
    const count = ids.length;
    document.getElementById('boardDeleteTitle').textContent = L(`将选中的 ${count} 个画布移入回收站？`, `Move ${count} selected canvases to trash?`);
    boardDeleteDialog.returnValue = '';
    boardDeleteDialog.addEventListener('close', () => {
        if(boardDeleteDialog.returnValue === 'delete') void deleteBoardCanvases(ids);
    }, {once:true});
    boardDeleteDialog.showModal();
}

/* ===== Trash / recycle bin ===== */
async function refreshTrashCount(){
    try {
        const res = await fetch('/api/canvases/trash');
        if(!res.ok) return;
        const data = await res.json();
        deletedCanvases = data.canvases || [];
        const n = deletedCanvases.length;
        trashBadge.textContent = String(n);
        trashBadge.classList.toggle('visible', n > 0);
    } catch(e){}
}
async function openTrashView(){
    trashEntryBtn.classList.add('active');
    trashPanel.classList.add('active');
    closeCardMenu(); closeCreateCard();
    await loadTrash();
}
function closeTrashView(){
    trashEntryBtn.classList.remove('active');
    trashPanel.classList.remove('active');
}
async function loadTrash(){
    try {
        const res = await fetch('/api/canvases/trash');
        if(!res.ok) throw new Error('trash load failed');
        const data = await res.json();
        deletedCanvases = data.canvases || [];
        renderTrash();
        const n = deletedCanvases.length;
        trashBadge.textContent = String(n);
        trashBadge.classList.toggle('visible', n > 0);
    } catch(e){ console.error(e); setStatus(L('加载回收站失败','Load trash failed')); }
}
function renderTrash(){
    trashListEl.innerHTML = '';
    if(!deletedCanvases.length){
        const empty = document.createElement('div');
        empty.className = 'ws-trash-empty';
        empty.textContent = L('回收站为空','Trash is empty');
        trashListEl.appendChild(empty);
        return;
    }
    deletedCanvases.forEach(c => {
        const projName = (projects.find(p => p.id === (c.project || 'default')) || {}).name || L('默认项目','Default');
        const card = document.createElement('div');
        card.className = 'ws-trash-card';
        card.dataset.canvasId = c.id;
        card.innerHTML = `
            <div class="ws-card-top">
                <span class="ws-card-icon">${renderCanvasIcon(c.icon, 17)}</span>
                <span class="ws-card-kind">${L('画布','Canvas')}</span>
            </div>
            <div class="ws-card-title">${escapeHtml(c.title)}</div>
            <div class="ws-card-meta"><span class="ws-card-nodes">${escapeHtml(projName)}</span><span class="ws-card-meta-dot"></span><span class="ws-card-time">${formatCanvasTime(c.deleted_at)}</span></div>
            <div class="ws-card-actions">
                <button class="ws-trash-act restore" type="button"><i data-lucide="rotate-ccw" class="w-3.5 h-3.5"></i><span>${L('恢复','Restore')}</span></button>
                <button class="ws-trash-act purge" type="button"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i><span>${L('彻底删除','Delete')}</span></button>
            </div>
            <div class="ws-trash-confirm">
                <div class="ws-trash-confirm-title">${L('彻底删除？不可恢复','Delete permanently?')}</div>
                <div class="ws-trash-confirm-actions">
                    <button class="ws-trash-confirm-yes" type="button">${L('删除','Delete')}</button>
                    <button class="ws-trash-confirm-no" type="button">${L('取消','Cancel')}</button>
                </div>
            </div>`;
        card.querySelector('.ws-trash-act.restore').onclick = () => restoreCanvas(c.id);
        card.querySelector('.ws-trash-act.purge').onclick = () => card.classList.add('confirming');
        card.querySelector('.ws-trash-confirm-yes').onclick = () => purgeCanvas(c.id);
        card.querySelector('.ws-trash-confirm-no').onclick = () => card.classList.remove('confirming');
        trashListEl.appendChild(card);
    });
    refreshIcons();
}
async function restoreCanvas(id){
    try {
        const res = await fetch(`/api/canvases/${encodeURIComponent(id)}/restore`, { method: 'POST' });
        if(!res.ok) throw new Error('restore failed');
        deletedCanvases = deletedCanvases.filter(c => c.id !== id);
        await loadAll();           // restored canvas returns to its stored project
        renderTrash();
        setStatus(L('已恢复','Restored'));
    } catch(e){ console.error(e); setStatus(L('恢复失败','Restore failed')); }
}
async function purgeCanvas(id){
    try {
        const res = await fetch(`/api/canvases/${encodeURIComponent(id)}/purge`, { method: 'DELETE' });
        if(!res.ok) throw new Error('purge failed');
        invalidateCanvasSession(id);
        deletedCanvases = deletedCanvases.filter(c => c.id !== id);
        renderTrash();
        const n = deletedCanvases.length;
        trashBadge.textContent = String(n);
        trashBadge.classList.toggle('visible', n > 0);
        setStatus(L('已彻底删除','Deleted'));
    } catch(e){ console.error(e); setStatus(L('删除失败','Delete failed')); }
}

/* ===== Event bindings ===== */
board.addEventListener('mousedown', onBoardPanStart, true);
board.addEventListener('mousedown', onBoardGestureStart);
board.addEventListener('click', suppressBoardPanClick, true);
board.addEventListener('auxclick', suppressBoardPanClick, true);
board.addEventListener('click', onBoardClick);
document.addEventListener('mousemove', onBoardPanMove);
document.addEventListener('mousemove', onBoardGestureMove);
document.addEventListener('mouseup', onBoardPanEnd);
document.addEventListener('mouseup', e => { if(e.button === 0) finishBoardGesture(); });
window.addEventListener('blur', () => { onBoardPanEnd(); finishBoardGesture(true); });
window.addEventListener('storage', e => { if(e.key && e.key === boardGroupKey()) renderBoard(); });
board.addEventListener('wheel', onBoardWheel, { passive: false });
board.addEventListener('dblclick', e => {
    if(e.button !== 0 || e.ctrlKey || e.shiftKey || panClickPending || boardClickPending) return;
    if(e.target.closest('.ws-card,.ws-board-selection,button')) return;
    openCreateCard(screenToWorld(e.clientX, e.clientY));
});

newCanvasBtn.addEventListener('click', () => openCreateCard(boardCenterWorld()));
importCanvasPackageBtn?.addEventListener('click', () => importCanvasPackageInput?.click());
emptyImportCanvasPackageBtn?.addEventListener('click', e => { e.stopPropagation(); importCanvasPackageInput?.click(); });
importCanvasPackageInput?.addEventListener('change', event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if(file) importCanvasPackage(file);
});
arrangeCanvasesBtn?.addEventListener('click', () => arrangeCanvasesInProject());
selectionButtons.arrange.addEventListener('click', () => arrangeCanvasesInProject(true));
selectionButtons.group.addEventListener('click', () => changeBoardGroups(true));
selectionButtons.ungroup.addEventListener('click', () => changeBoardGroups(false));
selectionButtons.delete.addEventListener('click', confirmSelectionDelete);
emptyCreateCanvasBtn?.addEventListener('mousedown', e => e.stopPropagation());
emptyCreateCanvasBtn?.addEventListener('click', e => {
    e.stopPropagation();
    openCreateCard(boardCenterWorld());
});
boardRefreshBtn.addEventListener('click', loadAll);
boardResetViewBtn.addEventListener('click', resetView);
pasteCanvasBtn?.addEventListener('click', pasteCanvas);

newProjectBtn.addEventListener('click', openNewProject);
newProjectConfirm.addEventListener('click', createProject);
newProjectCancel.addEventListener('click', closeNewProject);
newProjectInput.addEventListener('keydown', e => {
    if(e.key === 'Enter'){ e.preventDefault(); createProject(); }
    if(e.key === 'Escape'){ e.preventDefault(); closeNewProject(); }
});

trashEntryBtn.addEventListener('click', () => {
    if(trashPanel.classList.contains('active')) closeTrashView();
    else openTrashView();
});
trashCloseBtn.addEventListener('click', closeTrashView);

// close card menu when clicking outside
document.addEventListener('mousedown', e => {
    if(document.querySelector('.ws-card-pop') && !e.target.closest('.ws-card-pop') && !e.target.closest('.ws-card-menu')){
        closeCardMenu();
    }
    if(document.querySelector('.ws-card.confirming-delete') && !e.target.closest('.ws-card.confirming-delete')){
        boardWorld.querySelectorAll('.ws-card.confirming-delete').forEach(el => el.classList.remove('confirming-delete'));
    }
});

document.addEventListener('keydown', e => {
    if(boardDeleteDialog.open) return;
    if(e.key === 'Delete' && !e.repeat && !e.defaultPrevented && selection.size
        && !createCardEl && !canvasPackageProgressEl && !trashPanel.classList.contains('active')
        && !e.target.closest('input,textarea,select,[contenteditable]')){
        e.preventDefault();
        confirmSelectionDelete();
        return;
    }
    if((e.key === 'Enter' || e.key === ' ') && e.target.matches('.ws-card-title[role="button"]')){
        e.preventDefault();
        if(!e.repeat) onBoardClick(e);
        return;
    }
    if(e.key !== 'Escape') return;
    if(canvasPackageProgressEl){
        e.preventDefault();
        canvasPackageProgressEl.querySelector('.ws-package-progress-close:not([hidden])')?.click();
        return;
    }
    closeCardMenu();
    closeCreateCard();
    finishBoardGesture(true);
    setBoardSelection([]);
    boardWorld.querySelectorAll('.ws-card.confirming-delete').forEach(el => el.classList.remove('confirming-delete'));
    if(trashPanel.classList.contains('active')) closeTrashView();
});

// language switch from parent (index.html) via postMessage
window.addEventListener('message', event => {
    if(event.origin && event.origin !== location.origin) return;
    if(event.data?.type === 'canvas-session-manager'){
        if(event.data.project){
            currentProjectId = event.data.project;
            rememberProjectId(currentProjectId);
        }
        void loadAll({preserveViewport:true});
        if(event.data.sharedAction) window.CanvasListSharing?.applyAction(event.data.sharedAction);
    }
    handleCanvasListSync(event.data);
    if(event.data?.type === 'studio-lang'){
        // 切换工作台都会下发当前语言；语言未变时不重建看板，也不写回偏好。
        const previousLang = window.StudioI18n?.applied?.();
        if(event.data.lang && window.StudioI18n) StudioI18n.set(event.data.lang, {sync:false});
        if(previousLang && window.StudioI18n?.applied?.() === previousLang) return;
        window.StudioI18n?.apply?.();
        updateBoardGestureHint();
        renderProjects();
        renderBoard();
        window.CanvasListSharing?.relocalize();
        if(trashPanel.classList.contains('active')) renderTrash();
        refreshIcons();
    }
});

let canvasListSyncTimer = null;
let canvasListSyncDeferred = false;
function canvasListRouteHidden(){
    // 编辑器或其他工作台在前台时列表只是透明隐藏；保存广播先记脏，回到列表再刷新一次。
    try { return window.frameElement?.dataset?.routeActive === '0'; } catch(e) { return false; }
}
window.addEventListener('message', event => {
    if(event.origin && event.origin !== location.origin) return;
    if(event.data?.type === 'studio-route-active' && event.data.active) window.CanvasListSharing?.onRouteActive();
    if(event.data?.type === 'canvas-quick-search'){ window.CanvasListSharing?.focusSearch(); return; }
    if(event.data?.type !== 'studio-route-active' || !event.data.active || !canvasListSyncDeferred) return;
    canvasListSyncDeferred = false;
    handleCanvasListSync({type:'sync.reconnected'});
});
function handleCanvasListSync(message){
    if(message?.type === 'entity.changed' && ['shared-project','shared-work'].includes(message.topic)){
        window.CanvasListSharing?.onRealtime(message);
        return;
    }
    if(message?.type !== 'sync.reconnected' && !(message?.type === 'entity.changed' && ['canvas','project'].includes(message.topic))) return;
    if(canvasListRouteHidden()){
        canvasListSyncDeferred = true;
        clearTimeout(canvasListSyncTimer);
        return;
    }
    clearTimeout(canvasListSyncTimer);
    canvasListSyncTimer = setTimeout(() => loadAll({preserveViewport:true}), 250);
}
window.addEventListener('canvas-realtime-message', event => handleCanvasListSync(event.detail));
window.addEventListener('focus', () => handleCanvasListSync({type:'sync.reconnected'}));
document.addEventListener('visibilitychange', () => {
    if(document.hidden){ onBoardPanEnd(); finishBoardGesture(true); }
    if(!document.hidden) handleCanvasListSync({type:'sync.reconnected'});
});

/* ===== Locate a canvas (used by search) ===== */
function locateCanvas(id, {open = false} = {}){
    const canvas = canvases.find(c => c.id === id);
    if(!canvas) return false;
    closeTrashView();
    const projectId = canvas.project || 'default';
    if(projectId !== currentProjectId || renderedProjectId !== currentProjectId){
        currentProjectId = projectId;
        rememberProjectId(projectId);
        renderProjects();
        renderBoard();
    } else {
        renderProjects();
    }
    const card = boardCards.get(id);
    if(card){
        const centerX = (canvas.board_x ?? 0) + card.offsetWidth / 2;
        const centerY = (canvas.board_y ?? 0) + card.offsetHeight / 2;
        viewport.x = Math.round(board.clientWidth / 2 - centerX * viewport.scale);
        viewport.y = Math.round(board.clientHeight / 2 - centerY * viewport.scale);
        applyViewport();
        setBoardSelection([id]);
        card.classList.remove('flash');
        void card.offsetWidth;
        card.classList.add('flash');
        setTimeout(() => card.classList.remove('flash'), 1800);
    }
    if(open) openCanvas(canvas);
    return true;
}

/* ===== Boot ===== */
window.StudioI18n?.apply?.();
updateBoardGestureHint();
applyViewport();
void window.StudioPageState?.ready().then(account => {
    boardGroupAccount = account;
    if(!account) return;
    renderBoardGroups(canvasesInProject(currentProjectId));
    setBoardSelection(selection);
    refreshIcons();
});
window.CanvasListSharing?.init({
    L, escapeHtml, refreshIcons, setStatus, formatTime: formatCanvasTime,
    getCards: () => boardCards, getCanvas: id => canvases.find(c => c.id === id),
    getCurrentProjectId: () => currentProjectId, loadAll, openCanvas, locateCanvas,
    getProjectName: id => (projects.find(p => p.id === id) || {}).name || '',
    isHidden: canvasListRouteHidden,
    onViewChanged: shared => { renderProjects(); if(!shared) updateBoardHeader(); },
});
listPageSession?.watch(()=>({projects,canvases,currentProjectId,viewport:{...viewport}}));
void (async()=>{
    let restored=false;
    const recovery=listPageSession?.restore(saved=>{
        restored=true;
        projects=saved.projects || [];canvases=saved.canvases || [];currentProjectId=saved.currentProjectId || 'default';
        Object.assign(viewport,saved.viewport || {});renderProjects();renderBoard();applyViewport();
    }).catch(error=>console.warn('canvas list recovery failed',error));
    // 缓存恢复与数据请求同时开始；取值时读取恢复状态，保留已恢复的视口。
    await loadAll({preserveViewport:()=>restored});
    await recovery;
    try {
        if(window.parent === window) window.CanvasSessionHost?.prewarm();
        else window.parent.postMessage({type:'canvas-manager-ready'}, location.origin);
    } catch(error) { console.warn('canvas editor prewarm failed', error); }
})();
refreshIcons();
