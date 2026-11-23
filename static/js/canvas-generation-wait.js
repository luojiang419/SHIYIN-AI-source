(function(){
    'use strict';
    const QUEUED = new Set(['queued', 'queueing', 'queuing', 'in_queue', 'waiting', 'waiting_for_capacity']);
    const RUNNING = new Set(['running', 'processing', 'generating', 'rendering', 'finalizing', 'saving', 'succeeded', 'success', 'done']);
    const normalized = value => String(value || '').trim().toLowerCase();
    const escape = value => String(value).replace(/[&<>"']/g, char => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[char]));

    function phase(task={}){
        if(typeof task === 'string') return QUEUED.has(normalized(task)) ? 'queued' : 'running';
        const status = normalized(task.canvasTaskStatus || task.status);
        if(['finalizing', 'saving', 'succeeded', 'success', 'done'].includes(status)) return 'running';
        const upstream = normalized(task.upstream_status);
        if(QUEUED.has(upstream)) return 'queued';
        if(RUNNING.has(upstream)) return 'running';
        if(QUEUED.has(status)) return 'queued';
        const queue = task.queue_info || task.queueInfo || {};
        const queueStatus = normalized(queue.queue_status);
        if(QUEUED.has(queueStatus)) return 'queued';
        if(RUNNING.has(queueStatus)) return 'running';
        if((status === 'pending' || status === 'jimeng_pending') && queue.queue_idx != null && queue.queue_length != null) return 'queued';
        if(RUNNING.has(status)) return 'running';
        return task.queued === true || task.generationPhase === 'queued' ? 'queued' : 'running';
    }
    function labelFor(kind, state){
        const key = state === 'queued' ? 'common.generationQueued' : kind === 'video' ? 'common.generationVideo' : 'common.generationImage';
        const translated = window.StudioI18n?.t?.(key);
        return translated && translated !== key ? translated : state === 'queued' ? '排队中' : kind === 'video' ? '正在生成视频' : '正在生成图片';
    }
    function art(kind, state){
        // 无动态 ID，重复渲染保持相同标记，多个格子不会串用 SVG 资源。
        const scene = kind === 'video'
            ? '<rect x="134" y="73" width="42" height="36" rx="8" class="generation-wait__scene"/><path d="M178 83l13-7v30l-13-7"/>'
            : '<rect x="133" y="69" width="54" height="44" rx="8" class="generation-wait__scene"/><circle cx="171" cy="81" r="3"/><path d="M138 106l13-15 10 10 7-8 13 13"/>';
        const content = state === 'queued'
            ? '<g class="generation-wait__lines"><rect x="123" y="52" width="74" height="57" rx="11" opacity=".22"/><rect x="116" y="63" width="88" height="62" rx="12" class="generation-wait__waiting-card"/><path d="M128 80h35m-35 7h19" opacity=".3"/><path d="M114 137h92" opacity=".25"/><circle cx="160" cy="137" r="2" class="generation-wait__waiting-point"/></g><g class="generation-wait__dots"><circle cx="148" cy="107" r="2.3"/><circle cx="160" cy="107" r="2.3"/><circle cx="172" cy="107" r="2.3"/></g>'
            : `<g class="generation-wait__lines"><rect x="104" y="52" width="112" height="78" rx="15" opacity=".22"/><rect x="104" y="52" width="112" height="78" rx="15" class="generation-wait__frame"/><rect x="96" y="44" width="128" height="94" rx="21" class="generation-wait__outer-frame"/><ellipse cx="160" cy="91" rx="86" ry="24" transform="rotate(-26 160 91)" opacity=".22"/><g class="generation-wait__orbit"><circle cx="75" cy="91" r="3" class="generation-wait__point"/><circle cx="245" cy="91" r="2" class="generation-wait__point" opacity=".55"/></g><g class="generation-wait__breathe">${scene}</g><path d="M80 58v8m-4-4h8M235 120v6m-3-3h6" opacity=".45"/></g>`;
        return `<svg class="generation-wait__art" viewBox="0 0 320 190" fill="none" aria-hidden="true" focusable="false">${content}</svg>`;
    }
    function markup(options={}){
        const kind = options.kind === 'video' ? 'video' : 'image';
        const state = options.phase === 'queued' ? 'queued' : 'running';
        const label = escape(labelFor(kind, state));
        return `<div class="generation-wait" data-generation-phase="${state}" data-generation-kind="${kind}" role="img" aria-label="${label}">${art(kind, state)}<span class="generation-wait__label">${label}</span></div>`;
    }
    function update(element, state){
        if(!element || !['queued', 'running'].includes(state) || element.dataset.generationPhase === state) return false;
        const kind = element.dataset.generationKind === 'video' ? 'video' : 'image';
        const label = labelFor(kind, state);
        element.dataset.generationPhase = state;
        element.setAttribute('aria-label', label);
        element.innerHTML = `${art(kind, state)}<span class="generation-wait__label">${escape(label)}</span>`;
        return true;
    }
    window.CanvasGenerationWait = Object.freeze({phase, markup, update});
})();
