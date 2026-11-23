/* 平台组的可中断位移动画；模型坐标即时更新，动画仅作用于呈现层。 */
const CanvasGroupMotion = (() => {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const running = new Map();
    const easing = 'cubic-bezier(.22,.78,.22,1)';

    function capture(elements, key = el => el.dataset.id) {
        return new Map([...elements].map(el => [key(el), el.getBoundingClientRect()]));
    }

    function play(before, elements, {skip = '', key = el => el.dataset.id} = {}) {
        for (const el of elements) {
            const id = key(el), old = before.get(id);
            if (!old || id === skip || !el.isConnected) continue;
            const active = running.get(el);
            // before 已记录动画的当前位置，取消旧动画后从该位置接续。
            active?.cancel();
            if (reduced.matches) continue;
            const target = el.getBoundingClientRect();
            const visualScale = target.width / (el.offsetWidth || target.width || 1);
            const dx = (old.x - target.x) / visualScale;
            const dy = (old.y - target.y) / visualScale;
            const distance = Math.hypot(old.x - target.x, old.y - target.y);
            if (distance < .6) continue;
            el.classList.add('canvas-group-moving');
            // 只动画 transform 以留在合成线程；filter:blur 会让带大阴影的节点每帧重新光栅化。
            const animation = el.animate([
                {transform: `translate(${dx}px,${dy}px)`, offset: 0},
                {transform: `translate(${dx * .6}px,${dy * .6}px)`, offset: .24},
                {transform: 'translate(0px,0px)', offset: 1},
            ], {duration: 280 + Math.min(100, distance * .25), easing});
            running.set(el, animation);
            animation.finished.catch(() => {}).then(() => {
                if (running.get(el) !== animation) return;
                running.delete(el);
                el.classList.remove('canvas-group-moving');
            });
        }
    }

    function begin(node, event) {
        const el = canvasNodeDomIndex.get(node.id);
        if (!el) return;
        running.get(el)?.cancel();
        const rect = el.getBoundingClientRect();
        el.style.setProperty('--grab-x', `${Math.max(0, Math.min(100, (event.clientX - rect.x) / rect.width * 100))}%`);
        el.style.setProperty('--grab-y', `${Math.max(0, Math.min(100, (event.clientY - rect.y) / rect.height * 100))}%`);
        el.classList.add('canvas-group-dragging');
    }

    function slot(group, index) {
        const parent = group && canvasNodeDomIndex.get(group.id);
        nodesEl.querySelectorAll('.canvas-group-slot').forEach(el => {
            if (el.parentElement !== parent) el.remove();
        });
        if (!parent) return;
        let el = parent.querySelector('.canvas-group-slot');
        if (!el) {
            el = document.createElement('div');
            el.className = 'canvas-group-slot';
            el.setAttribute('aria-hidden', 'true');
            parent.append(el);
        }
        const count = (group.items || []).filter(id => nodes.some(n => n.id === id && n.type === 'image')).length;
        const columns = Math.max(1, Math.ceil(Math.sqrt(count)));
        el.style.left = `${24 + index % columns * 268}px`;
        el.style.top = `${58 + Math.floor(index / columns) * 268}px`;
    }

    reduced.addEventListener('change', () => {
        if (reduced.matches) for (const animation of running.values()) animation.cancel();
    });
    return {capture, play, begin, slot, easing, get reduced() { return reduced.matches; }};
})();
