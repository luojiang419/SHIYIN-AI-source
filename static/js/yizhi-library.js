(() => {
    const API_ROOT = '/api/yizhi-library';
    const PAGE_SIZE = 80;
    const REFRESH_MS = 30_000;
    let panel, timer, pending, activeParent = '', activeCategory = '';
    let routeActive = true, limit = PAGE_SIZE;
    let sources = [], catalogs = new Map(), lastView = '', status = '';
    let filters, filterGallery, filterCategory, filterOrigin, originParent = '';
    const expanded = new Set();
    const find = selector => panel.querySelector(selector);
    const keyFor = (source, collection) => JSON.stringify([source.id, collection.id]);

    async function request(path, signal){
        const response = await fetch(API_ROOT + path, {signal});
        const result = await response.json();
        if(!response.ok) throw new Error(result.detail || '无法读取图库');
        return result;
    }

    async function readCatalogs(signal){
        const {sources} = await request('/sources', signal);
        const replies = await Promise.allSettled(sources.map(source => request('/catalog/' + source.id, signal)));
        return {sources, replies};
    }

    function parentRows(){
        return sources.flatMap(source => (catalogs.get(source.id)?.collections || []).map(collection => {
            const categories = new Map(collection.categories.map(name => [name, 0]));
            for(const item of collection.items){
                const name = item.category || '未分类';
                categories.set(name, (categories.get(name) || 0) + 1);
            }
            return {source, collection, categories, key:keyFor(source, collection)};
        }));
    }

    function paintTree(){
        const rows = parentRows();
        let current = rows.find(row => row.key === activeParent);
        if(!current){
            current = rows.find(row => row.collection.id === 'costume') || rows[0];
            activeParent = current?.key || '';
            activeCategory = '';
            if(current) expanded.add(current.key);
        }
        if(current && activeCategory && !current.categories.has(activeCategory)) activeCategory = '';
        find('[data-yizhi-tree]').innerHTML = sources.map(source => {
            const branches = rows.filter(row => row.source.id === source.id);
            const label = sources.length > 1 ? `<div class="nav-section-title">${escapeHtml(source.name)} · ${escapeHtml(source.ip)}:${source.port}</div>` : '';
            return label + branches.map(({key, collection, categories}) => {
                const safeKey = escapeAttr(key);
                const isCurrent = key === activeParent;
                const open = expanded.has(key);
                return `<div class="tree-branch ${open ? 'expanded' : ''}">
                    <button class="tree-row tree-parent ${isCurrent ? 'contains-active' : ''} ${isCurrent && !activeCategory ? 'active' : ''}" type="button" data-yizhi-parent="${safeKey}" aria-expanded="${open}">
                        <span class="tree-row-icon"><i data-lucide="${open ? 'folder-open' : 'folder'}"></i></span>
                        <span class="tree-row-name">${escapeHtml(collection.name)}</span>
                        <span class="tree-row-count">${collection.items.length}</span>
                    </button>
                    <div class="tree-children">
                        ${[...categories].map(([name,count]) => `<button class="tree-row tree-child ${isCurrent && name === activeCategory ? 'active' : ''}" type="button" data-yizhi-child="${escapeAttr(name)}" data-yizhi-parent-key="${safeKey}">
                            <span class="tree-elbow"></span>
                            <span class="tree-row-icon"><i data-lucide="shirt"></i></span>
                            <span class="tree-row-name">${escapeHtml(name)}</span>
                            <span class="tree-row-count">${count}</span>
                        </button>`).join('') || '<div class="tree-empty">暂无分组</div>'}
                    </div>
                </div>`;
            }).join('');
        }).join('') || '<div class="tree-empty">暂无图库</div>';
        refreshIcons();
        paintItems();
    }

    function paintItems(){
        const rows = parentRows();
        const currentRow = rows.find(row => row.key === activeParent);
        const current = currentRow?.collection;
        const libraryItems = current?.items || [];
        const originOf = item => item.source || currentRow.source.name;
        if(originParent !== activeParent) {
            originParent = activeParent;
            filterOrigin.value = '';
        }
        const origins = new Map();
        for(const item of libraryItems) origins.set(originOf(item),(origins.get(originOf(item)) || 0) + 1);
        window.AssetFilters.options(filterGallery, rows.map(row => ({id:row.key,
            name:sources.length > 1 ? `${row.source.name} · ${row.collection.name}` : row.collection.name,
            count:row.collection.items.length})),activeParent);
        window.AssetFilters.options(filterOrigin,[{id:'',name:'全部',count:libraryItems.length},
            ...[...origins].map(([name,count]) => ({id:name,name,count}))]);
        const originItems = filterOrigin.value ? libraryItems.filter(item => originOf(item) === filterOrigin.value) : libraryItems;
        const categories = new Map([...(currentRow?.categories.keys() || [])].map(name => [name,0]));
        for(const item of originItems){
            const name = item.category || '未分类';
            categories.set(name,(categories.get(name) || 0) + 1);
        }
        window.AssetFilters.options(filterCategory,[{id:'',name:'全部',count:originItems.length},
            ...[...categories].map(([name,count]) => ({id:name,name,count}))],activeCategory);
        const items = filters.filter(originItems.filter(item => !activeCategory || (item.category || '未分类') === activeCategory));
        find('[data-yizhi-heading]').textContent = activeCategory || current?.name || '共享服装素材';
        find('[data-yizhi-count]').textContent = current ? `${items.length} 张图片` : '';
        const message = current ? (filters.active ? '没有符合条件的图片' : '当前分组没有图片')
            : (sources.length ? '暂无可浏览的图库' : '在「设置 → API 设置 → 图库」添加 YIZHI 连接后即可浏览。');
        find('[data-yizhi-items]').innerHTML = items.length
            ? items.slice(0, limit).map((item, index) => `<a class="asset-card yizhi-image" data-yizhi-preview="${index}" href="${escapeAttr(item.imageUrl)}" target="_blank" rel="noopener noreferrer" title="${escapeAttr(item.name)}">
                <div class="asset-thumb"><img src="${escapeAttr(item.thumbnailUrl)}" alt="" loading="lazy" decoding="async"></div>
                <div class="asset-card-body"><div class="asset-card-name">${escapeHtml(item.name)}</div></div>
            </a>`).join('')
            : `<div class="empty-state">${message}</div>`;
        find('[data-yizhi-items]').onclick = event => {
            const card = event.target.closest('[data-yizhi-preview]');
            if(!card || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            openAssetImagePreview(items, Number(card.dataset.yizhiPreview), item => item.imageUrl, card);
        };
        find('[data-yizhi-more]').hidden = items.length <= limit;
    }

    async function refresh(){
        clearTimeout(timer);
        if(!panel || !routeActive || pending) return;
        const controller = new AbortController();
        pending = controller;
        if(!lastView) find('[data-yizhi-status]').textContent = '正在读取图库…';
        try {
            const {sources:nextSources, replies} = await readCatalogs(controller.signal);
            if(controller.signal.aborted) return;
            const errors = [];
            const next = new Map();
            nextSources.forEach((source,index) => {
                const reply = replies[index];
                if(reply.status === 'fulfilled') next.set(source.id, reply.value);
                else {
                    if(catalogs.has(source.id)) next.set(source.id, catalogs.get(source.id));
                    errors.push(source.name + '：' + reply.reason.message);
                }
            });
            sources = nextSources;
            catalogs = next;
            const view = JSON.stringify([sources,[...catalogs]]);
            if(view !== lastView){
                lastView = view;
                paintTree();
            }
            status = errors.join(' · ') || (sources.length ? '上次同步 ' + new Date().toLocaleTimeString('zh-CN') : '');
        } catch(error){
            if(!controller.signal.aborted) status = error.message;
        } finally {
            if(pending === controller){
                pending = null;
                find('[data-yizhi-status]').textContent = status;
                timer = setTimeout(refresh, REFRESH_MS);
            }
        }
    }

    function pause(){
        clearTimeout(timer);
        pending?.abort();
        pending = null;
    }

    function mount(root, filterHost){
        if(panel) return;
        root.classList.add('yizhi-library-root');
        root.innerHTML = `
            <aside class="asset-panel asset-nav">
                <div class="panel-head"><div class="panel-title"><strong>共享服装素材层级</strong><span>从 YIZHI 同步图库与分类</span></div></div>
                <div class="nav-scroll"><div class="nav-tree" data-yizhi-tree></div></div>
            </aside>
            <section class="asset-panel asset-content">
                <div class="content-toolbar">
                    <div class="content-heading"><strong data-yizhi-heading>共享服装素材</strong><span data-yizhi-count></span></div>
                    <span class="yizhi-status" data-yizhi-status role="status"></span>
                </div>
                <div class="content-scroll">
                    <div class="asset-grid" data-yizhi-items></div>
                    <button class="asset-btn yizhi-more" type="button" data-yizhi-more hidden>查看更多</button>
                </div>
            </section>`;
        panel = root;
        function updateFilterResults(){
            limit = PAGE_SIZE;
            find('.content-scroll').scrollTop = 0;
            paintItems();
        }
        filters = window.AssetFilters.create({change:updateFilterResults,reset:() => {
            activeCategory = '';
            filterOrigin.value = '';
            limit = PAGE_SIZE;
            find('.content-scroll').scrollTop = 0;
            paintTree();
        }});
        filterGallery = document.createElement('select');
        filterOrigin = document.createElement('select');
        filterCategory = document.createElement('select');
        filters.setFields([['来源',filterOrigin],['图库',filterGallery],['分类',filterCategory]]);
        filterGallery.onchange = () => {
            activeParent = filterGallery.value;
            activeCategory = '';
            expanded.add(activeParent);
            limit = PAGE_SIZE;
            find('.content-scroll').scrollTop = 0;
            paintTree();
        };
        filterCategory.onchange = () => {
            activeCategory = filterCategory.value;
            limit = PAGE_SIZE;
            find('.content-scroll').scrollTop = 0;
            paintTree();
        };
        filterOrigin.onchange = updateFilterResults;
        filterHost.replaceChildren(filters.element);
        find('[data-yizhi-status]').textContent = status;
        find('[data-yizhi-tree]').onclick = event => {
            const child = event.target.closest('[data-yizhi-child]');
            const parent = event.target.closest('[data-yizhi-parent]');
            if(child){
                activeParent = child.dataset.yizhiParentKey;
                activeCategory = child.dataset.yizhiChild;
            } else if(parent){
                const key = parent.dataset.yizhiParent;
                if(key === activeParent && !activeCategory && expanded.has(key)) expanded.delete(key);
                else expanded.add(key);
                activeParent = key;
                activeCategory = '';
            } else return;
            limit = PAGE_SIZE;
            find('.content-scroll').scrollTop = 0;
            paintTree();
            const target = [...find('[data-yizhi-tree]').querySelectorAll(child ? '[data-yizhi-child]' : '[data-yizhi-parent]')].find(button =>
                child ? button.dataset.yizhiParentKey === activeParent && button.dataset.yizhiChild === activeCategory
                    : button.dataset.yizhiParent === activeParent
            );
            target?.focus({preventScroll:true});
        };
        find('[data-yizhi-more]').onclick = () => {
            limit += PAGE_SIZE;
            paintItems();
        };
        paintTree();
    }

    function unmount(){
        if(!panel) return;
        pause();
        panel.classList.remove('yizhi-library-root');
        filters.element.remove();
        panel = null;
    }

    function setRouteActive(active){
        routeActive = active;
        if(active) void refresh();
        else pause();
    }

    const changes = new BroadcastChannel('studio-api');
    changes.onmessage = event => {
        if(event.data?.type !== 'yizhi-sources-changed') return;
        window.dispatchEvent(new Event('yizhi-sources-changed'));
        pause();
        void refresh();
    };
    window.YizhiLibrary = {mount, unmount, refresh, setRouteActive, readCatalogs, refreshInterval:REFRESH_MS};
})();
