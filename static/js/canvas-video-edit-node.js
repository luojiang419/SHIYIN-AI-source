(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.CanvasVideoEditNode = api;
    }
})(typeof window !== 'undefined' ? window : globalThis, function () {
    'use strict';

    const MIN_CLIP_DURATION = 0.1;
    const MIN_SPEED = 0.25;
    const MAX_SPEED = 4.0;
    const probeCache = new Map();
    const pendingProbes = new Map();
    const waveformCache = new Map();
    const pendingWaveforms = new Map();

    function escapeHtml(text) {
        return String(text == null ? '' : text).replace(/[&<>"']/g, ch => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;',
        }[ch]));
    }

    function uid(prefix = 'vclip') {
        return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    }

    function finiteNumber(value, fallback = 0) {
        const num = Number(value);
        return Number.isFinite(num) ? num : fallback;
    }

    function clamp(value, min, max) {
        return Math.min(max, Math.max(min, value));
    }

    function formatTimecode(seconds) {
        const safe = Math.max(0, finiteNumber(seconds, 0));
        const mins = Math.floor(safe / 60);
        const secs = Math.floor(safe % 60);
        const hundredths = Math.floor((safe - Math.floor(safe)) * 100);
        return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`;
    }

    function formatShortDuration(seconds) {
        const safe = finiteNumber(seconds, 0);
        if (safe <= 0) return '--';
        if (safe < 60) return `${safe.toFixed(1)}s`;
        const mins = Math.floor(safe / 60);
        const secs = Math.round(safe % 60);
        return `${mins}:${String(secs).padStart(2, '0')}`;
    }

    function clipOutputDuration(clip) {
        const sourceDur = Math.max(MIN_CLIP_DURATION, finiteNumber(clip?.sourceDuration, 5));
        const inPt = clamp(finiteNumber(clip?.inPoint, 0), 0, Math.max(0, sourceDur - MIN_CLIP_DURATION));
        const rawOut = clip?.outPoint == null ? sourceDur : finiteNumber(clip.outPoint, sourceDur);
        const outPt = clamp(rawOut, inPt + MIN_CLIP_DURATION, sourceDur);
        const speed = clamp(finiteNumber(clip?.speed, 1) || 1, MIN_SPEED, MAX_SPEED);
        return Math.max(MIN_CLIP_DURATION / MAX_SPEED, (outPt - inPt) / speed);
    }

    function createClipFromMedia(media, overrides = {}) {
        const meta = media?.meta || probeCache.get(media?.url) || null;
        const sourceDuration = Math.max(
            MIN_CLIP_DURATION,
            finiteNumber(overrides.sourceDuration ?? media?.duration ?? meta?.duration, 5)
        );
        const inPoint = clamp(finiteNumber(overrides.inPoint, 0), 0, Math.max(0, sourceDuration - MIN_CLIP_DURATION));
        const outPoint = clamp(
            overrides.outPoint == null ? sourceDuration : finiteNumber(overrides.outPoint, sourceDuration),
            inPoint + MIN_CLIP_DURATION,
            sourceDuration
        );
        return {
            id: overrides.id || uid('clip'),
            mediaId: String(media?.id || media?.url || ''),
            sourceUrl: String(media?.url || overrides.sourceUrl || ''),
            name: String(overrides.name || media?.name || '视频片段'),
            sourceDuration,
            inPoint,
            outPoint,
            speed: clamp(finiteNumber(overrides.speed, 1) || 1, MIN_SPEED, MAX_SPEED),
            volume: clamp(finiteNumber(overrides.volume, 1), 0, 2),
            muted: Boolean(overrides.muted),
            width: finiteNumber(media?.width ?? meta?.width, 0),
            height: finiteNumber(media?.height ?? meta?.height, 0),
            hasAudio: Boolean(media?.audio ?? meta?.audio ?? true),
            mediaKind: String(overrides.mediaKind || media?.mediaKind || media?.media_kind || meta?.media_kind || 'video'),
            previewUrl: String(overrides.previewUrl || media?.previewUrl || media?.preview_url || media?.url || overrides.sourceUrl || ''),
            videoCodec: String(media?.videoCodec || media?.video_codec || meta?.video_codec || ''),
            audioCodec: String(media?.audioCodec || media?.audio_codec || meta?.audio_codec || ''),
            inPlace: Boolean(overrides.inPlace ?? media?.inPlace ?? media?.in_place),
        };
    }

    function createAudioClipFromMedia(media, startTime = 0, overrides = {}) {
        const base = createClipFromMedia(media, { ...overrides, mediaKind: 'audio' });
        return {
            ...base,
            id: overrides.id || uid('aclip'),
            startTime: Math.max(0, finiteNumber(startTime, 0)),
            hasAudio: true,
        };
    }

    function splitAudioClipAtTime(audioClips, clipId, time) {
        const index = (audioClips || []).findIndex(c => c.id === clipId);
        if (index < 0) return null;
        const clip = audioClips[index];
        const outDur = clipOutputDuration(clip);
        const start = finiteNumber(clip.startTime, 0);
        const end = start + outDur;
        if (time <= start + MIN_CLIP_DURATION || time >= end - MIN_CLIP_DURATION) return null;
        const localTime = time - start;
        const splitSource = clamp(clip.inPoint + localTime * (clip.speed || 1), clip.inPoint + MIN_CLIP_DURATION, clip.outPoint - MIN_CLIP_DURATION);
        const left = { ...clip, outPoint: Number(splitSource.toFixed(4)) };
        const right = {
            ...clip,
            id: uid('aclip'),
            startTime: Number(time.toFixed(4)),
            inPoint: Number(splitSource.toFixed(4)),
        };
        const next = audioClips.slice();
        next.splice(index, 1, left, right);
        return { audioClips: next, selectedId: right.id };
    }

    function trimAudioClip(audioClips, index, edge, deltaSourceSeconds) {
        if (!Array.isArray(audioClips) || index < 0 || index >= audioClips.length) return audioClips;
        const clip = audioClips[index];
        const sourceDur = Math.max(MIN_CLIP_DURATION, finiteNumber(clip.sourceDuration, 5));
        const speed = clamp(finiteNumber(clip.speed, 1) || 1, MIN_SPEED, MAX_SPEED);
        let inPoint = finiteNumber(clip.inPoint, 0);
        let outPoint = finiteNumber(clip.outPoint, sourceDur);
        let startTime = Math.max(0, finiteNumber(clip.startTime, 0));
        if (edge === 'left') {
            const nextIn = clamp(inPoint + deltaSourceSeconds, 0, outPoint - MIN_CLIP_DURATION);
            const appliedDelta = nextIn - inPoint;
            inPoint = nextIn;
            startTime = Math.max(0, startTime + appliedDelta / speed);
        } else if (edge === 'right') {
            outPoint = clamp(outPoint + deltaSourceSeconds, inPoint + MIN_CLIP_DURATION, sourceDur);
        }
        const next = audioClips.slice();
        next[index] = {
            ...clip,
            startTime: Number(startTime.toFixed(4)),
            inPoint: Number(inPoint.toFixed(4)),
            outPoint: Number(outPoint.toFixed(4)),
        };
        return next;
    }

    function buildDefaultTimeline(mediaPool) {
        return (mediaPool || [])
            .filter(item => item && item.url && (item.mediaKind || item.media_kind || 'video') !== 'audio')
            .map(item => createClipFromMedia(item));
    }

    function computeTimelineLayout(clips) {
        let cursor = 0;
        const items = (clips || []).map((clip, index) => {
            const outputDuration = clipOutputDuration(clip);
            const startTime = cursor;
            const endTime = cursor + outputDuration;
            cursor = endTime;
            return {
                ...clip,
                index,
                startTime,
                endTime,
                outputDuration,
            };
        });
        return {
            clips: items,
            totalDuration: cursor,
        };
    }

    function findClipAtTime(layout, time) {
        const items = layout?.clips || [];
        if (!items.length) return null;
        const safeTime = clamp(finiteNumber(time, 0), 0, Math.max(0, layout.totalDuration));
        for (let i = 0; i < items.length; i += 1) {
            const clip = items[i];
            const isLast = i === items.length - 1;
            if (safeTime >= clip.startTime && (safeTime < clip.endTime || (isLast && safeTime <= clip.endTime))) {
                const localTime = Math.max(0, safeTime - clip.startTime);
                const sourceTime = clamp(
                    clip.inPoint + localTime * clip.speed,
                    clip.inPoint,
                    clip.outPoint
                );
                return { clip, index: i, localTime, sourceTime };
            }
        }
        const last = items[items.length - 1];
        return {
            clip: last,
            index: items.length - 1,
            localTime: last.outputDuration,
            sourceTime: last.outPoint,
        };
    }

    function splitClipAtTime(clips, time) {
        const layout = computeTimelineLayout(clips);
        const hit = findClipAtTime(layout, time);
        if (!hit) return null;
        const { clip, index, sourceTime } = hit;
        if (sourceTime - clip.inPoint < MIN_CLIP_DURATION || clip.outPoint - sourceTime < MIN_CLIP_DURATION) {
            return null;
        }
        const left = {
            ...clips[index],
            outPoint: Number(sourceTime.toFixed(4)),
        };
        const right = {
            ...clips[index],
            id: uid('clip'),
            inPoint: Number(sourceTime.toFixed(4)),
        };
        const next = clips.slice();
        next.splice(index, 1, left, right);
        return { clips: next, selectedId: right.id, splitIndex: index + 1 };
    }

    function reorderClip(clips, fromIndex, toIndex) {
        if (!Array.isArray(clips) || fromIndex < 0 || fromIndex >= clips.length) return clips;
        const clampedTarget = clamp(toIndex, 0, clips.length);
        const next = clips.slice();
        const [moved] = next.splice(fromIndex, 1);
        const adjustedTarget = fromIndex < clampedTarget ? clampedTarget - 1 : clampedTarget;
        next.splice(clamp(adjustedTarget, 0, next.length), 0, moved);
        return next;
    }

    function insertMediaAtIndex(clips, media, insertIndex) {
        const clip = createClipFromMedia(media);
        const next = (clips || []).slice();
        const target = insertIndex == null ? next.length : clamp(insertIndex, 0, next.length);
        next.splice(target, 0, clip);
        return { clips: next, insertedClip: clip };
    }

    function deleteClipAtIndex(clips, index) {
        if (!Array.isArray(clips) || index < 0 || index >= clips.length) return clips;
        const next = clips.slice();
        next.splice(index, 1);
        return next;
    }

    function trimClip(clips, index, edge, deltaSourceSeconds) {
        if (!Array.isArray(clips) || index < 0 || index >= clips.length) return clips;
        const clip = clips[index];
        const sourceDur = Math.max(MIN_CLIP_DURATION, finiteNumber(clip.sourceDuration, 5));
        let inPoint = finiteNumber(clip.inPoint, 0);
        let outPoint = finiteNumber(clip.outPoint, sourceDur);
        if (edge === 'left') {
            inPoint = clamp(inPoint + deltaSourceSeconds, 0, outPoint - MIN_CLIP_DURATION);
        } else if (edge === 'right') {
            outPoint = clamp(outPoint + deltaSourceSeconds, inPoint + MIN_CLIP_DURATION, sourceDur);
        }
        const next = clips.slice();
        next[index] = {
            ...clip,
            inPoint: Number(inPoint.toFixed(4)),
            outPoint: Number(outPoint.toFixed(4)),
        };
        return next;
    }

    function hydrateClipsWithProbes(clips, probesByUrl) {
        return (clips || []).map(clip => {
            const meta = probesByUrl.get(clip.sourceUrl);
            if (!meta || !meta.ok) return clip;
            const prevSource = finiteNumber(clip.sourceDuration, 0);
            const realDuration = Math.max(MIN_CLIP_DURATION, finiteNumber(meta.duration, prevSource || 5));
            const wasUntrimmed = prevSource <= 0 || Math.abs(finiteNumber(clip.outPoint, prevSource) - prevSource) < 0.05;
            const inPoint = clamp(finiteNumber(clip.inPoint, 0), 0, Math.max(0, realDuration - MIN_CLIP_DURATION));
            const outPoint = wasUntrimmed
                ? realDuration
                : clamp(finiteNumber(clip.outPoint, realDuration), inPoint + MIN_CLIP_DURATION, realDuration);
            return {
                ...clip,
                sourceDuration: realDuration,
                inPoint,
                outPoint,
                width: meta.width || clip.width || 0,
                height: meta.height || clip.height || 0,
                hasAudio: Boolean(meta.audio),
            };
        });
    }

    async function probeUrlsBatch(urls) {
        const cleanUrls = [...new Set((urls || []).map(u => String(u || '').trim()).filter(Boolean))];
        const uncached = cleanUrls.filter(url => !probeCache.has(url) && !pendingProbes.has(url));
        if (uncached.length && typeof fetch === 'function') {
            const promise = fetch('/api/canvas-tools/video-edit/probe-batch', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ urls: uncached }),
            })
                .then(res => (res.ok ? res.json() : { items: [] }))
                .then(data => {
                    for (const item of data?.items || []) {
                        if (item?.url && item.ok) {
                            probeCache.set(item.url, item);
                        }
                    }
                })
                .catch(() => {})
                .finally(() => {
                    for (const url of uncached) pendingProbes.delete(url);
                });
            for (const url of uncached) pendingProbes.set(url, promise);
            await promise;
        } else if (cleanUrls.some(url => pendingProbes.has(url))) {
            await Promise.all(cleanUrls.map(url => pendingProbes.get(url)).filter(Boolean));
        }
        return probeCache;
    }

    function getCachedMeta(url) {
        return probeCache.get(String(url || '').trim()) || null;
    }

    function getCachedWaveform(url) {
        return waveformCache.get(String(url || '').trim()) || null;
    }

    async function fetchWaveform(url, buckets = 260) {
        const clean = String(url || '').trim();
        if (!clean) return null;
        if (waveformCache.has(clean)) return waveformCache.get(clean);
        if (pendingWaveforms.has(clean)) return pendingWaveforms.get(clean);
        if (typeof fetch !== 'function') return null;
        const promise = fetch(`/api/canvas-tools/video-edit/waveform?url=${encodeURIComponent(clean)}&buckets=${buckets}`)
            .then(res => (res.ok ? res.json() : null))
            .then(data => {
                if (data) waveformCache.set(clean, data);
                return data;
            })
            .catch(() => null)
            .finally(() => {
                pendingWaveforms.delete(clean);
            });
        pendingWaveforms.set(clean, promise);
        return promise;
    }

    async function pickLocalFilesInPlace() {
        const res = await fetch('/api/canvas-tools/video-edit/pick-local-files', { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.detail || `导入本地素材失败 (${res.status})`);
        for (const item of data?.items || []) {
            if (item?.ok && item.url) probeCache.set(item.url, item);
        }
        return data?.items || [];
    }

    async function registerLocalFilesInPlace(paths) {
        const res = await fetch('/api/canvas-tools/video-edit/register-local-files', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ paths: Array.isArray(paths) ? paths : [] }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.detail || `注册原位素材失败 (${res.status})`);
        for (const item of data?.items || []) {
            if (item?.ok && item.url) probeCache.set(item.url, item);
        }
        return data?.items || [];
    }

    function drawWaveformCanvas(canvasEl, peaks, inRatio = 0, outRatio = 1, muted = false, color = '#10b981') {
        if (!canvasEl || !Array.isArray(peaks) || !peaks.length) return;
        const width = Math.max(1, Math.floor(canvasEl.clientWidth || canvasEl.width || 120));
        const height = Math.max(1, Math.floor(canvasEl.clientHeight || canvasEl.height || 36));
        const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) ? Math.min(2, window.devicePixelRatio) : 1;
        if (canvasEl.width !== Math.floor(width * dpr) || canvasEl.height !== Math.floor(height * dpr)) {
            canvasEl.width = Math.floor(width * dpr);
            canvasEl.height = Math.floor(height * dpr);
        }
        const ctx = canvasEl.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);

        const startIdx = clamp(Math.floor(inRatio * peaks.length), 0, Math.max(0, peaks.length - 1));
        const endIdx = clamp(Math.ceil(outRatio * peaks.length), startIdx + 1, peaks.length);
        const sliceLen = Math.max(1, endIdx - startIdx);
        const barStep = 3;
        const barWidth = 2;
        const barCount = Math.max(1, Math.floor(width / barStep));
        const midY = height / 2;
        const maxAmp = Math.max(4, height * 0.44);

        ctx.fillStyle = muted ? 'rgba(148, 163, 184, 0.35)' : color;
        for (let i = 0; i < barCount; i += 1) {
            const pIdx = startIdx + Math.min(sliceLen - 1, Math.floor((i / barCount) * sliceLen));
            const amp = Math.max(0.06, clamp(Number(peaks[pIdx] || 0), 0, 1));
            const h = Math.max(2, amp * maxAmp * 2);
            ctx.fillRect(i * barStep, midY - h / 2, barWidth, h);
        }
    }

    function effectiveRenderClips(node, mediaPool) {
        if (node?.videoEditCustomTimeline && Array.isArray(node.videoEditClips) && node.videoEditClips.length) {
            return node.videoEditClips;
        }
        return buildDefaultTimeline(mediaPool);
    }

    function bodyHtml(node, mediaPool = []) {
        const inputs = Array.isArray(mediaPool) ? mediaPool : [];
        const hasCustom = Boolean(node?.videoEditCustomTimeline && Array.isArray(node.videoEditClips) && node.videoEditClips.length);
        const activeClips = effectiveRenderClips(node, inputs);
        const layout = computeTimelineLayout(activeClips);
        const resolution = String(node?.videoEditResolution || 'auto');
        const fps = Number(node?.videoEditFps || 30);
        const running = Boolean(node?.running);
        const canRender = activeClips.length > 0 && !running;
        const canOpenStudio = !running;

        const cardsHtml = inputs.length
            ? inputs.map((item, idx) => {
                const meta = getCachedMeta(item.url);
                const dur = meta?.duration || item.duration || 0;
                const displayUrl = item.resolvedUrl || item.url;
                return `<div class="video-edit-input-card" title="${escapeHtml(item.name || `视频 ${idx + 1}`)}">
                    <video src="${escapeHtml(displayUrl)}#t=0.01" muted preload="metadata" playsinline></video>
                    <span class="video-edit-input-index">${idx + 1}</span>
                    <div class="video-edit-input-meta">
                        <span>${escapeHtml(item.name || `视频 ${idx + 1}`)}</span>
                        <span>${escapeHtml(formatShortDuration(dur))}</span>
                    </div>
                </div>`;
            }).join('')
            : `<div class="video-edit-input-empty">
                <i data-lucide="film" class="w-5 h-5"></i>
                <div>将视频节点连线到此处<br>按输入顺序快捷拼接，或进入剪辑页面自由编辑</div>
            </div>`;

        const statusBadge = hasCustom
            ? `<span class="video-edit-badge is-custom">已自定义时间线 · ${activeClips.length} 段</span>`
            : `<span class="video-edit-badge">按输入顺序 · ${inputs.length} 个素材</span>`;

        const durationSummary = activeClips.length
            ? `预计总时长 ${formatTimecode(layout.totalDuration)}`
            : '等待视频输入';

        const errorHtml = node?.runError
            ? `<div class="video-edit-error">${escapeHtml(node.runError)}</div>`
            : '';

        const outputHtml = node?.outputUrl
            ? `<div class="video-edit-output-preview">
                <div class="video-edit-output-head">
                    <span>最新输出${node.outputMeta?.width ? ` · ${node.outputMeta.width}×${node.outputMeta.height}` : ''}${node.outputDuration ? ` · ${formatShortDuration(node.outputDuration)}` : ''}</span>
                    <button type="button" class="video-edit-btn ghost" data-video-edit-download>下载 MP4</button>
                </div>
                <video class="video-edit-output-video" src="${escapeHtml(node.resolvedOutputUrl || node.outputUrl)}" controls playsinline preload="metadata"></video>
            </div>`
            : '';

        return `<div class="video-edit-node-body">
            <div class="video-edit-node-head">
                <div class="video-edit-node-summary">
                    <span>输入视频队列</span>
                </div>
                ${statusBadge}
            </div>
            <div class="video-edit-input-strip">${cardsHtml}</div>
            <div class="video-edit-controls-panel">
                <div class="video-edit-settings-row">
                    <label class="video-edit-field">
                        <span>输出分辨率</span>
                        <select data-video-edit-resolution ${running ? 'disabled' : ''}>
                            <option value="auto" ${resolution === 'auto' ? 'selected' : ''}>自动 (最高 1080P)</option>
                            <option value="1080p" ${resolution === '1080p' ? 'selected' : ''}>1080P</option>
                            <option value="720p" ${resolution === '720p' ? 'selected' : ''}>720P</option>
                            <option value="original" ${resolution === 'original' ? 'selected' : ''}>保持首段原始分辨率</option>
                        </select>
                    </label>
                    <label class="video-edit-field">
                        <span>输出帧率</span>
                        <select data-video-edit-fps ${running ? 'disabled' : ''}>
                            <option value="30" ${fps === 30 ? 'selected' : ''}>30 fps</option>
                            <option value="24" ${fps === 24 ? 'selected' : ''}>24 fps</option>
                            <option value="60" ${fps === 60 ? 'selected' : ''}>60 fps</option>
                        </select>
                    </label>
                </div>
                <div class="video-edit-actions-row">
                    <button type="button" class="video-edit-btn studio" data-video-edit-open ${canOpenStudio ? '' : 'disabled'}>
                        <i data-lucide="scissors" class="w-3.5 h-3.5"></i>
                        <span>进入剪辑页面</span>
                    </button>
                    <button type="button" class="video-edit-btn primary" data-video-edit-run ${canRender ? '' : 'disabled'}>
                        <i data-lucide="play" class="w-3.5 h-3.5"></i>
                        <span>${running ? '拼接导出中…' : (hasCustom ? '导出时间线' : '快捷拼接输出')}</span>
                    </button>
                </div>
                <div class="video-edit-subbar">
                    <span>${escapeHtml(durationSummary)}</span>
                    ${hasCustom ? '<button type="button" class="video-edit-btn ghost" data-video-edit-reset>重置为输入顺序</button>' : ''}
                </div>
            </div>
            ${errorHtml}
            ${outputHtml}
        </div>`;
    }

    function bind(el, node, options = {}) {
        if (!el || !node) return;
        const stopProp = event => event.stopPropagation();

        el.querySelectorAll('select, button, video').forEach(ctrl => {
            ctrl.addEventListener('mousedown', stopProp);
        });

        const resSelect = el.querySelector('[data-video-edit-resolution]');
        if (resSelect) {
            resSelect.addEventListener('change', event => {
                event.stopPropagation();
                node.videoEditResolution = resSelect.value || 'auto';
                options.onChange?.(node);
            });
        }

        const fpsSelect = el.querySelector('[data-video-edit-fps]');
        if (fpsSelect) {
            fpsSelect.addEventListener('change', event => {
                event.stopPropagation();
                node.videoEditFps = Number(fpsSelect.value) || 30;
                options.onChange?.(node);
            });
        }

        const openBtn = el.querySelector('[data-video-edit-open]');
        if (openBtn) {
            openBtn.addEventListener('click', event => {
                event.preventDefault();
                event.stopPropagation();
                options.onOpenStudio?.(node);
            });
        }

        const runBtn = el.querySelector('[data-video-edit-run]');
        if (runBtn) {
            runBtn.addEventListener('click', event => {
                event.preventDefault();
                event.stopPropagation();
                options.onRender?.(node);
            });
        }

        const resetBtn = el.querySelector('[data-video-edit-reset]');
        if (resetBtn) {
            resetBtn.addEventListener('click', event => {
                event.preventDefault();
                event.stopPropagation();
                node.videoEditCustomTimeline = false;
                node.videoEditClips = [];
                options.onChange?.(node);
                options.onRefresh?.(node);
            });
        }

        const downloadBtn = el.querySelector('[data-video-edit-download]');
        if (downloadBtn) {
            downloadBtn.addEventListener('click', event => {
                event.preventDefault();
                event.stopPropagation();
                options.onDownload?.(node);
            });
        }

        // Background probe any uncached input videos so durations show up automatically.
        const inputs = options.getMediaPool?.() || [];
        const needProbe = inputs.map(i => i.url).filter(url => url && !probeCache.has(url));
        if (needProbe.length) {
            void probeUrlsBatch(needProbe).then(() => {
                if (options.isAlive && !options.isAlive()) return;
                options.onRefresh?.(node);
            });
        }
    }

    async function renderTimelineToBackend({ canvasId, nodeId, clips, audioClips = [], resolution = 'auto', fps = 30, codec = 'h264', mode = 'timeline' }) {
        if (!Array.isArray(clips) || !clips.length) {
            throw new Error('没有可导出的视频片段，请先连接视频或添加片段到时间线。');
        }
        const payload = {
            canvas_id: canvasId,
            node_id: nodeId || '',
            resolution,
            fps: Number(fps) || 30,
            codec: String(codec || 'h264'),
            mode,
            clips: clips.map(clip => ({
                source_url: clip.sourceUrl,
                in_point: Number(finiteNumber(clip.inPoint, 0).toFixed(4)),
                out_point: clip.outPoint != null ? Number(finiteNumber(clip.outPoint, 0).toFixed(4)) : null,
                speed: Number(clamp(finiteNumber(clip.speed, 1) || 1, MIN_SPEED, MAX_SPEED).toFixed(3)),
                volume: Number(clamp(finiteNumber(clip.volume, 1), 0, 2).toFixed(3)),
                muted: Boolean(clip.muted),
            })),
            audio_clips: (audioClips || []).map(aclip => ({
                source_url: aclip.sourceUrl,
                start_time: Number(Math.max(0, finiteNumber(aclip.startTime, 0)).toFixed(4)),
                in_point: Number(finiteNumber(aclip.inPoint, 0).toFixed(4)),
                out_point: aclip.outPoint != null ? Number(finiteNumber(aclip.outPoint, 0).toFixed(4)) : null,
                speed: Number(clamp(finiteNumber(aclip.speed, 1) || 1, MIN_SPEED, MAX_SPEED).toFixed(3)),
                volume: Number(clamp(finiteNumber(aclip.volume, 1), 0, 2).toFixed(3)),
                muted: Boolean(aclip.muted),
            })),
        };
        const response = await fetch('/api/canvas-tools/video-edit/render', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(data?.detail || `视频剪辑导出失败 (${response.status})`);
        }
        return data;
    }

    return {
        MIN_CLIP_DURATION,
        formatTimecode,
        formatShortDuration,
        clipOutputDuration,
        createClipFromMedia,
        createAudioClipFromMedia,
        splitAudioClipAtTime,
        trimAudioClip,
        buildDefaultTimeline,
        computeTimelineLayout,
        findClipAtTime,
        splitClipAtTime,
        reorderClip,
        insertMediaAtIndex,
        deleteClipAtIndex,
        trimClip,
        hydrateClipsWithProbes,
        probeUrlsBatch,
        getCachedMeta,
        getCachedWaveform,
        fetchWaveform,
        pickLocalFilesInPlace,
        registerLocalFilesInPlace,
        drawWaveformCanvas,
        effectiveRenderClips,
        bodyHtml,
        bind,
        renderTimelineToBackend,
    };
});
