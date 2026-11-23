(function(){
    'use strict';
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    const easing = 'cubic-bezier(.22,1,.36,1)';
    const exitEasing = 'cubic-bezier(.4,0,1,1)';
    const animations = new Map();
    const closing = new WeakMap();
    const preparedDialogs = new WeakSet();
    const scrolls = new Map();

    function animate(element, frames, options = {}) {
        if(!element) return null;
        animations.get(element)?.cancel();
        if(preference.matches || !element.animate) return null;
        const animation = element.animate(frames, {duration:280, easing, ...options});
        animations.set(element, animation);
        animation.finished.then(() => {
            if(animations.get(element) === animation) animations.delete(element);
        }).catch(() => {
            if(animations.get(element) === animation) animations.delete(element);
        });
        return animation;
    }

    function cancel(element) {
        animations.get(element)?.cancel();
        animations.delete(element);
    }

    function enter(element, direction = 1) {
        if(!element?.getClientRects().length) return null;
        return animate(element, [
            {opacity:0, transform:`translateY(${direction * 10}px)`},
            {opacity:1, transform:'translateY(0)'},
        ]);
    }

    function switchPreview(element, direction = 1) {
        if(!element?.getClientRects().length) return null;
        return animate(element, [
            {opacity:.35, transform:`translateX(${direction < 0 ? -12 : 12}px)`},
            {opacity:1, transform:'translateX(0)'},
        ], {duration:320});
    }

    function openDialog(dialog) {
        if(!dialog) return;
        const pending = closing.get(dialog);
        if(pending) {
            closing.delete(dialog);
            pending.cancel();
            dialog.classList.remove('ec-motion-closing');
        }
        if(!preparedDialogs.has(dialog)) {
            preparedDialogs.add(dialog);
            dialog.addEventListener('cancel', event => {
                event.preventDefault();
                closeDialog(dialog);
            });
        }
        if(!dialog.open) dialog.showModal();
        enter(dialog);
    }

    function closeDialog(dialog, returnValue) {
        if(!dialog?.open || closing.has(dialog)) return;
        animations.get(dialog)?.cancel();
        const finish = () => {
            dialog.classList.remove('ec-motion-closing');
            if(dialog.open) {
                if(returnValue === undefined) dialog.close();
                else dialog.close(returnValue);
            }
        };
        if(preference.matches) { finish(); return; }
        dialog.classList.add('ec-motion-closing');
        const animation = animate(dialog, [
            {opacity:1, transform:'translateY(0) scale(1)'},
            {opacity:0, transform:'translateY(8px) scale(.985)'},
        ], {duration:160, easing:exitEasing, fill:'forwards'});
        if(!animation) { finish(); return; }
        closing.set(dialog, animation);
        animation.finished.then(() => {
            if(closing.get(dialog) !== animation) return;
            closing.delete(dialog);
            finish();
            animation.cancel();
        }).catch(() => {});
    }

    function reveal(element, visible) {
        if(!element) return;
        // 逻辑状态立即切换；仅视觉退出延后，重复打开会取消尚未完成的退出。
        const previous = closing.get(element);
        closing.delete(element);
        previous?.cancel();
        if(visible) {
            element.classList.remove('hidden');
            animate(element, [{opacity:0}, {opacity:1}], {duration:220});
        } else {
            const animation = animate(element, [{opacity:1}, {opacity:0}], {duration:160});
            if(!animation) { element.classList.add('hidden'); return; }
            closing.set(element, animation);
            animation.finished.then(() => {
                if(closing.get(element) !== animation) return;
                closing.delete(element);
                element.classList.add('hidden');
            }).catch(() => {});
        }
    }

    function collapse(element, mutate) {
        if(!element) { mutate(); return; }
        const from = element.getBoundingClientRect().height;
        animations.get(element)?.cancel();
        mutate();
        const to = element.getBoundingClientRect().height;
        animate(element, [{height:`${from}px`, overflow:'hidden'}, {height:`${to}px`, overflow:'hidden'}]);
    }

    // 滚动与 CSS 使用同一三次贝塞尔曲线；按 x 求参数，再取 y。
    function bezier(progress) {
        const sample = (t, a, b) => 3 * (1-t) ** 2 * t * a + 3 * (1-t) * t * t * b + t ** 3;
        let low = 0, high = 1;
        for(let i = 0; i < 14; i++) {
            const mid = (low + high) / 2;
            if(sample(mid, .22, .36) < progress) low = mid;
            else high = mid;
        }
        return progress >= 1 ? 1 : sample((low + high) / 2, 1, 1);
    }

    function stopScroll(element) {
        const job = scrolls.get(element);
        if(job) cancelAnimationFrame(job.frame);
        scrolls.delete(element);
    }

    function scrollTo(element, options = {}) {
        if(!element) return;
        stopScroll(element);
        const left = Math.max(0, Math.min(options.left ?? element.scrollLeft, element.scrollWidth - element.clientWidth));
        const top = Math.max(0, Math.min(options.top ?? element.scrollTop, element.scrollHeight - element.clientHeight));
        const fromLeft = element.scrollLeft, fromTop = element.scrollTop;
        const write = (x, y) => element.scrollTo({left:x, top:y, behavior:'instant'});
        if(preference.matches || options.behavior === 'instant') { write(left, top); return; }
        if(Math.abs(left-fromLeft) + Math.abs(top-fromTop) < 1) return;
        const start = performance.now();
        const job = {left, top, frame:0};
        const tick = now => {
            const progress = Math.min(1, (now-start) / 320);
            const amount = bezier(progress);
            write(fromLeft + (left-fromLeft) * amount, fromTop + (top-fromTop) * amount);
            if(progress < 1) job.frame = requestAnimationFrame(tick);
            else scrolls.delete(element);
        };
        scrolls.set(element, job);
        job.frame = requestAnimationFrame(tick);
    }

    function scrollIntoView(element) {
        if(!element) return;
        for(let parent = element.parentElement; parent; parent = parent.parentElement) {
            if(!/(auto|scroll)/.test(getComputedStyle(parent).overflowY) || parent.scrollHeight <= parent.clientHeight) continue;
            const box = element.getBoundingClientRect(), viewport = parent.getBoundingClientRect();
            const delta = box.top < viewport.top ? box.top-viewport.top : box.bottom > viewport.bottom ? box.bottom-viewport.bottom : 0;
            if(delta) scrollTo(parent, {top:parent.scrollTop+delta});
        }
    }

    function scrollTarget(start, dx, dy) {
        for(let node = start; node; node = node.parentElement) {
            const style = getComputedStyle(node);
            const horizontal = Math.abs(dx) > Math.abs(dy);
            const overflow = horizontal ? style.overflowX : style.overflowY;
            const position = horizontal ? node.scrollLeft : node.scrollTop;
            const max = horizontal ? node.scrollWidth-node.clientWidth : node.scrollHeight-node.clientHeight;
            const delta = horizontal ? dx : dy;
            if(!/(auto|scroll)/.test(overflow) || max < 1) continue;
            if(delta < 0 ? position > 0 : position < max-1) return node;
            if((horizontal ? style.overscrollBehaviorX : style.overscrollBehaviorY) !== 'auto') return null;
        }
        return null;
    }

    document.addEventListener('wheel', event => {
        if(event.defaultPrevented || !event.cancelable || preference.matches || event.ctrlKey || event.metaKey) return;
        const target = event.target instanceof Element ? event.target : null;
        if(!target || target.closest('input,textarea,select,[contenteditable="true"],[role="slider"]')) return;
        // 触控板的小幅连续输入沿用系统惯性；鼠标滚轮走贝塞尔补间。
        if(event.deltaMode === 0 && Math.max(Math.abs(event.deltaX), Math.abs(event.deltaY)) < 40) { stopAllScrolls(); return; }
        const unit = event.deltaMode === 1 ? 20 : event.deltaMode === 2 ? innerHeight : 1;
        const dx = (event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX) * unit;
        const dy = (event.shiftKey && !event.deltaX ? 0 : event.deltaY) * unit;
        const element = scrollTarget(target, dx, dy);
        if(!element) return;
        event.preventDefault();
        const pending = scrolls.get(element);
        scrollTo(element, {left:(pending?.left ?? element.scrollLeft)+dx, top:(pending?.top ?? element.scrollTop)+dy});
    }, {passive:false});

    const stopAllScrolls = () => { for(const element of scrolls.keys()) stopScroll(element); };
    document.addEventListener('pointerdown', stopAllScrolls, {capture:true, passive:true});
    document.addEventListener('keydown', stopAllScrolls, {capture:true});
    preference.addEventListener('change', () => {
        stopAllScrolls();
        if(preference.matches) for(const animation of animations.values()) animation.finish();
    });

    // method=dialog 的关闭按钮保持原生表单语义，业务提交仍由原处理器负责。
    document.addEventListener('click', event => {
        const button = event.target.closest?.('button[value="cancel"]');
        const dialog = button?.closest('dialog');
        if(!dialog) return;
        event.preventDefault();
        closeDialog(dialog, button.value);
    });

    document.addEventListener('click', event => {
        const summary = event.target.closest?.('summary');
        const details = summary?.parentElement;
        if(event.defaultPrevented || details?.tagName !== 'DETAILS') return;
        event.preventDefault();
        collapse(details, () => { details.open = !details.open; });
    });

    window.EcommerceMotion = {enter, switchPreview, animate, cancel, openDialog, closeDialog, reveal, collapse, scrollTo, scrollIntoView};
})();
