// 仅在隔离页面重新编排真实菜单按钮；节点创建、历史和画布交互沿用正式实现。
(() => {
    const menu = document.getElementById('createMenu');
    const sourceButtons = [...menu.querySelectorAll('[onclick]'), ...(filmSubmenu?.querySelectorAll('[onclick]') || [])];
    const originals = new Map();
    for (const button of sourceButtons) {
        const action = button.getAttribute('onclick');
        const id = action.match(/menuAdd\('([^']+)'\)/)?.[1] || (action.includes('menuCreateFilmWorkflow') ? 'workflow' : '');
        if (id && !originals.has(id)) originals.set(id, button);
    }
    const definitions = [
        {id:'input', name:'输入与文字', icon:'text-cursor-input', groups:[['', ['image','prompt','text']]]},
        {id:'generate', name:'AI 生成', icon:'wand-sparkles', groups:[['', ['llm','generator','video','linkfox-video','batchGenerator']]]},
        {id:'image', name:'图像与空间', icon:'scan', groups:[['图像处理', ['colorFidelityFit','multiView','poseReplicate']], ['空间与动作', ['depthMap','dwpose','panorama','director3d','blenderDirector']]]},
        {id:'film', name:'影视制作', icon:'clapperboard', groups:[['', ['workflow']], ['01 资产筹备', ['film-prepare-assets']], ['02 分镜定稿', ['film-line-art','film-storyboard','film-confirm-shots']], ['03 镜头生成', ['film-video']], ['04 视频后期', ['depthVideo','topazVideo']]]},
        {id:'design', name:'设计与排版', icon:'layout-template', groups:[['', ['storyboardMerge','lookbook']]]},
        {id:'output', name:'输出与对比', icon:'circle-dot', groups:[['', ['output','resultCompare']]]}
    ];
    const known = new Set(definitions.flatMap(category => category.groups.flatMap(group => group[1])));
    const unknown = [...originals.keys()].filter(id => !known.has(id));
    if (unknown.length) definitions.push({id:'other', name:'其他工具', icon:'boxes', groups:[['', unknown]]});
    const icons = name => `<i data-lucide="${name}" aria-hidden="true"></i>`;
    const main = document.createElement('div');
    main.className = 'cm-main';
    main.innerHTML = '<div class="cm-heading">添加节点<span>按用途查找</span></div><div class="cm-selection" hidden></div><div class="cm-quick"></div><div class="cm-categories" aria-label="节点用途"></div>';
    const details = document.createElement('div');
    details.className = 'cm-details';
    details.setAttribute('aria-label', '用途分类功能');
    const quick = main.querySelector('.cm-quick');
    for (const id of ['image','generator','video','llm']) {
        const button = originals.get(id)?.cloneNode(true);
        if (!button) continue;
        button.dataset.menuAction = id;
        quick.append(button);
    }
    const selection = main.querySelector('.cm-selection');
    selection.append(canvasArrangeMenuBtn, canvasDownloadSelectedMenuBtn);
    menu.replaceChildren(main, details);
    menu.classList.add('cm-purpose-menu');
    const categories = main.querySelector('.cm-categories');
    for (const category of definitions) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'menu-btn cm-category';
        button.dataset.category = category.id;
        button.innerHTML = `${icons(category.icon)}<span>${category.name}</span>${icons('chevron-right')}`;
        button.setAttribute('aria-expanded', 'false');
        button.onclick = () => showCategory(category.id);
        // 与传统右键菜单一致，鼠标停留切换分类；点击同样可操作。
        button.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse') showCategory(category.id); });
        categories.append(button);
    }
    let active = 'generate';
    let layout = localStorage.getItem('menu-lab-layout') === 'split' ? 'split' : 'cascade';
    let anchor = {x:0,y:0};
    function allowed(id) {
        return id === 'workflow' ? canvasWorkModeAllows('film-video') : canvasWorkModeAllows(id);
    }
    function showCategory(id) {
        const category = definitions.find(item => item.id === id);
        if (!category) return;
        active = id;
        details.replaceChildren();
        const heading = document.createElement('div');
        heading.className = 'cm-detail-heading';
        heading.innerHTML = `<span>${category.name}</span><span>${category.groups.flatMap(group => group[1]).filter(id => originals.has(id) && allowed(id)).length} 项</span>`;
        details.append(heading);
        for (const [label, ids] of category.groups) {
            const buttons = ids.filter(id => originals.has(id) && allowed(id));
            if (!buttons.length) continue;
            if (label) {
                const title = document.createElement('div');
                title.className = 'cm-phase';
                title.textContent = label;
                details.append(title);
            }
            for (const id of buttons) {
                const button = originals.get(id);
                button.dataset.menuAction = id;
                details.append(button);
            }
        }
        categories.querySelectorAll('button').forEach(button => {
            button.classList.toggle('active', button.dataset.category === id);
            button.setAttribute('aria-expanded', String(button.dataset.category === id));
        });
        refreshIcons(menu);
        if (menu.classList.contains('open')) position();
    }
    function position() {
        menu.dataset.layout = layout;
        menu.classList.remove('create-menu-two-column', 'cm-flip', 'cm-stacked');
        const margin = 12;
        if (innerWidth < 590 || innerHeight < 500) menu.classList.add('cm-stacked');
        const rect = menu.getBoundingClientRect();
        const submenuWidth = details.getBoundingClientRect().width;
        let left = Math.max(margin, Math.min(anchor.x, innerWidth - rect.width - margin));
        if (layout === 'cascade' && !menu.classList.contains('cm-stacked')) {
            if (left + rect.width + submenuWidth + 6 > innerWidth - margin) {
                if (left >= submenuWidth + margin + 6) menu.classList.add('cm-flip');
                else left = Math.max(margin, innerWidth - rect.width - submenuWidth - 6 - margin);
            }
        }
        const height = Math.max(rect.height, details.getBoundingClientRect().height);
        const top = Math.max(margin, Math.min(anchor.y, innerHeight - height - margin));
        // createMenu 位于 board 内；使用相同的可视坐标系，避免顶栏和画布偏移。
        const parent = menu.offsetParent?.getBoundingClientRect() || {left:0,top:0};
        menu.style.left = `${left - parent.left}px`;
        menu.style.top = `${top - parent.top}px`;
    }
    openCreateMenu = function(clientX, clientY) {
        menuPoint = screenToWorld(clientX, clientY);
        closeCreateMenu();
        anchor = {x:clientX,y:clientY};
        const multiple = selected.size > 1;
        selection.hidden = !multiple;
        canvasArrangeMenuBtn.hidden = !multiple;
        canvasDownloadSelectedMenuBtn.hidden = !multiple;
        canvasDownloadSelectedMenuBtn.disabled = selectedCanvasDownloadItems().length === 0;
        for (const category of definitions) {
            categories.querySelector(`[data-category="${category.id}"]`).hidden = !category.groups.some(group => group[1].some(id => originals.has(id) && allowed(id)));
        }
        quick.querySelectorAll('[data-menu-action]').forEach(button => button.hidden = !allowed(button.dataset.menuAction));
        if (categories.querySelector(`[data-category="${active}"]`)?.hidden) active = 'input';
        showCategory(active);
        menu.classList.add('open');
        position();
    };
    menu.addEventListener('keydown', event => {
        const buttons = [...categories.querySelectorAll('button:not([hidden])')];
        const index = buttons.indexOf(document.activeElement);
        if (index >= 0 && ['ArrowDown','ArrowUp'].includes(event.key)) {
            event.preventDefault();
            const next = buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length];
            next.focus(); showCategory(next.dataset.category);
        } else if (event.key === 'ArrowRight' && index >= 0) {
            event.preventDefault(); details.querySelector('button')?.focus();
        } else if (event.key === 'ArrowLeft' && details.contains(event.target)) {
            event.preventDefault(); categories.querySelector(`[data-category="${active}"]`)?.focus();
        } else if (event.key === 'Escape') closeCreateMenu();
    });
    window.addEventListener('resize', () => { if (menu.classList.contains('open')) position(); });
    const banner = document.createElement('aside');
    banner.className = 'cm-lab-banner';
    banner.innerHTML = '<strong>右键菜单 · 真实画布演示</strong><span>空白处右键，按用途创建节点</span><label>布局 <select data-layout-picker><option value="cascade">紧凑级联</option><option value="split">用途分栏</option></select></label><label>主题 <select data-theme-picker><option value="light">暖浅色</option><option value="dark">深色</option><option value="pure-white">纯白</option><option value="system">跟随系统</option></select></label><button type="button" data-preview>展开菜单</button><button type="button" data-reset>新演示画布</button>';
    document.body.append(banner);
    banner.querySelector('[data-layout-picker]').value = layout;
    banner.querySelector('[data-layout-picker]').onchange = event => {
        layout = event.target.value; localStorage.setItem('menu-lab-layout', layout);
        if (menu.classList.contains('open')) position();
    };
    banner.querySelector('[data-theme-picker]').value = window.StudioTheme?.getMode() || 'light';
    banner.querySelector('[data-theme-picker]').onchange = event => window.StudioTheme?.apply(event.target.value);
    banner.querySelector('[data-preview]').onclick = () => openCreateMenu(Math.round(innerWidth*.56), Math.round(innerHeight*.24));
    banner.querySelector('[data-reset]').onclick = () => location.href = '/static/canvas.html?id=menu-demo-' + Date.now();
    document.title = '右键菜单分类 · 真实画布演示';
    window.CanvasMenuLab = {definitions, originals, showCategory};
})();
