function isCanvasPlatformGroup(node) { return Boolean(node && (node.type === 'group' || node.type === 'output')); }
window.installCanvasPlatformGroups = function () {
    // 保留旧任务收集协议，统一平台组的交互、媒体子节点与持久化关系。
    const platform = (() => {
        let preparing = false;
        let dragSession = null;
        let migrationSave = false;
        const CLASSIC_GROUP_CONNECTION_INDEX_ENABLED = true;
        const mediaMembers = group => (group.items || []).map(id => nodes.find(n => n.id === id)).filter(n => n?.type === 'image');
        const outputColumns = group => Math.max(1, Math.ceil(Math.sqrt(mediaMembers(group).length + (group._pending || []).length)));
        const otherMembers = group => (group.items || []).map(id => nodes.find(n => n.id === id)).filter(n => n && n.type !== 'image');
        const sequenced = group => (group.images || []).some(item => item?.multiViewSequence) || (group._pending || []).some(item => item.multiViewSequence);
        function outputSlots(group) {
            return [...mediaMembers(group).map(node => ({node, sequence:node.platformMultiViewSequence || 0})),
                ...(group._pending || []).map(pending => ({pending, sequence:pending.multiViewSequence || 0}))]
                .sort((a,b) => a.sequence - b.sequence);
        }
        function outputMinimumHeight(group) {
            const members = mediaMembers(group), others = otherMembers(group), columns = outputColumns(group);
            if(sequenced(group)) return Math.max(180, 54 + Math.ceil((members.length + (group._pending || []).length) / columns) * 268
                + others.reduce((sum, node) => sum + estimatedNodeRect(node).h + 28, 0));
            const bottom = members.length || others.length
                ? 30 + Math.ceil(members.length / columns) * 268 + others.reduce((sum, node) => sum + estimatedNodeRect(node).h + 28, 0)
                : 58;
            return Math.max(180, bottom + 24 + Math.ceil((group._pending || []).length / columns) * 268);
        }
        function outputBoundsInvalid(group) {
            const height = Number(group.h), width = Number(group.w);
            return !Number.isFinite(height) || height < outputMinimumHeight(group)
                || ((group._pending || []).length > 0 && (!Number.isFinite(width) || width < outputColumns(group) * 268 + 20));
        }
        function layoutLimits(group) {
            return {minWidth:Math.max(300, outputColumns(group) * 268 + 20,
                ...otherMembers(group).map(node => estimatedNodeRect(node).w + 48)), minHeight:outputMinimumHeight(group)};
        }
        const groups = () => nodes.filter(isCanvasPlatformGroup);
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
            group.items = group.items || [];
            const members = mediaMembers(group);
            const columns = outputColumns(group);
            const oldWidth = Number(group.w) || 300, oldHeight = Number(group.h) || 180;
            group.platformLayoutVersion = 1;
            const others = otherMembers(group);
            const slots = sequenced(group) ? outputSlots(group) : null;
            members.forEach((n, index) => {
                if(slots) index = slots.findIndex(slot => slot.node === n);
                n.w = 240; n.h = 240; n.preserveOutputThumbnailSize = true;
                if (n.id === skip) return;
                moveCanvasNodeAtom(n, group.x + 24 + (index % columns) * 268,
                    group.y + 58 + Math.floor(index / columns) * 268);
                const element = canvasNodeDomIndex.get(n.id);
                if (element) { element.style.left = `${n.x}px`; element.style.top = `${n.y}px`; }
            });
            // 提示词等普通节点保留在图片网格下面，避免压住图片。
            let bottom = group.y + 58 + Math.ceil((slots?.length || members.length) / columns) * 268 - 28;
            others.forEach(n => {
                moveCanvasNodeAtom(n, group.x + 24, bottom + 28);
                const element=canvasNodeDomIndex.get(n.id);
                if(element){element.style.left=`${n.x}px`;element.style.top=`${n.y}px`;}
                bottom += estimatedNodeRect(n).h + 28;
            });
            group.w = Math.max(300, !members.length && !others.length ? Number(group.w) || 300 : 0,
                members.length || others.length || (group._pending || []).length ? columns * 268 + 20 : 0,
                ...others.map(n => estimatedNodeRect(n).w + 48));
            group.h = outputMinimumHeight(group);
            const element = canvasNodeDomIndex.get(group.id);
            if (element) { element.style.width = `${group.w}px`; element.style.height = `${group.h}px`; }
            invalidateCanvasGeometry([group.id, ...members.map(n => n.id)]);
            markClassicConnectionsDirtyForNodes([group.id, ...members.map(n => n.id)]);
            group.platformLayoutVersion = 1;
            // 图片尺寸异步测量不应触发旧输入组整理器覆盖平台组的顺序。
            group.autoArrangeInputGroup = false;
            if (!dragSession && (group.w > oldWidth || group.h > oldHeight)) {
                const bounds = {x:group.x,y:group.y,w:group.w,h:group.h};
                connections.filter(c => c.from === group.id).forEach(connection => {
                    const target = nodes.find(n => n.id === connection.to);
                    if (target && !group.items.includes(target.id) && canvasRectsOverlap(bounds,estimatedNodeRect(target))) {
                        const dx = group.x+group.w+CANVAS_NODE_LAYOUT_GAP-target.x;
                        const moved = new Set([group.id,...group.items]);
                        const shift = node => {
                            if (moved.has(node.id)) return;
                            translateCanvasNodeWithMembers(node,dx,0,moved);
                            connections.filter(c=>c.from===node.id).forEach(c=>{
                                const next=nodes.find(n=>n.id===c.to);if(next)shift(next);
                            });
                        };
                        shift(target);
                    }
                });
            }
        }


        function synchronizeOutputs() {
            let changed = false;
            const byId = new Map(nodes.map(n => [n.id, n]));
            const currentGroups = groups(), groupIds = new Set(currentGroups.map(group => group.id));
            let indexedConnections = null, incomingByGroup = new Map();
            const incomingEdges = id => {
                if(!CLASSIC_GROUP_CONNECTION_INDEX_ENABLED)return connections.filter(edge => edge.to === id);
                if(indexedConnections !== connections){
                    incomingByGroup = new Map();
                    for(const edge of connections){
                        if(!groupIds.has(edge.to))continue;
                        const edges=incomingByGroup.get(edge.to)||[];edges.push(edge);incomingByGroup.set(edge.to,edges);
                    }
                    indexedConnections = connections;
                }
                return incomingByGroup.get(id)||[];
            };
            // 普通组接入生成结果后使用旧任务收集协议，界面和操作保持同一种组。
            currentGroups.forEach(group => {
                const incoming = incomingEdges(group.id).map(c => byId.get(c.from)).filter(Boolean);
                if (group.type === 'group' && incoming.some(source => source.type === 'image' || CANVAS_MEDIA_OUTPUT_TYPES.includes(source.type)
                    || ['relight','autoCutout','poseReplicate','colorFidelityFit','depthMap','depthVideo','angle','dwpose','panorama','storyboardMerge'].includes(source.type))) {
                    group.type = 'output'; group.images = group.images || []; changed = true;
                }
                if (group.type !== 'output') return;
                group.items = group.items || [];
                const oldRecords = group.platformMedia || [];
                const oldByKey = new Map(oldRecords.map(record => [record.key, record]));
                const incomingState = group.platformIncoming || {};
                incoming.forEach(source => {
                    const refs = source.type === 'image' ? [{url:source.url,kind:mediaKindForNode(source),name:source.name}]
                        : CANVAS_MEDIA_OUTPUT_TYPES.includes(source.type) ? [latestGeneratedOutputItem(source)]
                        : [window.CanvasSpecialNodes?.outputItem?.(source)];
                    const ref = refs.find(item => outputUrlValue(item));
                    const url = outputUrlValue(ref);
                    if (incomingState[source.id] === url) return;
                    incomingState[source.id] = url;
                    if (url && !(group.images || []).some(item => outputUrlValue(item) === url)) {
                        group.images = [...(group.images || []), typeof ref === 'string' ? {url:ref} : {...ref}];
                        changed = true;
                    }
                });
                group.platformIncoming = incomingState;
                const liveItems = new Set(group.items);
                const detached = new Set();
                oldRecords.forEach(record => {
                    const child = byId.get(record.id);
                    if (!child || !liveItems.has(record.id)) {
                        detached.add(record.key);
                        if (child?.platformOwnerId === group.id) { delete child.platformOwnerId; delete child.platformMediaKey; }
                        changed = true;
                    }
                });
                const normalized = (group.images || []).map(item => typeof item === 'string' ? {url:item} : item).filter(Boolean);
                const desired = normalized.filter(item => !detached.has(item.platformMediaId));
                const records = [];
                desired.forEach(item => {
                    if (!outputUrlValue(item)) return;
                    if (!item.platformMediaId) { item.platformMediaId = uid('media'); changed = true; }
                    const previous = oldByKey.get(item.platformMediaId);
                    let child = previous && byId.get(previous.id);
                    // 子节点自行替换/清空图片时同步回收集记录，不恢复旧图片。
                    if (child && child.url !== previous.url && outputUrlValue(item) === previous.url) {
                        if (!child.url) {
                            delete child.platformOwnerId; delete child.platformMediaKey;
                            changed = true; return;
                        }
                        item.url = child.url; item.name = child.name; item.kind = mediaKindForNode(child);
                        item.natural_w=child.natural_w || child.width || 0;
                        item.natural_h=child.natural_h || child.height || 0;
                        changed = true;
                    }
                    if (!child) {
                        child = {id:uid('img'),type:'image',x:group.x+24,y:group.y+58,w:240,h:240,preserveOutputThumbnailSize:true};
                        nodes.push(child); byId.set(child.id, child); group.items.push(child.id); changed = true;
                    }
                    const url = outputUrlValue(item), kind = mediaKindForOutputItem(item);
                    const sameUrl=child.url===url;
                    Object.assign(child, {url, name:item.name || outputImageName(url), mediaKind:kind,
                        platformMultiViewSequence:item.multiViewSequence || 0,
                        platformOwnerId:group.id, platformMediaKey:item.platformMediaId,
                        platformRunMs:outputGenerationRunMs(item), natural_w:item.natural_w || item.width || (sameUrl ? child.natural_w : 0) || 0,
                        natural_h:item.natural_h || item.height || (sameUrl ? child.natural_h : 0) || 0});
                    records.push({key:item.platformMediaId,id:child.id,url});
                });
                const retained = new Set(records.map(record => record.key));
                const removed = new Set(oldRecords.filter(record => !retained.has(record.key) && !detached.has(record.key)).map(record => record.id));
                if (removed.size) {
                    nodes = nodes.filter(n => !removed.has(n.id));
                    connections = connections.filter(c => !removed.has(c.from) && !removed.has(c.to));
                    group.items = group.items.filter(id => !removed.has(id)); changed = true;
                }
                const expectedOrder = records.map(record => record.key);
                const previousOrder = oldRecords.map(record => record.key);
                const currentOrder = group.items.map(id => byId.get(id)?.platformMediaKey).filter(key => retained.has(key));
                // 后端批次排序/追加优先；只有用户改组内位置时反向更新images顺序。
                const backendChanged = JSON.stringify(expectedOrder) !== JSON.stringify(previousOrder);
                const childByKey = new Map(records.map(record => [record.key,record.id]));
                const order = backendChanged ? expectedOrder : currentOrder;
                const associated = new Set(records.map(record => record.id));
                const orderedChildren = order.map(key => childByKey.get(key)).filter(Boolean);
                group.items = group.items.map(id => associated.has(id) ? orderedChildren.shift() : id).filter(id => byId.has(id));
                group.items.push(...orderedChildren);
                const itemByKey = new Map(desired.map(item => [item.platformMediaId,item]));
                group.images = order.map(key => itemByKey.get(key)).filter(Boolean);
                const recordByKey = new Map(records.map(record => [record.key,record]));
                group.platformMedia = order.map(key => recordByKey.get(key)).filter(Boolean);
                const pendingChanged = group.platformPendingCount !== (group._pending || []).length;
                group.platformPendingCount = (group._pending || []).length;
                // 旧画布或缩放操作可能留下缺失/过小的高度；任务数未变时也必须修复，
                // 否则 pending 的 top 会成为 NaN 或负数，卡片落到组框外。
                if (backendChanged || detached.size || removed.size || pendingChanged || outputBoundsInvalid(group)) { grid(group, dragSession?.id); changed = true; }
            });
            nodes.forEach(child => {
                if (child.platformOwnerId && !nodes.some(n => n.id === child.platformOwnerId)) {
                    delete child.platformOwnerId; delete child.platformMediaKey;
                }
            });
            return changed;
        }

        function media(group) {
            return mediaMembers(group).filter(n => n.url).map(n => ({url:n.url,name:n.name,kind:mediaKindForNode(n),nodeId:n.id}));
        }

        function sources(group) {
            const members = (group.items || []).map(id => nodes.find(n => n.id === id)).filter(Boolean);
            const result = members.filter(n => n.type === 'image' && n.url).map(n => ({
                id:`${group.id}:${n.id}`, type:`group-${mediaKindForNode(n)}`, groupId:group.id,imageId:n.id,
                label:n.name || mediaKindForNode(n),preview:n.url,refs:[{url:n.url,name:n.name,role:n.role || '',kind:mediaKindForNode(n)}],prompt:''
            }));
            const prompt = members.filter(n => n.type === 'prompt').map(n => n.text || '').filter(Boolean).join('\n\n');
            if (prompt) result.push({id:`${group.id}:prompts`,type:'groupPrompt',groupId:group.id,label:prompt.slice(0,32),refs:[],prompt});
            return result;
        }

        function renderOutput(node, renderGroup) {
            if (outputBoundsInvalid(node)) grid(node, dragSession?.id);
            const type = node.type;
            node.type = 'group';
            let element;
            try { element = renderGroup(node); } finally { node.type = type; }
            element.classList.add('platform-output-group');
            const pending = node._pending || [];
            if (pending.length) {
                const panel = document.createElement('div'); panel.className = 'platform-group-pending';
                const columns = outputColumns(node);
                panel.style.gridTemplateColumns = `repeat(${columns},minmax(0,1fr))`;
                const slots = sequenced(node) ? outputSlots(node) : null;
                panel.style.top = slots ? '58px' : `${node.h - Math.ceil(pending.length / columns) * 268}px`;
                if(slots) panel.classList.add('platform-group-pending-sequenced');
                panel.innerHTML = pending.map(item => renderPendingOutput(item)).join('');
                panel.querySelectorAll('.output-img-wrap').forEach(wrap => {
                    const item = pending.find(item => item.id === wrap.dataset.pendingId);
                    if(slots){
                        const index = slots.findIndex(slot => slot.pending === item);
                        wrap.style.gridColumn = String(index % columns + 1);
                        wrap.style.gridRow = String(Math.floor(index / columns) + 1);
                    }
                    if(item?.multiViewSequence){
                        const badge = document.createElement('span'); badge.className = 'canvas-group-number';
                        badge.textContent = item.multiViewSequence;
                        badge.setAttribute('aria-label', `组内顺序 ${item.multiViewSequence}`);
                        wrap.append(badge);
                    }
                    bindOutputWrap(wrap, node);
                });
                element.append(panel);
            }
            return element;
        }

        function refreshOutput(node) {
            if (node?.type !== 'output') return false;
            // 沿用画布的更新队列；任务写入字段保持旧协议。
            prepare();
            // 引擎自身的逐节点revision检测变化子项；只强制刷新输出容器。
            window.CanvasEngine.invalidate([node.id]);
            scheduleClassicRender();
            return true;
        }

        function openMenu(id, x, y) {
            const group = nodes.find(n => n.id === id && isCanvasPlatformGroup(n));
            if (!group) return;
            closeImageNodeMenu();
            imageNodeMenu.innerHTML = '<div class="menu-section-title">平台组</div><button class="menu-btn" data-platform-download>下载全部媒体</button><button class="menu-btn" data-platform-arrange>整理组内节点</button><button class="menu-btn" data-platform-ungroup>取消编组</button>';
            imageNodeMenu.style.left = `${Math.max(10,Math.min(innerWidth-270,x))}px`;
            imageNodeMenu.style.top = `${Math.max(10,Math.min(innerHeight-170,y))}px`;
            imageNodeMenu.classList.add('open');
            imageNodeMenu.querySelector('[data-platform-download]').onclick = () => { closeImageNodeMenu();void saveCanvasItemsToDirectory('保存组内媒体',media(group)); };
            imageNodeMenu.querySelector('[data-platform-arrange]').onclick = () => { closeImageNodeMenu();arrangeSelectedCanvasGroup(id); };
            imageNodeMenu.querySelector('[data-platform-ungroup]').onclick = () => { closeImageNodeMenu();selected.clear();selected.add(id);ungroupSelectedCanvasGroups(); };
        }

        function arrange(id, options={}) {
            const group=nodes.find(n=>n.id===id&&isCanvasPlatformGroup(n));
            if(!group)return false;
            if(!options.preserveOrder&&!dragSession)syncOrder(group);
            grid(group,dragSession?.id);
            return true;
        }

        function prepare() {
            if (preparing) return;
            preparing = true;
            try {
                let changed = synchronizeOutputs();
                // Ctrl+G 新建组接管选中成员，避免同一图片同时归属旧组和新组。
                groups().filter(group => group.type === 'group' && !group.platformLayoutVersion).forEach(group => {
                    const ids = new Set(group.items || []);
                    groups().filter(other => other !== group).forEach(other => {
                        other.items = (other.items || []).filter(id => !ids.has(id));
                    });
                });
                groups().forEach(group => {
                    group.title = ['Group','Output','OUTPUT','Input','INPUT','输入组','输出组','导出组'].includes(group.title) || !group.title ? '平台组' : group.title;
                    if (!group.platformLayoutVersion) { syncOrder(group); grid(group); changed = true; }
                    else if (!dragSession) syncOrder(group);
                });
                if (changed && canvas && !migrationSave) {
                    migrationSave = true;
                    const id = canvas.id;
                    requestAnimationFrame(() => { migrationSave = false; if (canvas?.id === id) scheduleSave(); });
                }
            } finally { preparing = false; }
        }

        // ids 为空时全量刷新；拖动中只传受影响组的成员，避免每帧遍历全部图片节点。
        // 一个节点最多属于一个组，所以只需统计包含这些成员的组。
        function badges(ids = null) {
            if (!dragNode) {
                dragSession = null;
                CanvasGroupMotion.slot(null);
            }
            const scope = ids ? new Set(ids) : null;
            const numbered = new Map();
            groups().forEach(group => {
                const members = mediaMembers(group);
                if (scope && !members.some(n => scope.has(n.id))) return;
                members.filter(n => contains(group, n)).forEach((n, i) => numbered.set(n.id, sequenced(group) ? n.platformMultiViewSequence || i + 1 : i + 1));
            });
            const elements = scope
                ? [...scope].map(id => canvasNodeDomIndex.get(id)).filter(el => el?.classList.contains('image-node'))
                : nodesEl.querySelectorAll('.node.image-node');
            elements.forEach(el => {
                el.classList.toggle('canvas-group-dragging', dragNode?.node?.id === el.dataset.id);
                const number = numbered.get(el.dataset.id);
                let badge = el.querySelector('.canvas-group-number');
                if (!number) badge?.remove();
                else {
                    if (!badge) { badge = document.createElement('span'); badge.className = 'canvas-group-number'; el.append(badge); }
                    badge.textContent = number;
                    badge.setAttribute('aria-label', `组内顺序 ${number}`);
                }
                const node = canvasNodeIndex.get(el.dataset.id) || nodes.find(n => n.id === el.dataset.id);
                if (node && ['file','text'].includes(mediaKindForNode(node)) && el.dataset.platformFile !== node.url) {
                    const body = el.querySelector('.node-body');
                    if (body) {
                        body.innerHTML = `<a class="platform-file-card" href="${escapeAttr(canvasDownloadResourceUrl(node.url,node.name))}" download="${escapeAttr(node.name || 'file')}"><span>FILE</span><strong>${escapeHtml(node.name || outputImageName(node.url))}</strong><small>点击下载文件</small></a>`;
                        body.querySelector('a').onclick = event => event.stopPropagation();
                        el.dataset.platformFile = node.url;
                    }
                }
                let timing = el.querySelector('.platform-media-time');
                if (node?.platformRunMs) {
                    if (!timing) { timing = document.createElement('span');timing.className = 'platform-media-time';el.append(timing); }
                    timing.textContent = formatRunDuration(node.platformRunMs);
                } else timing?.remove();
            });
        }

        // 拖动开始时各组成员快照；松手时据此只失效发生变化的组。
        let dragStartItems = null;
        let liveFrame = 0;
        const sameList = (a = [], b = []) => a.length === b.length && a.every((id, i) => id === b[i]);
        const memberElements = list => [...list].flatMap(group => mediaMembers(group).map(n => canvasNodeDomIndex.get(n.id))).filter(Boolean);
        // 拖动中不整次 render，组标题的数量直接改文本，松手渲染时再按模板重建。
        function syncCount(group) {
            const label = canvasNodeDomIndex.get(group.id)?.querySelector('.group-image-count');
            if (!label) return;
            const members = mediaMembers(group);
            label.textContent = `${members.length}${members.some(n => mediaKindForNode(n) !== 'image') ? '项' : '张'}`;
        }

        function begin(event) {
            dragStartItems = new Map(groups().map(g => [g.id, (g.items || []).slice()]));
            if (dragNode?.node?.type !== 'image' || dragNode.children?.length) return;
            // 拖动中元素尺寸不变，只在开始时测量一次，避免每帧强制布局。
            const rect = nodeRect(dragNode.node);
            dragSession = {id: dragNode.node.id, w: rect.w, h: rect.h, slot: ''};
            CanvasGroupMotion.begin(dragNode.node, event);
            badges([dragSession.id]);
            const group = groups().find(g => g.items?.includes(dragSession.id));
            if (group) CanvasGroupMotion.slot(group, mediaMembers(group).findIndex(n => n.id === dragSession.id));
        }

        // mousemove 可能一帧多次；合并到下一帧只计算一次。
        function live() {
            if (liveFrame) return;
            liveFrame = requestAnimationFrame(() => { liveFrame = 0; liveFrameUpdate(); });
        }

        function cancelLive() {
            if (liveFrame) cancelAnimationFrame(liveFrame);
            liveFrame = 0;
        }

        function liveFrameUpdate() {
            if (!dragNode?.moved) return;
            if (!dragSession || dragNode.node.id !== dragSession.id) {
                // 多选拖动只同步所在组的阅读顺序与序号，成员变化留到松手。
                const moved = new Set([dragNode.node.id, ...(dragNode.children || []).map(item => item.node.id)]);
                const reordered = groups().filter(group => (group.items || []).some(id => moved.has(id)) && syncOrder(group));
                if (reordered.length) badges(reordered.flatMap(group => mediaMembers(group).map(n => n.id)));
                return;
            }
            const dragged = dragNode.node;
            if (!dragNode.el?.isConnected) dragNode.el = canvasNodeDomIndex.get(dragged.id) || null;
            // 与松手时 updateGroupMembership 相同的判定：节点中心落在哪个组内。
            const cx = dragged.x + dragSession.w / 2, cy = dragged.y + dragSession.h / 2;
            const container = groups().find(group => {
                const r = estimatedNodeRect(group);
                return cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h;
            }) || null;
            const touched = new Set();
            // 中心跨过组边界时只在内存中预览成员变化；连线交接、生成节点输入与保存在松手时落实。
            groups().forEach(group => {
                if (group === container || !(group.items || []).includes(dragged.id)) return;
                group.items = group.items.filter(id => id !== dragged.id);
                touched.add(group);
            });
            if (container && !(container.items || []).includes(dragged.id)) {
                container.items = [...(container.items || []), dragged.id];
                touched.add(container);
            }
            let targetIndex = 0;
            if (container) {
                const members = mediaMembers(container);
                const columns = Math.max(1, Math.ceil(Math.sqrt(members.length)));
                const col = Math.max(0, Math.min(columns - 1, Math.round((dragged.x - container.x - 24) / 268)));
                const row = Math.max(0, Math.round((dragged.y - container.y - 58) / 268));
                targetIndex = Math.min(members.length - 1, row * columns + col);
                const ids = members.filter(n => n.id !== dragged.id).map(n => n.id);
                ids.splice(targetIndex, 0, dragged.id);
                const next = [...ids, ...(container.items || []).filter(id => !members.some(n => n.id === id))];
                if (!sameList(next, container.items)) { container.items = next; touched.add(container); }
            }
            const slotKey = `${container?.id || ''}:${targetIndex}`;
            if (dragSession.slot !== slotKey) {
                dragSession.slot = slotKey;
                CanvasGroupMotion.slot(container, targetIndex);
            }
            if (!touched.size) return;
            const elements = memberElements(touched);
            const before = CanvasGroupMotion.capture(elements);
            touched.forEach(group => { grid(group, dragged.id); syncCount(group); });
            badges([dragged.id, ...[...touched].flatMap(group => mediaMembers(group).map(n => n.id))]);
            CanvasGroupMotion.play(before, elements, {skip: dragged.id});
            scheduleLinksRender();
        }

        function settle(movedNodes = []) {
            cancelLive();
            const startItems = dragStartItems || new Map();
            dragStartItems = null;
            const moved = new Set(movedNodes.map(n => n?.id).filter(Boolean));
            const changed = [], layout = [];
            groups().forEach(group => {
                const reordered = !dragSession && syncOrder(group);
                const itemsChanged = !sameList(startItems.get(group.id) || [], group.items || []);
                if (reordered || itemsChanged) changed.push(group);
                // 被拖节点仍在组内时也要回到网格槽位。
                if (reordered || itemsChanged || (group.items || []).some(id => moved.has(id))) layout.push(group);
            });
            const elements = memberElements(layout);
            const before = CanvasGroupMotion.capture(elements);
            layout.forEach(group => grid(group));
            syncGeneratorInputs();
            // 只失效成员有变化的组及其新旧成员；其余节点的位置由 render 同步，内容按 revision 判断。
            const ids = new Set();
            changed.forEach(group => {
                ids.add(group.id);
                (group.items || []).forEach(id => ids.add(id));
                (startItems.get(group.id) || []).forEach(id => ids.add(id));
            });
            if (ids.size) window.CanvasEngine.invalidate([...ids]);
            render(); refreshGeneratorInputViews();
            // 保存走空闲队列，避免松手这一帧同步序列化整份画布。
            scheduleSave();
            CanvasGroupMotion.slot(null);
            CanvasGroupMotion.play(before, memberElements(layout));
        }

        return {prepare, badges, begin, live, settle, readingOrder, renderOutput, refreshOutput, sources, media, openMenu, arrange, layoutLimits};
    })();

    // inputs 仍保留不同连接块的相对位置；每个组占用的槽位始终遵从当前组内顺序。
    const platformOriginalSources = orderedSources;
    orderedSources = function (gen, sources) {
        if(Array.isArray(gen.inputs)){
            const available=new Set(sources.map(source=>source.id));
            gen.inputs=[...new Set(gen.inputs.flatMap(id=>available.has(id)?[id]:sources.filter(source=>source.groupId===id).map(source=>source.id)))];
        }
        const ordered = platformOriginalSources(gen, sources);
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
    function platformPreserveInputImages(renderList) {
        return function (list, ...args) {
            const before = CanvasGroupMotion.capture(list?.querySelectorAll('.input-item') || [], el => el.dataset.sourceId);
            const previous = document.createElement('div');
            list?.querySelectorAll('img[data-preview-src]').forEach(img => previous.append(img));
            const result = renderList(list, ...args);
            reuseCanvasNodeImages(previous, list);
            if (list) {
                CanvasGroupMotion.play(before, list.querySelectorAll('.input-item'), {key: el => el.dataset.sourceId});
                CanvasInputOrderMotion.bind(list, args[0]);
            }
            return result;
        };
    }
    renderImageInputList = platformPreserveInputImages(renderImageInputList);
    renderVideoImageInputs = platformPreserveInputImages(renderVideoImageInputs);
    const platformOriginalReplace = window.CanvasEngineBridge.onNodeReplace;
    window.CanvasEngineBridge.onNodeReplace = function (node, previous, fresh) {
        platformOriginalReplace(node, previous, fresh);
        // 引擎重绘前会清除DOM索引，使用生命周期直接提供的旧元素。
        for (const selector of ['.input-list', '.video-img-list']) {
            reuseCanvasNodeImages(previous.querySelector(selector), fresh.querySelector(selector));
        }
    };

    const platformOriginalStart = startNodeDrag;
    startNodeDrag = function (event, node) {
        const wantsUndo = event.button === 0 && !event.altKey && (node.type === 'image' || isCanvasPlatformGroup(node));
        const result = platformOriginalStart(event, node);
        // 单击不拍整画布快照；onNodeDrag 越过拖动阈值时再记录，撤销仍回到拖动前位置。
        if (wantsUndo && dragNode) dragNode.pendingUndo = true;
        if (event.button === 0) platform.begin(event);
        return result;
    };
    const platformOriginalConnect = canConnect;
    canConnect = function (from, to, role = '') {
        const target = nodes.find(n => n.id === to), source = nodes.find(n => n.id === from);
        if (isCanvasPlatformGroup(target) && source && source.id !== target.id) {
            return !target.items?.includes(source.id) && !wouldCreateGeneratorCycle(from, to)
                && (source.type === 'image' || CANVAS_MEDIA_OUTPUT_TYPES.includes(source.type)
                    || ['relight','autoCutout','poseReplicate','colorFidelityFit','depthMap','depthVideo','angle','dwpose','panorama','storyboardMerge'].includes(source.type));
        }
        return platformOriginalConnect(from, to, role);
    };
    // 旧 Output 创建入口与普通编组创建同一种平台组。

    const platformOriginalReorder = reorderInput;
    reorderInput = function (gen, moved, target) {
        const sources = generatorSources(gen);
        if (sources.some(s => (s.id === moved || s.id === target) && s.groupId && s.imageId)) {
            setStatus('请在平台组中拖动图片，连接的生成节点会同步顺序');
            return;
        }
        return platformOriginalReorder(gen, moved, target);
    };

    const originalSyncInputs = syncGeneratorInputs;
    syncGeneratorInputs = function (...args) { platform.prepare(); return originalSyncInputs(...args); };


    return platform;
};
