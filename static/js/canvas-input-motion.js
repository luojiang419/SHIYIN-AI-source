/* 独立连线输入的指针排序：保留原缩略图和连接，仅调整当前功能节点的inputs。 */
const CanvasInputOrderMotion = (() => {
    let active = null;
    const settling = new Set();
    const key = el => el.dataset.sourceId;
    const items = list => [...list.querySelectorAll('.input-item')];
    const independent = source => source?.refs?.length && !(source.groupId && source.imageId);

    function paint(session) {
        const byId = new Map(items(session.list).map(el => [key(el), el]));
        (session.node.inputs || []).forEach(id => { if (byId.has(id)) session.list.append(byId.get(id)); });
        items(session.list).forEach((el, index) => {
            const source = session.sources.get(key(el));
            el.querySelector('.input-index').textContent = index + 1;
            if (!el.classList.contains('video-input-item')) return;
            const kind = mediaKindForRef(source?.refs?.[0] || {});
            el.querySelector('.input-label').textContent = `${kind === 'video' ? '视频' : kind === 'audio' ? '音频' : '图'}${index + 1}`;
            let label = el.querySelector('.video-frame-label');
            const frame = kind === 'image' && session.node.useFrameRoles && index < 2;
            if (frame) {
                if (!label) { label = document.createElement('div'); label.className = 'video-frame-label'; el.append(label); }
                label.textContent = tr(index === 0 ? 'canvas.videoRoleFirstFrame' : 'canvas.videoRoleLastFrame');
            } else label?.remove();
        });
    }

    function ghostAt(session, x, y) {
        session.x = x - session.grabX;
        session.y = y - session.grabY;
        session.ghost.style.transform = `translate(${session.x}px,${session.y}px)`;
    }

    // list为定位父元素；offset坐标不受正在进行的FLIP动画影响。
    function slotRect(el, list) {
        const parent = list.getBoundingClientRect();
        const scale = parent.width / (list.offsetWidth || parent.width);
        return {x: parent.x + (el.offsetLeft + list.clientLeft) * scale,
            y: parent.y + (el.offsetTop + list.clientTop) * scale,
            w: el.offsetWidth * scale, h: el.offsetHeight * scale};
    }

    function inside(session, x, y) {
        const r = session.list.getBoundingClientRect();
        return x >= r.left - 18 && x <= r.right + 18 && y >= r.top - 18 && y <= r.bottom + 18;
    }

    function reorder(session, x, y) {
        if (!session.list.isConnected) return finish(false);
        if (!inside(session, x, y)) return;
        const movable = items(session.list).filter(el => independent(session.sources.get(key(el))));
        const cx = x - session.grabX + session.width / 2, cy = y - session.grabY + session.height / 2;
        const target = movable.reduce((best, el) => {
            const r = slotRect(el, session.list), distance = Math.hypot(cx - r.x - r.w / 2, cy - r.y - r.h / 2);
            return !best || distance < best.distance ? {el, distance} : best;
        }, null)?.el;
        if (!target || key(target) === session.id) return;
        const ids = movable.map(key), from = ids.indexOf(session.id), to = ids.indexOf(key(target));
        ids.splice(to, 0, ids.splice(from, 1)[0]);
        const before = CanvasGroupMotion.capture(items(session.list), key);
        let index = 0;
        // 来自平台组的槽位及提示词位置保持原样。
        const allowed = new Set(ids);
        session.node.inputs = session.node.inputs.map(id => allowed.has(id) ? ids[index++] : id);
        paint(session);
        const number = items(session.list).findIndex(el => key(el) === session.id) + 1;
        session.ghost.querySelector('.input-index').textContent = number;
        if (session.item.classList.contains('video-input-item')) {
            session.ghost.querySelector('.input-label').textContent = session.item.querySelector('.input-label').textContent;
            const frame = session.item.querySelector('.video-frame-label');
            const ghostFrame = session.ghost.querySelector('.video-frame-label');
            if (frame && ghostFrame) ghostFrame.textContent = frame.textContent;
            else if (frame) session.ghost.firstElementChild.append(frame.cloneNode(true));
            else ghostFrame?.remove();
        }
        CanvasGroupMotion.play(before, items(session.list), {key, skip: session.id});
    }

    function lift(session) {
        for (const entry of settling) entry.cancel();
        session.started = true;
        session.before = cloneClassicHistoryValue(serializableCanvasNode(session.node));
        session.transaction = beginClassicHistoryTransaction('input-reorder');
        const r = session.item.getBoundingClientRect();
        const ghost = document.createElement('div');
        ghost.className = 'canvas-input-ghost';
        ghost.setAttribute('aria-hidden', 'true');
        const card = session.item.cloneNode(true);
        card.classList.remove('canvas-group-moving');
        card.classList.add('canvas-group-dragging');
        card.style.width = `${session.item.offsetWidth}px`;
        card.style.height = `${session.item.offsetHeight}px`;
        card.style.transformOrigin = '0 0';
        card.style.transform = `scale(${r.width / session.item.offsetWidth})`;
        ghost.style.width = `${r.width}px`; ghost.style.height = `${r.height}px`;
        ghost.append(card); document.documentElement.append(ghost);
        session.width = r.width; session.height = r.height; session.ghost = ghost;
        card.style.setProperty('--grab-x', `${session.grabX / r.width * 100}%`);
        card.style.setProperty('--grab-y', `${session.grabY / r.height * 100}%`);
        session.item.classList.add('canvas-input-held');
        ghostAt(session, session.startX, session.startY);
        internalDrag = true;
    }

    function move(event) {
        const session = active;
        if (!session || event.pointerId !== session.pointerId) return;
        event.preventDefault();
        if (!session.started && Math.hypot(event.clientX - session.startX, event.clientY - session.startY) < 4) return;
        if (!session.started) lift(session);
        ghostAt(session, event.clientX, event.clientY);
        session.lastX = event.clientX; session.lastY = event.clientY;
        if (!session.frame) session.frame = requestAnimationFrame(() => {
            session.frame = 0;
            if (active === session) reorder(session, session.lastX, session.lastY);
        });
    }

    function finish(commit) {
        const session = active;
        if (!session) return;
        active = null;
        cancelAnimationFrame(session.frame);
        document.removeEventListener('pointermove', move, true);
        document.removeEventListener('pointerup', up, true);
        document.removeEventListener('pointercancel', cancel, true);
        document.removeEventListener('keydown', escape, true);
        window.removeEventListener('blur', cancel);
        if (session.list.hasPointerCapture?.(session.pointerId)) session.list.releasePointerCapture(session.pointerId);
        if (!session.started) return;
        const changed = JSON.stringify(session.original) !== JSON.stringify(session.node.inputs);
        if (!commit) {
            const before = CanvasGroupMotion.capture(items(session.list), key);
            session.node.inputs = session.original.slice();
            paint(session);
            CanvasGroupMotion.play(before, items(session.list), {key, skip: session.id});
        }
        internalDrag = false;
        if (commit && changed) {
            commitClassicHistoryTransaction(session.transaction, {replacedNodes: [{id: session.node.id,
                before: session.before, after: cloneClassicHistoryValue(serializableCanvasNode(session.node))}]});
        }
        if (changed) { scheduleSave(); saveCanvas(); }
        const cleanup = () => { session.item.classList.remove('canvas-input-held'); session.ghost.remove(); };
        if (!session.item.isConnected || CanvasGroupMotion.reduced) { cleanup(); return; }
        const r = slotRect(session.item, session.list);
        const animation = session.ghost.animate([
            {transform: `translate(${session.x}px,${session.y}px)`, opacity: 1},
            {transform: `translate(${r.x}px,${r.y}px)`, opacity: 1},
        ], {duration: 230, easing: CanvasGroupMotion.easing, fill: 'forwards'});
        settling.add(animation);
        animation.finished.catch(() => {}).then(() => { settling.delete(animation); cleanup(); });
    }

    function up(event) {
        if (!active || event.pointerId !== active.pointerId) return;
        if (active.started) reorder(active, event.clientX, event.clientY);
        finish(active?.started && inside(active, event.clientX, event.clientY));
    }
    function cancel() { finish(false); }
    function escape(event) {
        if (event.key !== 'Escape') return;
        event.preventDefault(); event.stopPropagation(); finish(false);
    }

    function bind(list, node) {
        if (!list || !node) return;
        if (active?.list === list && !active.item.isConnected) finish(false);
        list._inputOrderNode = node;
        const sources = new Map(generatorSources(node).map(source => [source.id, source]));
        items(list).forEach(el => {
            if (!independent(sources.get(key(el)))) return;
            el.draggable = false;
            el.ondragstart = event => event.preventDefault();
        });
        if (list.classList.contains('canvas-input-enabled')) return;
        list.classList.add('canvas-input-enabled');
        list.addEventListener('pointerdown', event => {
            if (event.button !== 0 || event.isPrimary === false) return;
            const item = event.target.closest('.input-item');
            const currentNode = list._inputOrderNode;
            const currentSources = new Map(generatorSources(currentNode).map(source => [source.id, source]));
            if (!item || !independent(currentSources.get(key(item))) || items(list).filter(el => independent(currentSources.get(key(el)))).length < 2) return;
            event.preventDefault(); event.stopPropagation();
            finish(false);
            const r = item.getBoundingClientRect();
            active = {list, node: currentNode, item, id: key(item), sources: currentSources,
                original: (currentNode.inputs || []).slice(), pointerId: event.pointerId,
                startX: event.clientX, startY: event.clientY, grabX: event.clientX - r.x, grabY: event.clientY - r.y};
            list.setPointerCapture(event.pointerId);
            document.addEventListener('pointermove', move, {capture: true, passive: false});
            document.addEventListener('pointerup', up, true);
            document.addEventListener('pointercancel', cancel, true);
            document.addEventListener('keydown', escape, true);
            window.addEventListener('blur', cancel);
        });
    }
    matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => {
        if (CanvasGroupMotion.reduced) for (const animation of settling) animation.cancel();
    });
    return {bind};
})();
