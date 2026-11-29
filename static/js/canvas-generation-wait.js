(function(){
    'use strict';
    const QUEUED = new Set(['queued', 'queueing', 'queuing', 'in_queue', 'waiting', 'waiting_for_capacity']);
    const RUNNING = new Set(['running', 'processing', 'generating', 'rendering', 'finalizing', 'saving', 'succeeded', 'success', 'done']);
    const normalized = value => String(value || '').trim().toLowerCase();
    const escape = value => String(value).replace(/[&<>"']/g, char => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[char]));
    function sourceFor(task){
        const raw = task.raw || task.submission_response || task;
        return raw.task || raw.body || raw.data || raw;
    }

    function phase(task={}){
        if(typeof task === 'string') return QUEUED.has(normalized(task)) ? 'queued' : 'running';
        const status = normalized(task.canvasTaskStatus || task.status);
        if(['finalizing', 'saving', 'succeeded', 'success', 'done'].includes(status)) return 'running';
        const source = sourceFor(task);
        const upstream = normalized(task.upstream_status || source.taskStatus || source.task_status || source.status);
        // LinkFox V3 任务状态 1=排队、2=生成；与 resultList 单条结果的数字状态不同。
        if(task.provider_id === 'linkfox' && ['1', '2'].includes(upstream)) return upstream === '1' ? 'queued' : 'running';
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
    const number = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
    const timestamp = value => {
        const numeric = number(value);
        return numeric !== null ? (numeric < 1e12 ? numeric * 1000 : numeric) : (Date.parse(value) || null);
    };
    function progress(task={}, startedAt=Date.now()){
        // 现有任务轮询透传上游原始响应；这里按返回字段识别能力，不按模型名称猜测进度。
        const source = sourceFor(task);
        const timing = source.sampling_timing || task.sampling_timing || {};
        const detail = typeof source.progress === 'object' && source.progress ? source.progress : {};
        const finalizing = ['finalizing', 'saving'].includes(normalized(task.status));
        const state = phase({...task, upstream_status:task.upstream_status || source.status});
        const stage = finalizing ? 'save' : state === 'queued' ? 'queued' : normalized(timing.stage || source.stage || source.phase);
        const total = number(timing.total_steps ?? source.total_steps ?? source.total_stages ?? detail.total);
        const completed = number(timing.completed_steps ?? source.current_step ?? source.current_stage ?? detail.current);
        const remaining = number(source.estimated_remaining_seconds ?? source.remaining_seconds ?? detail.estimated_remaining_seconds);
        const observedAt = timestamp(source.eta_updated_at) || timestamp(task.updated_at) || Date.now();
        const deadline = timestamp(timing.estimated_completion_at || source.estimated_completion_at)
            || (remaining !== null && remaining >= 0 ? observedAt + remaining * 1000 : null);
        const percent = number(detail.percent ?? source.progress_percent ?? (typeof source.progress === 'object' ? null : source.progress));
        const outputs = source.videoProgress || {};
        return {
            stage, total, completed,
            completedOutputs:number(outputs.completedCount), totalOutputs:number(outputs.totalCount),
            percent:percent !== null && percent >= 0 && percent <= 100 ? percent : null,
            deadline:finalizing || state === 'queued' && timing.stage ? null : deadline,
            observedAt, relativeEstimate:remaining !== null, zeroEstimate:remaining === 0,
            startedAt:timestamp(task.created_at) || startedAt,
            queuePosition:number(source.queue_position ?? source.queue_info?.queue_idx)
        };
    }
    function duration(seconds){
        const value = Math.max(0, Math.floor(seconds));
        return value >= 60 ? `${Math.floor(value / 60)}分${String(value % 60).padStart(2, '0')}秒` : `${value}秒`;
    }
    function presentation(data, now=Date.now()){
        if(!data) return null;
        const stageNames = {queued:'排队中', sample:'首步采样', decode:'解码音画', save:'合成保存', encode:'编码素材', preparing:'准备素材'};
        const steps = data.total > 0 && data.completed !== null && data.completed >= 0 && data.completed <= data.total;
        const sampling = !data.stage || data.stage === 'sample';
        const batch = data.totalOutputs > 0 && data.completedOutputs !== null;
        const stage = batch ? `视频进度 ${data.completedOutputs}/${data.totalOutputs}` : sampling && steps ? `当前阶段 ${data.completed}/${data.total}`
            : `当前阶段 · ${stageNames[data.stage] || (data.percent !== null ? `生成中 ${Math.round(data.percent)}%` : '生成中')}`;
        const stale = data.relativeEstimate && now - data.observedAt > 90000;
        const remaining = data.deadline ? (data.deadline - now) / 1000 : null;
        return {
            stage,
            elapsed:`已用 ${duration((now - data.startedAt) / 1000)}`,
            estimate:stale ? '正在同步预计时间' : data.zeroEstimate ? '正在收尾，等待状态更新' : remaining !== null ? remaining > 0 ? `预计还需 ${duration(Math.ceil(remaining))}` : '用时超过预估，仍在处理'
                : data.stage === 'sample' ? '正在估算完成时间' : ''
        };
    }
    function progressMarkup(data){
        const view = presentation(data);
        return view ? `<div class="generation-wait__progress"><span data-wait-stage>${escape(view.stage)}</span><span data-wait-elapsed>${escape(view.elapsed)}</span><span data-wait-estimate${view.estimate ? '' : ' hidden'}>${escape(view.estimate)}</span></div>` : '';
    }
    function refresh(element, now=Date.now()){
        if(!element?.dataset.generationProgress) return;
        const view = presentation(JSON.parse(element.dataset.generationProgress), now);
        for(const name of ['stage', 'elapsed', 'estimate']){
            const target = element.querySelector(`[data-wait-${name}]`);
            if(target.textContent !== view[name]) target.textContent = view[name];
            target.hidden = !view[name];
        }
    }
    function refreshAll(root=document){
        root.querySelectorAll('.generation-wait[data-generation-progress]').forEach(element => refresh(element));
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
        const data = kind === 'video' ? options.progress : null;
        const attributes = data ? ` data-generation-progress="${escape(JSON.stringify(data))}"` : '';
        return `<div class="generation-wait" data-generation-phase="${state}" data-generation-kind="${kind}"${attributes} role="img" aria-label="${label}">${art(kind, state)}${progressMarkup(data)}<span class="generation-wait__label">${label}</span></div>`;
    }
    function update(element, state, data){
        if(!element || !['queued', 'running'].includes(state)) return false;
        const kind = element.dataset.generationKind === 'video' ? 'video' : 'image';
        const changed = element.dataset.generationPhase !== state;
        const label = labelFor(kind, state);
        if(changed){
            element.dataset.generationPhase = state;
            element.innerHTML = `${art(kind, state)}${progressMarkup(data)}<span class="generation-wait__label">${escape(label)}</span>`;
        }
        if(kind === 'video' && data){
            element.dataset.generationProgress = JSON.stringify(data);
            if(!element.querySelector('.generation-wait__progress')) element.insertAdjacentHTML('beforeend', progressMarkup(data));
            refresh(element);
            const view = presentation(data);
            element.setAttribute('aria-label', [label, view.stage, view.elapsed, view.estimate].filter(Boolean).join('，'));
        } else if(changed) element.setAttribute('aria-label', label);
        return changed;
    }
    window.CanvasGenerationWait = Object.freeze({phase, markup, update, progress, presentation, refresh, refreshAll});
})();
