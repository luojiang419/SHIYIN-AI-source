/* 仅由隔离服务器注入真实画布；正式页面不加载本文件。 */
const GroupOrderLab = (() => {
    let preparing = false;
    let dragSession = null;
    const mediaMembers = group => (group.items || []).map(id => nodes.find(n => n.id === id)).filter(n => n?.type === 'image');
    const groups = () => nodes.filter(n => n.type === 'group');
    const contains = (group, node) => {
        const w = node.w || 240, h = node.h || 240;
        return node.x + w / 2 >= group.x && node.x + w / 2 <= group.x + group.w
            && node.y + h / 2 >= group.y && node.y + h / 2 <= group.y + group.h;
    };

    // 先以固定容差聚行，再按 x 排列；避免使用不具传递性的两两 y 容差比较器。
    function readingOrder(items) {
        const rows = [];
        const byY = items.slice().sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));
        const tolerance = Math.max(24, Math.min(...items.map(n => n.h || 240), 240) * 0.45);
        byY.forEach(item => {
            let row = rows.find(row => Math.abs(item.y - row.y) <= tolerance);
            if (!row) { row = {y: item.y, items: []}; rows.push(row); }
            row.items.push(item);
        });
        return rows.flatMap(row => row.items.sort((a, b) => a.x - b.x || a.id.localeCompare(b.id)));
    }

    function syncOrder(group) {
        const ordered = readingOrder(mediaMembers(group));
        const rest = (group.items || []).filter(id => !ordered.some(n => n.id === id));
        const next = [...ordered.map(n => n.id), ...rest];
        if (JSON.stringify(next) === JSON.stringify(group.items || [])) return false;
        group.items = next;
        return true;
    }

    function grid(group, skip = '') {
        const members = mediaMembers(group);
        group.groupOrderLabGrid = 1;
        if (!members.length) return;
        const columns = Math.max(1, Math.ceil(Math.sqrt(members.length)));
        members.forEach((n, index) => {
            n.w = 240; n.h = 240; n.preserveOutputThumbnailSize = true;
            if (n.id === skip) return;
            moveCanvasNodeAtom(n, group.x + 24 + (index % columns) * 268,
                group.y + 58 + Math.floor(index / columns) * 268);
            const element = canvasNodeDomIndex.get(n.id);
            if (element) { element.style.left = `${n.x}px`; element.style.top = `${n.y}px`; }
        });
        // 提示词等普通节点保留在图片网格下面，避免压住图片。
        let bottom = group.y + 58 + Math.ceil(members.length / columns) * 268 - 28;
        (group.items || []).map(id => nodes.find(n => n.id === id)).filter(n => n && n.type !== 'image').forEach(n => {
            moveCanvasNodeAtom(n, group.x + 24, bottom + 28);
            bottom += (n.h || defaultNodeSize(n.type).h || 220) + 28;
        });
        group.w = Math.max(300, columns * 268 + 20,
            ...(group.items || []).map(id => nodes.find(n => n.id === id)).filter(n => n && n.type !== 'image').map(n => (n.w || defaultNodeSize(n.type).w || 260) + 48));
        group.h = Math.max(180, bottom - group.y + 24);
        const element = canvasNodeDomIndex.get(group.id);
        if (element) { element.style.width = `${group.w}px`; element.style.height = `${group.h}px`; }
        invalidateCanvasGeometry([group.id, ...members.map(n => n.id)]);
        markClassicConnectionsDirtyForNodes([group.id, ...members.map(n => n.id)]);
        group.groupOrderLabGrid = 1;
        // 图片尺寸异步测量不应触发旧输入组整理器覆盖本演示的顺序。
        group.autoArrangeInputGroup = false;
    }

    function migrateOutputs() {
        nodes.filter(n => n.type === 'output').forEach(out => {
            const members = (out.images || []).filter(item => outputUrlValue(item)).map((item, i) => ({
                id: uid('group-media'), type: 'image', x: out.x, y: out.y,
                url: outputUrlValue(item), name: item.name || `素材 ${i + 1}`,
                kind: mediaKindForOutputItem(item), mediaKind: mediaKindForOutputItem(item),
                w: 240, h: 240, preserveOutputThumbnailSize: true,
            }));
            nodes.push(...members);
            out.type = 'group'; out.title = '平台组'; out.items = members.map(n => n.id);
            delete out.images; delete out.outputLayout;
            grid(out);
        });
    }

    function prepare() {
        if (preparing) return;
        preparing = true;
        try {
            migrateOutputs();
            // Ctrl+G 新建组接管选中成员，避免同一图片同时归属旧组和新组。
            groups().filter(group => !group.groupOrderLabGrid).forEach(group => {
                const ids = new Set(group.items || []);
                groups().filter(other => other !== group).forEach(other => {
                    other.items = (other.items || []).filter(id => !ids.has(id));
                });
            });
            groups().forEach(group => {
                group.title = group.title === 'Group' || !group.title ? '平台组' : group.title;
                if (!group.groupOrderLabGrid) { syncOrder(group); grid(group); }
                else if (!dragSession) syncOrder(group);
            });
        } finally { preparing = false; }
    }

    function badges() {
        if (!dragNode) {
            dragSession = null;
            GroupOrderMotion.slot(null);
        }
        const numbered = new Map();
        groups().forEach(group => mediaMembers(group).filter(n => contains(group, n)).forEach((n, i) => numbered.set(n.id, i + 1)));
        nodesEl.querySelectorAll('.node.image-node').forEach(el => {
            el.classList.toggle('group-order-dragging', dragNode?.node?.id === el.dataset.id);
            const number = numbered.get(el.dataset.id);
            let badge = el.querySelector('.group-order-number');
            if (!number) { badge?.remove(); return; }
            if (!badge) { badge = document.createElement('span'); badge.className = 'group-order-number'; el.append(badge); }
            badge.textContent = number;
            badge.setAttribute('aria-label', `组内顺序 ${number}`);
        });
    }

    function begin(event) {
        if (dragNode?.node?.type !== 'image' || dragNode.children?.length) return;
        dragSession = {id: dragNode.node.id};
        GroupOrderMotion.begin(dragNode.node, event);
        badges();
        const group = groups().find(g => g.items?.includes(dragSession.id));
        if (group) GroupOrderMotion.slot(group, mediaMembers(group).findIndex(n => n.id === dragSession.id));
    }

    function live() {
        const before = GroupOrderMotion.capture(nodesEl.querySelectorAll('.node.image-node'));
        const oldOrder = JSON.stringify(groups().map(g => [g.id, g.items]));
        if (dragNode?.node?.type === 'image' && !dragNode.children?.length) {
            updateGroupMembership([dragNode.node]);
            dragNode.el = canvasNodeDomIndex.get(dragNode.node.id) || null;
        }
        if (dragSession && dragNode?.node.id === dragSession.id) {
            const dragged = dragNode.node;
            let targetGroup = null, targetIndex = 0;
            groups().forEach(group => {
                const members = mediaMembers(group);
                if (members.some(n => n.id === dragged.id)) {
                    const columns = Math.max(1, Math.ceil(Math.sqrt(members.length)));
                    const col = Math.max(0, Math.min(columns - 1, Math.round((dragged.x - group.x - 24) / 268)));
                    const row = Math.max(0, Math.round((dragged.y - group.y - 58) / 268));
                    targetIndex = Math.min(members.length - 1, row * columns + col);
                    const ids = members.filter(n => n.id !== dragged.id).map(n => n.id);
                    ids.splice(targetIndex, 0, dragged.id);
                    group.items = [...ids, ...(group.items || []).filter(id => !members.some(n => n.id === id))];
                    targetGroup = group;
                }
                grid(group, dragged.id);
            });
            GroupOrderMotion.slot(targetGroup, targetIndex);
        } else groups().forEach(syncOrder);
        const changed = oldOrder !== JSON.stringify(groups().map(g => [g.id, g.items]));
        badges();
        if (changed) {
            GroupOrderMotion.play(before, nodesEl.querySelectorAll('.node.image-node'), {skip: dragNode?.node.id});
            syncGeneratorInputs(); refreshGeneratorInputViews();
            scheduleLinksRender();
        }
    }

    function settle() {
        const before = GroupOrderMotion.capture(nodesEl.querySelectorAll('.node.image-node'));
        groups().forEach(group => { if (!dragSession) syncOrder(group); grid(group); });
        syncGeneratorInputs();
        window.CanvasEngine.invalidate(nodes.map(n => n.id));
        render(); refreshGeneratorInputViews(); scheduleSave();
        GroupOrderMotion.slot(null);
        GroupOrderMotion.play(before, nodesEl.querySelectorAll('.node.image-node'));
        // 松手即发起保存，不等待正式画布的空闲期防抖。
        saveCanvas();
    }

    return {prepare, badges, begin, live, settle, readingOrder};
})();

// inputs 仍保留不同连接块的相对位置；每个组占用的槽位始终遵从当前组内顺序。
const groupOrderOriginalSources = orderedSources;
orderedSources = function (gen, sources) {
    const ordered = groupOrderOriginalSources(gen, sources);
    const groupIds = [...new Set(sources.filter(s => s.groupId && s.imageId).map(s => s.groupId))];
    groupIds.forEach(id => {
        const block = sources.filter(s => s.groupId === id && s.imageId);
        let index = 0;
        ordered.forEach((s, slot) => { if (s.groupId === id && s.imageId) ordered[slot] = block[index++]; });
    });
    gen.inputs = ordered.map(s => s.id);
    return ordered;
};

// 重排只换位置与编号，保留原来的图片元素、解码结果及加载状态。
// 原生列表渲染会先清空子项；只保留图片，仍重新绑定每个输入项的交互与文案。
function groupOrderPreserveInputImages(renderList) {
    return function (list, ...args) {
        const before = GroupOrderMotion.capture(list?.querySelectorAll('.input-item') || [], el => el.dataset.sourceId);
        const previous = document.createElement('div');
        list?.querySelectorAll('img[data-preview-src]').forEach(img => previous.append(img));
        const result = renderList(list, ...args);
        reuseCanvasNodeImages(previous, list);
        if (list) {
            GroupOrderMotion.play(before, list.querySelectorAll('.input-item'), {key: el => el.dataset.sourceId});
            InputOrderMotion.bind(list, args[0]);
        }
        return result;
    };
}
renderImageInputList = groupOrderPreserveInputImages(renderImageInputList);
renderVideoImageInputs = groupOrderPreserveInputImages(renderVideoImageInputs);
const groupOrderOriginalReplace = window.CanvasEngineBridge.onNodeReplace;
window.CanvasEngineBridge.onNodeReplace = function (node, previous, fresh) {
    groupOrderOriginalReplace(node, previous, fresh);
    // 引擎重绘前会清除DOM索引，使用生命周期直接提供的旧元素。
    for (const selector of ['.input-list', '.video-img-list']) {
        reuseCanvasNodeImages(previous.querySelector(selector), fresh.querySelector(selector));
    }
};

const groupOrderOriginalStart = startNodeDrag;
startNodeDrag = function (event, node) {
    if (event.button === 0 && !event.altKey && ['image', 'group'].includes(node.type)) pushUndo();
    const result = groupOrderOriginalStart(event, node);
    if (event.button === 0) GroupOrderLab.begin(event);
    return result;
};
const groupOrderOriginalConnect = canConnect;
canConnect = function (from, to, role = '') {
    const target = nodes.find(n => n.id === to), source = nodes.find(n => n.id === from);
    if (target?.type === 'group' && source && source.id !== target.id) {
        return !target.items?.includes(source.id) && !wouldCreateGeneratorCycle(from, to)
            && (source.type === 'image' || CANVAS_MEDIA_OUTPUT_TYPES.includes(source.type));
    }
    return groupOrderOriginalConnect(from, to, role);
};
// 旧 Output 创建入口与普通编组创建同一种平台组。
addOutputNode = function (point) { return addGroupNode(point); };
const groupOrderOriginalReorder = reorderInput;
reorderInput = function (gen, moved, target) {
    const sources = generatorSources(gen);
    if (sources.some(s => (s.id === moved || s.id === target) && s.groupId && s.imageId)) {
        setStatus('请在平台组中拖动图片，连接的生成节点会同步顺序');
        return;
    }
    return groupOrderOriginalReorder(gen, moved, target);
};

// 顶部只提供演示操作，所有节点及端口仍由真实画布渲染和处理。
const groupOrderBanner = document.createElement('aside');
groupOrderBanner.className = 'group-order-lab-banner';
groupOrderBanner.innerHTML = '<div><strong>平台组 · 实时顺序演示</strong><span>拖动换位，卡片轻柔让位；编号与下游实时同步</span></div><select aria-label="演示主题"><option value="light">暖浅色</option><option value="dark">深色</option><option value="pure-white">纯白</option><option value="system">跟随系统</option></select><button data-lab-action="fit">查看全图</button><button data-lab-action="direct">独立输入演示</button><button data-lab-action="group">新建平台组</button><button data-lab-action="reset">重置演示</button>';
document.body.append(groupOrderBanner);
const groupThemeSelect = groupOrderBanner.querySelector('select');
groupThemeSelect.value = window.StudioTheme?.getMode() || 'light';
groupThemeSelect.onchange = () => window.StudioTheme?.apply(groupThemeSelect.value);
groupOrderBanner.querySelector('[data-lab-action="fit"]').onclick = () => {
    board.scrollTop = 0; board.scrollLeft = 0;
    window.scrollTo(0, 0);
    const box = nodeBounds(nodes.map(n => n.id));
    const rect = board.getBoundingClientRect();
    const scale = Math.min(1, (rect.width - 150) / box.w, (rect.height - 210) / box.h);
    viewport = {x: 75 - box.x * scale, y: 140 - box.y * scale, scale};
    render(); scheduleViewportSave();
};
groupOrderBanner.querySelector('[data-lab-action="group"]').onclick = () => addOutputNode();
groupOrderBanner.querySelector('[data-lab-action="direct"]').onclick = () => {
    location.href = '/static/canvas.html?id=direct-input-' + Date.now();
};
if (new URLSearchParams(location.search).get('id')?.startsWith('direct-input-')) {
    groupOrderBanner.querySelector('strong').textContent = '独立输入 · 拖动排序演示';
    groupOrderBanner.querySelector('span').textContent = '在图片或视频节点内拖动缩略图，体验跟手排序与柔光让位';
}
groupOrderBanner.querySelector('[data-lab-action="reset"]').onclick = () => {
    // 使用新演示ID，避免删除用户正在操作的演示画布。
    location.href = '/static/canvas.html?id=group-demo-' + Date.now();
};
document.title = '平台组 · 隔离画布演示';
