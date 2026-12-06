(() => {
    const STORAGE_KEY = 'asset_manager_yizhi_connections';
    const REFRESH_MS = 30_000;
    const PAGE_SIZE = 80;
    const API_ROOT = '/api/yizhi-library';
    const address = ({ip, port}) => `${ip.includes(':') ? '[' + ip + ']' : ip}:${port}`;

    let {sources = [], active = ''} = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || '{}');
    let panel, reloadTimer, pending, catalog, devices = [];
    let collectionId = '', limit = PAGE_SIZE;
    const source = () => sources.find(entry => address(entry) === active);
    const find = selector => panel.querySelector(selector);

    function saveSources(){
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify({sources, active}));
    }

    function paintSources(){
        find('[data-yizhi-sources]').innerHTML = sources.map(entry => {
            const key = escapeAttr(address(entry));
            return `<button class="yizhi-device" type="button" data-yizhi-source="${key}" aria-pressed="${address(entry) === active}">
                <strong>${escapeHtml(entry.name || 'YIZHI')}</strong><span>${key}</span>
            </button>`;
        }).join('');
        find('[data-yizhi-disconnect]').hidden = !source();
    }

    function paintItems(){
        const collection = catalog?.collections.find(entry => entry.id === collectionId);
        const query = find('[data-yizhi-search]').value.trim().toLowerCase();
        const items = (collection?.items || []).filter(item => item.name.toLowerCase().includes(query));
        find('[data-yizhi-count]').textContent = collection ? `${items.length} 张图片` : '';
        find('[data-yizhi-items]').innerHTML = items.length
            ? items.slice(0, limit).map(item => `<a class="asset-card yizhi-image" href="${escapeAttr(item.imageUrl)}" target="_blank" rel="noopener noreferrer" title="${escapeAttr(item.name)}">
                <div class="asset-thumb"><img src="${escapeAttr(item.thumbnailUrl)}" alt="" loading="lazy" decoding="async"></div>
                <div class="asset-card-body"><div class="asset-card-name">${escapeHtml(item.name)}</div></div>
            </a>`).join('')
            : `<div class="empty-state">${catalog ? (query ? '没有符合条件的图片' : '当前图库没有图片') : '连接 YIZHI 后即可浏览图库'}</div>`;
        find('[data-yizhi-more]').hidden = items.length <= limit;
    }

    function paintCatalog(){
        const select = find('[data-yizhi-collections]');
        const collections = catalog?.collections || [];
        if(!collections.some(entry => entry.id === collectionId)){
            collectionId = collections[0]?.id || '';
            limit = PAGE_SIZE;
        }
        select.innerHTML = collections.map(entry => `<option value="${escapeAttr(entry.id)}">${escapeHtml(entry.name)} (${entry.items.length})</option>`).join('');
        select.value = collectionId;
        select.disabled = !collections.length;
        find('[data-yizhi-search]').disabled = !collections.length;
        paintItems();
    }

    async function requestCatalog({ip, port, code}, signal){
        const response = await fetch(API_ROOT + '/catalog', {
            method:'POST',
            headers:{'Content-Type':'application/json'},
            body:JSON.stringify({ip, port, code}),
            signal
        });
        const result = await response.json();
        if(response.status === 422) throw new Error('请输入有效的 IP、端口和六位连接码');
        if(!response.ok) throw new Error(result.detail || '无法读取图库目录');
        return result;
    }

    async function refresh(){
        clearTimeout(reloadTimer);
        const entry = source();
        if(!panel || !entry || pending) return;
        const controller = new AbortController();
        pending = controller;
        const status = find('[data-yizhi-status]');
        if(!catalog) status.textContent = '正在读取图库目录…';
        try {
            const result = await requestCatalog(entry, controller.signal);
            if(controller.signal.aborted) return;
            if(!catalog || result.revision !== catalog.revision){
                catalog = result;
                paintCatalog();
            }
            status.textContent = '上次同步 ' + new Date().toLocaleTimeString('zh-CN');
        } catch(error){
            if(!controller.signal.aborted) status.textContent = error.message;
        } finally {
            if(pending === controller){
                pending = null;
                reloadTimer = setTimeout(refresh, REFRESH_MS);
            }
        }
    }

    function stopRefresh(){
        clearTimeout(reloadTimer);
        pending?.abort();
        pending = null;
    }

    function selectSource(key, result){
        stopRefresh();
        active = key;
        catalog = result || null;
        collectionId = '';
        limit = PAGE_SIZE;
        saveSources();
        paintSources();
        find('[data-yizhi-search]').value = '';
        find('[data-yizhi-status]').textContent = result
            ? '上次同步 ' + new Date().toLocaleTimeString('zh-CN')
            : '';
        paintCatalog();
        if(result) reloadTimer = setTimeout(refresh, REFRESH_MS);
        else void refresh();
    }

    async function discover(button){
        const list = find('[data-yizhi-devices]');
        button.disabled = true;
        list.textContent = '正在查找局域网设备…';
        try {
            const result = await apiJson(API_ROOT + '/discovery');
            if(!list.isConnected) return;
            devices = result.devices;
            list.innerHTML = devices.map((device, index) =>
                `<button class="yizhi-device" type="button" data-yizhi-device="${index}">
                    <strong>${escapeHtml(device.name)}</strong><span>${escapeHtml(address(device))}</span>
                </button>`
            ).join('') || '未发现 YIZHI 设备，可手动连接。';
        } catch(error){
            list.textContent = error.message;
        } finally {
            button.disabled = false;
        }
    }

    function fillAddress(form, entry){
        form.elements.ip.value = entry.ip;
        form.elements.port.value = entry.port;
        form.elements.code.value = '';
        form.elements.code.focus();
    }

    async function connect(event){
        event.preventDefault();
        const form = event.currentTarget;
        const entry = {
            ip:form.elements.ip.value.trim().replace(/^\[|\]$/g, ''),
            port:Number(form.elements.port.value),
            code:form.elements.code.value
        };
        const submit = form.querySelector('button[type="submit"]');
        const status = form.querySelector('[data-yizhi-form-status]');
        submit.disabled = true;
        status.textContent = '正在连接…';
        try {
            const result = await requestCatalog(entry);
            if(!form.isConnected) return;
            const key = address(entry);
            const matched = devices.find(device => address(device) === key);
            entry.name = result.name || matched?.name || 'YIZHI';
            sources = [...sources.filter(saved => address(saved) !== key), entry];
            selectSource(key, result);
            form.elements.code.value = '';
            status.textContent = '已连接';
        } catch(error){
            status.textContent = error.message;
        } finally {
            submit.disabled = false;
        }
    }

    function mount(root){
        if(panel) return;
        root.classList.add('yizhi-library-root');
        root.innerHTML = `
            <aside class="asset-panel asset-nav">
                <div class="panel-head"><div class="panel-title"><strong>YIZHI 图库连接</strong></div></div>
                <div class="nav-scroll">
                    <div class="nav-group">
                        <div class="nav-group-title">已连接图库</div>
                        <div class="yizhi-devices" data-yizhi-sources></div>
                        <button class="asset-btn" type="button" data-yizhi-disconnect>移除当前连接</button>
                    </div>
                    <div class="nav-group">
                        <div class="nav-group-title">局域网设备</div>
                        <button class="asset-btn" type="button" data-yizhi-scan>发现设备</button>
                        <div class="yizhi-devices" data-yizhi-devices role="status"></div>
                    </div>
                    <form class="nav-group yizhi-form">
                        <div class="nav-group-title">添加图库</div>
                        <label>IP 地址<input name="ip" required placeholder="192.168.1.20" spellcheck="false"></label>
                        <label>端口<input name="port" required type="number" inputmode="numeric" min="1" max="65535" placeholder="5173"></label>
                        <label>六位连接码<input name="code" required type="password" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="off"></label>
                        <button class="asset-btn primary" type="submit">连接图库</button>
                        <div data-yizhi-form-status role="status"></div>
                    </form>
                </div>
            </aside>
            <section class="asset-panel asset-content">
                <div class="content-toolbar">
                    <div class="content-heading"><strong>图库照片</strong><span data-yizhi-status role="status"></span></div>
                    <div class="asset-tools">
                        <select data-yizhi-collections aria-label="图库分类"></select>
                        <label class="asset-search-wrap"><input class="asset-search" data-yizhi-search type="search" aria-label="搜索图片" placeholder="搜索图片"></label>
                        <span data-yizhi-count></span>
                    </div>
                </div>
                <div class="content-scroll">
                    <div class="asset-grid" data-yizhi-items></div>
                    <button class="asset-btn yizhi-more" type="button" data-yizhi-more hidden>查看更多</button>
                </div>
            </section>`;
        panel = root;
        const form = find('.yizhi-form');
        form.addEventListener('submit', connect);
        const scan = find('[data-yizhi-scan]');
        scan.onclick = () => void discover(scan);
        find('[data-yizhi-devices]').onclick = event => {
            const button = event.target.closest('[data-yizhi-device]');
            if(button) fillAddress(form, devices[Number(button.dataset.yizhiDevice)]);
        };
        find('[data-yizhi-sources]').onclick = event => {
            const button = event.target.closest('[data-yizhi-source]');
            if(button){
                const key = button.dataset.yizhiSource;
                if(key !== active) selectSource(key);
                fillAddress(form, source());
            }
        };
        find('[data-yizhi-disconnect]').onclick = () => {
            sources = sources.filter(entry => address(entry) !== active);
            selectSource(sources[0] ? address(sources[0]) : '');
        };
        find('[data-yizhi-collections]').onchange = event => {
            collectionId = event.target.value;
            limit = PAGE_SIZE;
            find('.content-scroll').scrollTop = 0;
            paintItems();
        };
        find('[data-yizhi-search]').oninput = () => {
            limit = PAGE_SIZE;
            find('.content-scroll').scrollTop = 0;
            paintItems();
        };
        find('[data-yizhi-more]').onclick = () => {
            limit += PAGE_SIZE;
            paintItems();
        };
        paintSources();
        paintCatalog();
        if(source()){
            form.elements.ip.value = source().ip;
            form.elements.port.value = source().port;
        }
    }

    function unmount(){
        if(!panel) return;
        stopRefresh();
        panel.classList.remove('yizhi-library-root');
        panel = null;
    }

    window.YizhiLibrary = {mount, unmount, refresh, pause:stopRefresh};
})();
