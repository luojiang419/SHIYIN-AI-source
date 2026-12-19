(function (root) {
    'use strict';

    let activeSession = null;

    function escapeHtml(text) {
        return String(text == null ? '' : text).replace(/[&<>"']/g, ch => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;',
        }[ch]));
    }

    function open(options = {}) {
        const Core = root.CanvasVideoEditNode;
        if (!Core) {
            options.toast?.('视频剪辑模块未加载');
            return null;
        }
        if (activeSession) {
            activeSession.close(false);
        }

        const node = options.node;
        const resolveUrl = url => (options.resolveUrl ? options.resolveUrl(url) : url);

        const connectedPool = (options.mediaPool || []).map((item, idx) => ({
            ...item,
            mediaKind: item.mediaKind || 'video',
            previewUrl: item.previewUrl || item.url,
            resolvedUrl: resolveUrl(item.previewUrl || item.url),
            sourceOrigin: 'canvas',
            poolIndex: idx,
        }));
        const savedImported = Array.isArray(node?.videoEditImportedMedia)
            ? node.videoEditImportedMedia.map(item => ({
                ...item,
                mediaKind: item.mediaKind || item.media_kind || 'video',
                previewUrl: item.previewUrl || item.preview_url || item.url,
                resolvedUrl: resolveUrl(item.previewUrl || item.preview_url || item.url),
                sourceOrigin: 'local',
                inPlace: true,
            }))
            : [];
        const initialPool = [...connectedPool];
        for (const imp of savedImported) {
            if (!initialPool.some(x => x.url === imp.url)) initialPool.push(imp);
        }

        const initialClips = (node?.videoEditCustomTimeline && Array.isArray(node.videoEditClips) && node.videoEditClips.length)
            ? node.videoEditClips.map(c => ({ ...c }))
            : Core.buildDefaultTimeline(initialPool);
        const initialAudioClips = Array.isArray(node?.videoEditAudioClips)
            ? node.videoEditAudioClips.map(c => ({ ...c }))
            : [];

        const state = {
            mediaPool: initialPool,
            importedMedia: savedImported,
            clips: initialClips,
            audioClips: initialAudioClips,
            selectedTrack: initialClips.length ? 'video' : (initialAudioClips.length ? 'audio' : 'video'),
            selectedId: initialClips[0]?.id || initialAudioClips[0]?.id || '',
            playhead: 0,
            playing: false,
            tool: 'select', // 'select' | 'razor'
            pxPerSec: 64,
            mutedMonitor: false,
            resolution: String(node?.videoEditResolution || 'auto'),
            fps: Number(node?.videoEditFps || 30),
            codec: String(node?.videoEditCodec || 'h264'),
            exporting: false,
            undoStack: [],
            redoStack: [],
            dragClipIndex: -1,
            dragInsertIndex: -1,
            dragSourceType: '', // 'clip' | 'media'
            dragMediaIndex: -1,
        };

        const overlay = document.createElement('div');
        overlay.className = 'nle-overlay';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-label', '视频剪辑工作台');

        overlay.innerHTML = `
            <header class="nle-topbar">
                <div class="nle-brand">
                    <span class="nle-brand-badge"><i data-lucide="clapperboard" class="w-4 h-4"></i></span>
                    <div>
                        <div class="nle-brand-title">视频剪辑工作台</div>
                        <div class="nle-brand-meta" data-nle-summary>正在加载素材…</div>
                    </div>
                </div>
                <div class="nle-topbar-actions">
                    <select class="nle-select" data-nle-codec title="导出编码格式">
                        <option value="h264" ${state.codec === 'h264' ? 'selected' : ''}>H.264 (MP4)</option>
                        <option value="prores_422" ${state.codec === 'prores_422' ? 'selected' : ''}>ProRes 422 (MOV)</option>
                        <option value="prores_422_hq" ${state.codec === 'prores_422_hq' ? 'selected' : ''}>ProRes 422 HQ (MOV)</option>
                        <option value="dnxhr_hq" ${state.codec === 'dnxhr_hq' ? 'selected' : ''}>DNxHR HQ (MOV)</option>
                    </select>
                    <select class="nle-select" data-nle-resolution title="导出分辨率">
                        <option value="auto" ${state.resolution === 'auto' ? 'selected' : ''}>自动 (最高 1080P)</option>
                        <option value="1080p" ${state.resolution === '1080p' ? 'selected' : ''}>1080P</option>
                        <option value="720p" ${state.resolution === '720p' ? 'selected' : ''}>720P</option>
                        <option value="original" ${state.resolution === 'original' ? 'selected' : ''}>原始分辨率</option>
                    </select>
                    <select class="nle-select" data-nle-fps title="导出帧率">
                        <option value="30" ${state.fps === 30 ? 'selected' : ''}>30 fps</option>
                        <option value="24" ${state.fps === 24 ? 'selected' : ''}>24 fps</option>
                        <option value="60" ${state.fps === 60 ? 'selected' : ''}>60 fps</option>
                    </select>
                    <button type="button" class="nle-btn" data-nle-reset title="将外部连接素材按顺序重新平铺到时间线">
                        <i data-lucide="rotate-ccw" class="w-3.5 h-3.5"></i><span>重置平铺</span>
                    </button>
                    <button type="button" class="nle-btn" data-nle-save-draft>
                        <i data-lucide="save" class="w-3.5 h-3.5"></i><span>保存并返回</span>
                    </button>
                    <button type="button" class="nle-btn primary" data-nle-export>
                        <i data-lucide="download" class="w-3.5 h-3.5"></i><span>导出并输出到画布</span>
                    </button>
                    <button type="button" class="nle-btn" data-nle-close title="关闭 (Esc)">
                        <i data-lucide="x" class="w-4 h-4"></i>
                    </button>
                </div>
            </header>

            <div class="nle-workspace">
                <section class="nle-pane">
                    <div class="nle-pane-head">
                        <span>媒体池 <small data-nle-pool-count>${state.mediaPool.length} 项</small></span>
                        <button type="button" class="nle-btn nle-media-import-btn" data-nle-import title="原位引用本地视频/音频（支持 ProRes/DNxHR/FLAC/WAV/MP3/OGG，不拷贝）">+ 导入素材</button>
                    </div>
                    <div class="nle-media-pool" data-nle-media-pool></div>
                </section>

                <section class="nle-pane nle-monitor-pane">
                    <div class="nle-pane-head">
                        <span>实时监视器</span>
                        <small data-nle-active-clip-label>--</small>
                    </div>
                    <div class="nle-monitor-stage">
                        <video class="nle-monitor-video" data-nle-monitor playsinline preload="auto"></video>
                        <div class="nle-monitor-empty" data-nle-monitor-empty hidden>时间线为空，请导入素材或从左侧媒体池拖拽添加</div>
                    </div>
                    <div class="nle-transport">
                        <div class="nle-transport-controls">
                            <button type="button" class="nle-btn" data-nle-jump-start title="回到开头 (Home)">⏮</button>
                            <button type="button" class="nle-btn" data-nle-step-back title="上一帧 (,)">◀</button>
                            <button type="button" class="nle-btn primary" data-nle-play title="播放 / 暂停 (Space)">▶ 播放</button>
                            <button type="button" class="nle-btn" data-nle-step-forward title="下一帧 (.)">▶</button>
                            <button type="button" class="nle-btn" data-nle-jump-end title="跳到结尾 (End)">⏭</button>
                        </div>
                        <div class="nle-timecode" data-nle-timecode>00:00.00 <span>/ 00:00.00</span></div>
                        <div class="nle-transport-controls">
                            <button type="button" class="nle-btn" data-nle-monitor-mute title="监视器静音">🔊</button>
                        </div>
                    </div>
                </section>

                <section class="nle-pane">
                    <div class="nle-pane-head">
                        <span>片段属性</span>
                        <small>Inspector</small>
                    </div>
                    <div class="nle-inspector-body" data-nle-inspector></div>
                </section>
            </div>

            <section class="nle-timeline-panel">
                <div class="nle-timeline-toolbar">
                    <div class="nle-toolbar-group">
                        <button type="button" class="nle-btn active" data-nle-tool="select" title="选择 / 拖拽排序 / 裁剪 (V)">选择 (V)</button>
                        <button type="button" class="nle-btn" data-nle-tool="razor" title="剃刀工具：点击片段分割 (C)">剃刀 (C)</button>
                        <span class="nle-toolbar-sep"></span>
                        <button type="button" class="nle-btn" data-nle-split title="在播放头位置分割片段 (S)">✂ 分割 (S)</button>
                        <button type="button" class="nle-btn" data-nle-duplicate title="复制选中片段 (Ctrl+D)">复制</button>
                        <button type="button" class="nle-btn danger" data-nle-delete title="删除选中片段 (Del)">🗑 删除</button>
                        <span class="nle-toolbar-sep"></span>
                        <button type="button" class="nle-btn" data-nle-undo title="撤销 (Ctrl+Z)" disabled>↶ 撤销</button>
                        <button type="button" class="nle-btn" data-nle-redo title="重做 (Ctrl+Y)" disabled>↷ 重做</button>
                    </div>
                    <div class="nle-zoom-wrap">
                        <button type="button" class="nle-btn" data-nle-zoom-out title="缩小时间线 (Alt + 向下滚轮)">−</button>
                        <input type="range" min="10" max="320" step="2" value="${state.pxPerSec}" data-nle-zoom-slider title="拖动缩放时间轴">
                        <span class="nle-zoom-value" data-nle-zoom-label>${Math.round((state.pxPerSec / 64) * 100)}%</span>
                        <button type="button" class="nle-btn" data-nle-zoom-in title="放大时间线 (Alt + 向上滚轮)">＋</button>
                        <button type="button" class="nle-btn" data-nle-zoom-fit title="适配显示完整时间轴 (Shift + Z)">适应 (Shift+Z)</button>
                    </div>
                </div>
                <div class="nle-timeline-body">
                    <div class="nle-track-headers">
                        <div class="nle-ruler-corner">时间刻度</div>
                        <div class="nle-track-label">
                            <strong>V1 视频轨</strong>
                            <span>拖拽排序 · 边缘裁剪</span>
                        </div>
                        <div class="nle-track-label is-audio-linked">
                            <strong>A1 视频伴音</strong>
                            <span>波形联动显示</span>
                        </div>
                        <div class="nle-track-label is-audio-track">
                            <strong>A2 音频轨</strong>
                            <span>FLAC/WAV/MP3/OGG</span>
                        </div>
                    </div>
                    <div class="nle-timeline-main">
                        <div class="nle-timeline-scroll" data-nle-scroll>
                            <div class="nle-timeline-canvas" data-nle-canvas>
                                <div class="nle-ruler" data-nle-ruler></div>
                                <div class="nle-track-lane" data-nle-track></div>
                                <div class="nle-track-lane is-audio-linked" data-nle-audio-linked></div>
                                <div class="nle-track-lane is-audio-track" data-nle-audio-track></div>
                                <div class="nle-drop-indicator" data-nle-drop-indicator hidden></div>
                                <div class="nle-playhead" data-nle-playhead>
                                    <div class="nle-playhead-head" data-nle-playhead-head title="拖拽播放头"></div>
                                </div>
                            </div>
                        </div>
                        <div class="nle-timeline-scrollbar-row">
                            <div class="nle-timeline-scrollbar-track" data-nle-sb-track title="拖动或点击滚动时间线">
                                <div class="nle-timeline-scrollbar-thumb" data-nle-sb-thumb></div>
                            </div>
                        </div>
                    </div>
                </div>
            </section>

            <footer class="nle-statusbar">
                <span data-nle-status>支持导入/拖入本地素材（原位引用不拷贝），兼容 ProRes / DNxHR / FLAC / WAV / MP3 / OGG。</span>
                <span>快捷键：Space 播放 · S 分割 · Del 删除 · Alt+滚轮 缩放 · Shift+Z 适配时间轴</span>
            </footer>
        `;

        document.body.appendChild(overlay);
        if (root.lucide?.createIcons) {
            try { root.lucide.createIcons({ nodes: [overlay] }); } catch (_) {}
        }

        const els = {
            summary: overlay.querySelector('[data-nle-summary]'),
            poolCount: overlay.querySelector('[data-nle-pool-count]'),
            mediaPool: overlay.querySelector('[data-nle-media-pool]'),
            importBtn: overlay.querySelector('[data-nle-import]'),
            monitor: overlay.querySelector('[data-nle-monitor]'),
            monitorEmpty: overlay.querySelector('[data-nle-monitor-empty]'),
            activeClipLabel: overlay.querySelector('[data-nle-active-clip-label]'),
            timecode: overlay.querySelector('[data-nle-timecode]'),
            playBtn: overlay.querySelector('[data-nle-play]'),
            muteBtn: overlay.querySelector('[data-nle-monitor-mute]'),
            inspector: overlay.querySelector('[data-nle-inspector]'),
            scroll: overlay.querySelector('[data-nle-scroll]'),
            canvas: overlay.querySelector('[data-nle-canvas]'),
            sbTrack: overlay.querySelector('[data-nle-sb-track]'),
            sbThumb: overlay.querySelector('[data-nle-sb-thumb]'),
            ruler: overlay.querySelector('[data-nle-ruler]'),
            track: overlay.querySelector('[data-nle-track]'),
            audioLinked: overlay.querySelector('[data-nle-audio-linked]'),
            audioTrack: overlay.querySelector('[data-nle-audio-track]'),
            dropIndicator: overlay.querySelector('[data-nle-drop-indicator]'),
            playhead: overlay.querySelector('[data-nle-playhead]'),
            playheadHead: overlay.querySelector('[data-nle-playhead-head]'),
            zoomSlider: overlay.querySelector('[data-nle-zoom-slider]'),
            zoomLabel: overlay.querySelector('[data-nle-zoom-label]'),
            timelinePanel: overlay.querySelector('.nle-timeline-panel'),
            undoBtn: overlay.querySelector('[data-nle-undo]'),
            redoBtn: overlay.querySelector('[data-nle-redo]'),
            codecSelect: overlay.querySelector('[data-nle-codec]'),
            resSelect: overlay.querySelector('[data-nle-resolution]'),
            fpsSelect: overlay.querySelector('[data-nle-fps]'),
            exportBtn: overlay.querySelector('[data-nle-export]'),
            saveDraftBtn: overlay.querySelector('[data-nle-save-draft]'),
            status: overlay.querySelector('[data-nle-status]'),
        };

        let rafId = 0;
        let lastFrameTs = 0;
        let currentMonitorSource = '';
        let disposed = false;
        let tauriUnlistenDrop = null;
        const audioPlayers = new Map(); // aclip.id -> HTMLAudioElement

        function setStatus(text, isBusy = false) {
            if (!els.status) return;
            els.status.textContent = text;
            els.status.classList.toggle('nle-export-busy', Boolean(isBusy));
        }

        function snapshotState() {
            return {
                clips: state.clips.map(c => ({ ...c })),
                audioClips: state.audioClips.map(c => ({ ...c })),
                selectedTrack: state.selectedTrack,
                selectedId: state.selectedId,
                playhead: state.playhead,
            };
        }

        function pushHistory() {
            state.undoStack.push(snapshotState());
            if (state.undoStack.length > 60) state.undoStack.shift();
            state.redoStack.length = 0;
            updateHistoryButtons();
        }

        function updateHistoryButtons() {
            if (els.undoBtn) els.undoBtn.disabled = !state.undoStack.length;
            if (els.redoBtn) els.redoBtn.disabled = !state.redoStack.length;
        }

        function undo() {
            if (!state.undoStack.length) return;
            pause();
            state.redoStack.push(snapshotState());
            const prev = state.undoStack.pop();
            state.clips = prev.clips;
            state.audioClips = prev.audioClips;
            state.selectedTrack = prev.selectedTrack;
            state.selectedId = prev.selectedId;
            state.playhead = prev.playhead;
            updateHistoryButtons();
            renderAll();
            syncMonitorToPlayhead(true);
        }

        function redo() {
            if (!state.redoStack.length) return;
            pause();
            state.undoStack.push(snapshotState());
            const next = state.redoStack.pop();
            state.clips = next.clips;
            state.audioClips = next.audioClips;
            state.selectedTrack = next.selectedTrack;
            state.selectedId = next.selectedId;
            state.playhead = next.playhead;
            updateHistoryButtons();
            renderAll();
            syncMonitorToPlayhead(true);
        }

        function getLayout() {
            const videoLayout = Core.computeTimelineLayout(state.clips);
            let maxAudioEnd = 0;
            const audioItems = state.audioClips.map((aclip, index) => {
                const outputDuration = Core.clipOutputDuration(aclip);
                const startTime = Math.max(0, Number(aclip.startTime || 0));
                const endTime = startTime + outputDuration;
                if (endTime > maxAudioEnd) maxAudioEnd = endTime;
                return { ...aclip, index, startTime, endTime, outputDuration };
            });
            return {
                clips: videoLayout.clips,
                audioClips: audioItems,
                videoDuration: videoLayout.totalDuration,
                totalDuration: Math.max(videoLayout.totalDuration, maxAudioEnd),
            };
        }

        function clampPlayhead(layout) {
            const total = layout ? layout.totalDuration : getLayout().totalDuration;
            state.playhead = Math.max(0, Math.min(total, state.playhead));
        }

        function updateTimecodeAndPlayhead(layout) {
            const safeLayout = layout || getLayout();
            clampPlayhead(safeLayout);
            if (els.playhead) {
                els.playhead.style.left = `${state.playhead * state.pxPerSec}px`;
            }
            if (els.timecode) {
                els.timecode.innerHTML = `${Core.formatTimecode(state.playhead)} <span>/ ${Core.formatTimecode(safeLayout.totalDuration)}</span>`;
            }
        }

        function syncAudioTrackPlayers(layout, forceSeek = false) {
            const activeIds = new Set();
            for (const aclip of layout.audioClips) {
                activeIds.add(aclip.id);
                let player = audioPlayers.get(aclip.id);
                const resolved = resolveUrl(aclip.previewUrl || aclip.sourceUrl);
                if (!player) {
                    player = new Audio(resolved);
                    player.preload = 'auto';
                    audioPlayers.set(aclip.id, player);
                } else if (player.dataset.src !== resolved) {
                    player.src = resolved;
                    player.dataset.src = resolved;
                }
                player.dataset.src = resolved;
                const inside = state.playhead >= aclip.startTime && state.playhead < aclip.endTime;
                player.muted = state.mutedMonitor || Boolean(aclip.muted);
                player.volume = Math.min(1, Math.max(0, aclip.muted ? 0 : aclip.volume));
                player.playbackRate = aclip.speed || 1;
                if (inside && state.playing) {
                    const targetTime = aclip.inPoint + (state.playhead - aclip.startTime) * (aclip.speed || 1);
                    if (forceSeek || Math.abs((player.currentTime || 0) - targetTime) > 0.2) {
                        if (player.readyState >= 1) {
                            try { player.currentTime = targetTime; } catch (_) {}
                        }
                    }
                    if (player.paused && player.readyState >= 2) {
                        player.play().catch(() => {});
                    }
                } else if (!player.paused) {
                    try { player.pause(); } catch (_) {}
                }
            }
            for (const [id, player] of audioPlayers.entries()) {
                if (!activeIds.has(id)) {
                    try { player.pause(); } catch (_) {}
                    audioPlayers.delete(id);
                }
            }
        }

        function syncMonitorToPlayhead(forceSeek = false) {
            const layout = getLayout();
            syncAudioTrackPlayers(layout, forceSeek);

            const hit = Core.findClipAtTime({ clips: layout.clips, totalDuration: layout.videoDuration }, state.playhead);
            if (!hit) {
                els.monitor.hidden = true;
                els.monitorEmpty.hidden = false;
                els.activeClipLabel.textContent = layout.audioClips.length ? '仅音频轨道' : '无片段';
                if (!els.monitor.paused) els.monitor.pause();
                return;
            }
            els.monitor.hidden = false;
            els.monitorEmpty.hidden = true;
            const { clip, index, sourceTime } = hit;
            els.activeClipLabel.textContent = `#${index + 1} ${clip.name} (${Core.formatShortDuration(clip.outputDuration)})`;

            const resolved = resolveUrl(clip.previewUrl || clip.sourceUrl);
            if (currentMonitorSource !== resolved) {
                currentMonitorSource = resolved;
                els.monitor.src = resolved;
                els.monitor.load();
                const onLoaded = () => {
                    els.monitor.removeEventListener('loadedmetadata', onLoaded);
                    if (disposed) return;
                    try { els.monitor.currentTime = sourceTime; } catch (_) {}
                    els.monitor.playbackRate = clip.speed || 1;
                    els.monitor.muted = state.mutedMonitor || Boolean(clip.muted);
                    els.monitor.volume = Math.min(1, Math.max(0, clip.muted ? 0 : clip.volume));
                    if (state.playing) {
                        els.monitor.play().catch(() => {});
                    }
                };
                els.monitor.addEventListener('loadedmetadata', onLoaded);
                return;
            }

            els.monitor.playbackRate = clip.speed || 1;
            els.monitor.muted = state.mutedMonitor || Boolean(clip.muted);
            els.monitor.volume = Math.min(1, Math.max(0, clip.muted ? 0 : clip.volume));

            if (forceSeek || Math.abs((els.monitor.currentTime || 0) - sourceTime) > 0.16) {
                if (els.monitor.readyState >= 1) {
                    try { els.monitor.currentTime = sourceTime; } catch (_) {}
                }
            }
            if (state.playing && els.monitor.paused && els.monitor.readyState >= 2) {
                els.monitor.play().catch(() => {});
            }
        }

        function tickPlayback(now) {
            if (!state.playing || disposed) return;
            const layout = getLayout();
            if (!layout.totalDuration) {
                pause();
                return;
            }
            if (!lastFrameTs) lastFrameTs = now;
            const dt = Math.min(0.1, Math.max(0, (now - lastFrameTs) / 1000));
            lastFrameTs = now;
            state.playhead += dt;
            if (state.playhead >= layout.totalDuration) {
                state.playhead = layout.totalDuration;
                updateTimecodeAndPlayhead(layout);
                pause();
                syncMonitorToPlayhead(true);
                return;
            }
            updateTimecodeAndPlayhead(layout);
            syncMonitorToPlayhead(false);
            rafId = requestAnimationFrame(tickPlayback);
        }

        function play() {
            const layout = getLayout();
            if (!layout.totalDuration) return;
            if (state.playhead >= layout.totalDuration - 0.02) {
                state.playhead = 0;
            }
            state.playing = true;
            lastFrameTs = 0;
            els.playBtn.textContent = '⏸ 暂停';
            syncMonitorToPlayhead(true);
            if (els.monitor.readyState >= 2 && !els.monitor.hidden) {
                els.monitor.play().catch(() => {});
            }
            rafId = requestAnimationFrame(tickPlayback);
        }

        function pause() {
            state.playing = false;
            if (rafId) cancelAnimationFrame(rafId);
            rafId = 0;
            lastFrameTs = 0;
            if (els.playBtn) els.playBtn.textContent = '▶ 播放';
            try { els.monitor.pause(); } catch (_) {}
            for (const player of audioPlayers.values()) {
                try { player.pause(); } catch (_) {}
            }
        }

        function togglePlay() {
            if (state.playing) pause();
            else play();
        }

        function setTool(tool) {
            state.tool = tool === 'razor' ? 'razor' : 'select';
            overlay.querySelectorAll('[data-nle-tool]').forEach(btn => {
                btn.classList.toggle('active', btn.dataset.nleTool === state.tool);
            });
            els.track.classList.toggle('tool-razor', state.tool === 'razor');
            els.audioTrack.classList.toggle('tool-razor', state.tool === 'razor');
        }

        function addMediaPoolItemToTimeline(media, targetStartTime = null) {
            if (!media) return;
            pushHistory();
            if ((media.mediaKind || media.media_kind) === 'audio') {
                const start = targetStartTime != null
                    ? Math.max(0, targetStartTime)
                    : state.audioClips.reduce((m, c) => Math.max(m, Number(c.startTime || 0) + Core.clipOutputDuration(c)), 0);
                const aclip = Core.createAudioClipFromMedia(media, start);
                state.audioClips.push(aclip);
                state.selectedTrack = 'audio';
                state.selectedId = aclip.id;
                renderAll();
                syncMonitorToPlayhead(true);
                void ensureWaveformsForUrls([aclip.sourceUrl]);
                setStatus(`已将音频「${media.name}」添加到 A2 音频轨`);
            } else {
                const res = Core.insertMediaAtIndex(state.clips, media, state.clips.length);
                state.clips = res.clips;
                state.selectedTrack = 'video';
                state.selectedId = res.insertedClip.id;
                renderAll();
                syncMonitorToPlayhead(true);
                void ensureWaveformsForUrls([res.insertedClip.sourceUrl]);
                setStatus(`已将视频「${media.name}」添加到 V1 视频轨`);
            }
        }

        function ingestRegisteredLocalItems(items, autoInsertTrack = false) {
            const added = [];
            const errors = [];
            for (const item of items || []) {
                if (!item?.ok) {
                    if (item?.error) errors.push(`${item.path || ''}: ${item.error}`);
                    continue;
                }
                const entry = {
                    id: item.ref_id || item.url,
                    ref_id: item.ref_id,
                    url: item.url,
                    previewUrl: item.preview_url || item.url,
                    resolvedUrl: resolveUrl(item.preview_url || item.url),
                    name: item.name,
                    duration: item.duration,
                    width: item.width,
                    height: item.height,
                    fps: item.fps,
                    audio: item.audio,
                    mediaKind: item.media_kind || 'video',
                    videoCodec: item.video_codec || '',
                    audioCodec: item.audio_codec || '',
                    needsPreviewProxy: Boolean(item.needs_preview_proxy),
                    inPlace: true,
                    localPath: item.local_path || '',
                    sourceOrigin: 'local',
                };
                if (!state.mediaPool.some(x => x.url === entry.url)) {
                    state.mediaPool.push(entry);
                }
                if (!state.importedMedia.some(x => x.url === entry.url)) {
                    state.importedMedia.push(entry);
                }
                added.push(entry);
            }
            if (added.length) {
                if (autoInsertTrack) {
                    for (const entry of added) addMediaPoolItemToTimeline(entry);
                } else {
                    renderMediaPool();
                }
                void ensureWaveformsForUrls(added.filter(x => x.audio || x.mediaKind === 'audio').map(x => x.url));
                setStatus(`已原位引用导入 ${added.length} 个素材（零拷贝）${errors.length ? `，${errors.length} 个跳过` : ''}`);
            } else if (errors.length) {
                setStatus(`导入失败：${errors[0]}`);
            }
        }

        async function handleImportLocalFiles() {
            if (!els.importBtn) return;
            els.importBtn.disabled = true;
            setStatus('正在打开本地文件选择器（原位引用，不拷贝）…');
            try {
                const items = await Core.pickLocalFilesInPlace();
                if (items.length) {
                    ingestRegisteredLocalItems(items, false);
                } else {
                    setStatus('已取消导入');
                }
            } catch (err) {
                setStatus(`导入失败：${err?.message || err}`);
            } finally {
                els.importBtn.disabled = false;
            }
        }

        async function handleExternalPathsDropped(paths, dropTarget = 'pool') {
            if (!Array.isArray(paths) || !paths.length) return;
            setStatus(`正在原位引用解析 ${paths.length} 个拖入素材…`, true);
            try {
                const items = await Core.registerLocalFilesInPlace(paths);
                ingestRegisteredLocalItems(items, dropTarget === 'timeline');
            } catch (err) {
                setStatus(`拖入导入失败：${err?.message || err}`);
            }
        }

        async function ensureWaveformsForUrls(urls) {
            const unique = [...new Set((urls || []).filter(Boolean))];
            let updated = false;
            await Promise.all(unique.map(async url => {
                if (Core.getCachedWaveform(url)) return;
                const wf = await Core.fetchWaveform(url, 260);
                if (wf) updated = true;
            }));
            if (updated && !disposed) {
                drawAllWaveforms();
            }
        }

        function drawAllWaveforms() {
            const isDark = document.documentElement.classList.contains('theme-dark') || document.documentElement.classList.contains('studio-theme-dark');
            const linkedColor = isDark ? 'rgba(52, 211, 153, 0.85)' : 'rgba(5, 150, 105, 0.78)';
            const trackColor = isDark ? 'rgba(45, 212, 191, 0.88)' : 'rgba(13, 148, 136, 0.82)';

            overlay.querySelectorAll('canvas[data-wf-url]').forEach(canvasEl => {
                const url = canvasEl.dataset.wfUrl;
                const wf = Core.getCachedWaveform(url);
                if (!wf || !wf.has_audio || !wf.peaks?.length) return;
                const inRatio = Number(canvasEl.dataset.wfIn || 0);
                const outRatio = Number(canvasEl.dataset.wfOut || 1);
                const muted = canvasEl.dataset.wfMuted === '1';
                const color = canvasEl.dataset.wfTrack === 'a2' ? trackColor : linkedColor;
                Core.drawWaveformCanvas(canvasEl, wf.peaks, inRatio, outRatio, muted, color);
            });
        }

        function renderMediaPool() {
            els.poolCount.textContent = `${state.mediaPool.length} 项`;
            if (!state.mediaPool.length) {
                els.mediaPool.innerHTML = '<div style="grid-column:1/-1;color:var(--nle-text-muted);font-size:12px;padding:18px 10px;text-align:center;line-height:1.6;">点击右上角「+ 导入素材」或将本地音视频直接拖入此处<br>支持 ProRes / DNxHR / FLAC / WAV / MP3 / OGG</div>';
                return;
            }
            els.mediaPool.innerHTML = state.mediaPool.map((item, idx) => {
                const meta = Core.getCachedMeta(item.url);
                const dur = meta?.duration || item.duration || 0;
                const isAudio = (item.mediaKind || item.media_kind || meta?.media_kind) === 'audio';
                const codec = String(isAudio ? (item.audioCodec || meta?.audio_codec || 'AUDIO') : (item.videoCodec || meta?.video_codec || '')).toUpperCase();
                const showCodecBadge = isAudio || (codec && !['H264', 'AVC1'].includes(codec));
                const resText = isAudio
                    ? `${codec || '音频'}${item.inPlace ? ' · 原位' : ''}`
                    : `${meta?.width || item.width ? `${meta?.width || item.width}×${meta?.height || item.height}` : '视频'}${item.inPlace ? ' · 原位' : ''}`;
                const thumbHtml = isAudio
                    ? `<div class="nle-media-thumb is-audio">
                        <span style="font-size:20px;">🎵</span>
                        <span class="nle-media-index">#${idx + 1}</span>
                        <span class="nle-media-codec-badge">${escapeHtml(codec || 'AUDIO')}</span>
                        <span class="nle-media-dur">${escapeHtml(Core.formatShortDuration(dur))}</span>
                        <button type="button" class="nle-media-add" data-pool-add="${idx}" title="添加到 A2 音频轨">+</button>
                    </div>`
                    : `<div class="nle-media-thumb">
                        <video src="${escapeHtml(item.resolvedUrl)}#t=0.01" muted preload="metadata" playsinline></video>
                        <span class="nle-media-index">#${idx + 1}</span>
                        ${showCodecBadge ? `<span class="nle-media-codec-badge is-video">${escapeHtml(codec)}</span>` : ''}
                        <span class="nle-media-dur">${escapeHtml(Core.formatShortDuration(dur))}</span>
                        <button type="button" class="nle-media-add" data-pool-add="${idx}" title="添加到 V1 视频轨">+</button>
                    </div>`;
                return `<div class="nle-media-item" draggable="true" data-pool-index="${idx}" title="${escapeHtml(item.localPath || item.name || '')}（拖拽到时间线，或双击 / 点击 + 添加）">
                    ${thumbHtml}
                    <div class="nle-media-info">
                        <div class="nle-media-name">${escapeHtml(item.name || `素材 ${idx + 1}`)}</div>
                        <div class="nle-media-sub">${escapeHtml(resText)}${!isAudio && meta && !meta.audio ? ' · 无音轨' : ''}</div>
                    </div>
                </div>`;
            }).join('');

            els.mediaPool.querySelectorAll('[data-pool-add]').forEach(btn => {
                btn.addEventListener('click', event => {
                    event.stopPropagation();
                    addMediaPoolItemToTimeline(state.mediaPool[Number(btn.dataset.poolAdd)]);
                });
            });

            els.mediaPool.querySelectorAll('.nle-media-item').forEach(card => {
                const idx = Number(card.dataset.poolIndex);
                card.addEventListener('dblclick', () => addMediaPoolItemToTimeline(state.mediaPool[idx]));
                card.addEventListener('dragstart', event => {
                    state.dragSourceType = 'media';
                    state.dragMediaIndex = idx;
                    state.dragClipIndex = -1;
                    if (event.dataTransfer) {
                        event.dataTransfer.effectAllowed = 'copy';
                        event.dataTransfer.setData('text/plain', `media:${idx}`);
                    }
                });
                card.addEventListener('dragend', clearDragVisuals);
            });
        }

        function computeDropSlotIndex(clientX) {
            const layout = getLayout();
            const rect = els.track.getBoundingClientRect();
            const x = Math.max(0, clientX - rect.left);
            const timeAtX = x / state.pxPerSec;
            let insertIndex = layout.clips.length;
            let indicatorX = layout.videoDuration * state.pxPerSec;
            for (let i = 0; i < layout.clips.length; i += 1) {
                const clip = layout.clips[i];
                const mid = (clip.startTime + clip.endTime) / 2;
                if (timeAtX < mid) {
                    insertIndex = i;
                    indicatorX = clip.startTime * state.pxPerSec;
                    break;
                }
            }
            return { insertIndex, indicatorX, timeAtX };
        }

        function clearDragVisuals() {
            state.dragSourceType = '';
            state.dragClipIndex = -1;
            state.dragMediaIndex = -1;
            state.dragInsertIndex = -1;
            els.dropIndicator.hidden = true;
            els.track.classList.remove('is-drag-over');
            els.audioTrack.classList.remove('is-drag-over');
            els.mediaPool.classList.remove('is-file-drop');
            els.track.querySelectorAll('.nle-clip.dragging').forEach(el => el.classList.remove('dragging'));
        }

        function renderRuler(totalDuration, canvasWidth) {
            const targetStepPx = 84;
            const rawStepSec = targetStepPx / state.pxPerSec;
            const candidates = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60];
            const majorStep = candidates.find(c => c >= rawStepSec) || 60;
            const minorStep = majorStep / 4;
            const maxSec = Math.max(totalDuration + 4, canvasWidth / state.pxPerSec);
            let html = '';
            const steps = Math.ceil(maxSec / minorStep);
            for (let i = 0; i <= steps; i += 1) {
                const sec = i * minorStep;
                const left = sec * state.pxPerSec;
                const isMajor = i % 4 === 0;
                html += `<div class="nle-ruler-tick ${isMajor ? 'major' : ''}" style="left:${left}px"></div>`;
                if (isMajor) {
                    html += `<div class="nle-ruler-label" style="left:${left}px">${escapeHtml(Core.formatTimecode(sec).slice(0, 5))}</div>`;
                }
            }
            els.ruler.innerHTML = html;
        }

        function renderTimeline() {
            const layout = getLayout();
            const minWidth = Math.max(els.scroll.clientWidth || 720, Math.ceil((layout.totalDuration + 6) * state.pxPerSec));
            els.canvas.style.width = `${minWidth}px`;
            renderRuler(layout.totalDuration, minWidth);
            syncTimelineScrollbar();

            els.summary.textContent = `${layout.clips.length} 段视频${layout.audioClips.length ? ` · ${layout.audioClips.length} 段音频` : ''} · 总时长 ${Core.formatTimecode(layout.totalDuration)}`;

            // 1) V1 Video Track
            if (!layout.clips.length) {
                els.track.innerHTML = '<div class="nle-track-empty-hint">V1 暂无视频片段 — 从左侧媒体池拖拽或点击 + 添加视频</div>';
            } else {
                els.track.innerHTML = layout.clips.map((clip, index) => {
                    const left = clip.startTime * state.pxPerSec;
                    const width = Math.max(24, clip.outputDuration * state.pxPerSec);
                    const selected = state.selectedTrack === 'video' && clip.id === state.selectedId;
                    const resolved = resolveUrl(clip.previewUrl || clip.sourceUrl);
                    const speedTag = Math.abs((clip.speed || 1) - 1) > 0.01 ? `<span class="nle-clip-tag">${clip.speed}x</span>` : '';
                    const muteTag = clip.muted ? '<span class="nle-clip-tag">静音</span>' : '';
                    return `<div class="nle-clip ${selected ? 'selected' : ''}" draggable="true" data-clip-id="${escapeHtml(clip.id)}" data-clip-index="${index}" style="left:${left}px;width:${width}px;">
                        <div class="nle-clip-bg"><video src="${escapeHtml(resolved)}#t=${Math.max(0.01, clip.inPoint).toFixed(2)}" muted preload="metadata" playsinline></video></div>
                        <div class="nle-trim-handle left" data-trim="left" title="拖拽调整入点"></div>
                        <div class="nle-clip-content">
                            <div class="nle-clip-title">${index + 1}. ${escapeHtml(clip.name)}</div>
                            <div class="nle-clip-badges">
                                <span>${escapeHtml(Core.formatShortDuration(clip.outputDuration))}</span>
                                ${speedTag}${muteTag}
                            </div>
                        </div>
                        <div class="nle-trim-handle right" data-trim="right" title="拖拽调整出点"></div>
                    </div>`;
                }).join('');
            }

            // 2) A1 Linked Audio Track (mirrors V1 video clips that have audio, displaying real waveforms!)
            const linkedAudioClips = layout.clips.filter(clip => clip.hasAudio !== false);
            if (!linkedAudioClips.length) {
                els.audioLinked.innerHTML = '<div class="nle-track-empty-hint">视频包含音轨时将自动在此处显示波形</div>';
            } else {
                els.audioLinked.innerHTML = linkedAudioClips.map(clip => {
                    const left = clip.startTime * state.pxPerSec;
                    const width = Math.max(24, clip.outputDuration * state.pxPerSec);
                    const selected = state.selectedTrack === 'video' && clip.id === state.selectedId;
                    const srcDur = Math.max(0.1, clip.sourceDuration || 1);
                    const inRatio = Math.max(0, Math.min(1, clip.inPoint / srcDur));
                    const outRatio = Math.max(inRatio, Math.min(1, clip.outPoint / srcDur));
                    return `<div class="nle-audio-clip ${selected ? 'selected' : ''} ${clip.muted ? 'is-muted' : ''}" data-linked-clip-id="${escapeHtml(clip.id)}" style="left:${left}px;width:${width}px;" title="视频伴音：${escapeHtml(clip.name)}（点击选中调节音量/静音）">
                        <canvas class="nle-waveform-canvas" data-wf-track="a1" data-wf-url="${escapeHtml(clip.sourceUrl)}" data-wf-in="${inRatio.toFixed(4)}" data-wf-out="${outRatio.toFixed(4)}" data-wf-muted="${clip.muted ? '1' : '0'}"></canvas>
                        <div class="nle-audio-clip-label">${clip.muted ? '🔇 ' : '🔊 '}${escapeHtml(clip.name)}</div>
                    </div>`;
                }).join('');
            }

            // 3) A2 Independent Audio Track (FLAC / WAV / MP3 / OGG / etc. with waveforms + drag + trim!)
            if (!layout.audioClips.length) {
                els.audioTrack.innerHTML = '<div class="nle-track-empty-hint">将 FLAC / WAV / MP3 / OGG 音频从媒体池拖入此处，或点击音频素材 + 号添加</div>';
            } else {
                els.audioTrack.innerHTML = layout.audioClips.map((aclip, index) => {
                    const left = aclip.startTime * state.pxPerSec;
                    const width = Math.max(24, aclip.outputDuration * state.pxPerSec);
                    const selected = state.selectedTrack === 'audio' && aclip.id === state.selectedId;
                    const srcDur = Math.max(0.1, aclip.sourceDuration || 1);
                    const inRatio = Math.max(0, Math.min(1, aclip.inPoint / srcDur));
                    const outRatio = Math.max(inRatio, Math.min(1, aclip.outPoint / srcDur));
                    return `<div class="nle-audio-clip ${selected ? 'selected' : ''} ${aclip.muted ? 'is-muted' : ''}" data-audio-clip-id="${escapeHtml(aclip.id)}" data-audio-clip-index="${index}" style="left:${left}px;width:${width}px;">
                        <canvas class="nle-waveform-canvas" data-wf-track="a2" data-wf-url="${escapeHtml(aclip.sourceUrl)}" data-wf-in="${inRatio.toFixed(4)}" data-wf-out="${outRatio.toFixed(4)}" data-wf-muted="${aclip.muted ? '1' : '0'}"></canvas>
                        <div class="nle-trim-handle left" data-audio-trim="left" title="拖拽裁剪音频入点"></div>
                        <div class="nle-audio-clip-label">🎵 ${escapeHtml(aclip.name)} (${Core.formatShortDuration(aclip.outputDuration)})</div>
                        <div class="nle-trim-handle right" data-audio-trim="right" title="拖拽裁剪音频出点"></div>
                    </div>`;
                }).join('');
            }

            // Bind V1 video clips
            els.track.querySelectorAll('.nle-clip').forEach(clipEl => {
                const index = Number(clipEl.dataset.clipIndex);
                const clipId = clipEl.dataset.clipId;

                clipEl.addEventListener('click', event => {
                    event.stopPropagation();
                    state.selectedTrack = 'video';
                    state.selectedId = clipId;
                    if (state.tool === 'razor') {
                        const rect = els.track.getBoundingClientRect();
                        state.playhead = Math.max(0, (event.clientX - rect.left) / state.pxPerSec);
                        performSplitAtPlayhead();
                        return;
                    }
                    renderTimeline();
                    renderInspector();
                });

                clipEl.addEventListener('dragstart', event => {
                    if (state.tool === 'razor') {
                        event.preventDefault();
                        return;
                    }
                    state.dragSourceType = 'clip';
                    state.dragClipIndex = index;
                    state.dragMediaIndex = -1;
                    clipEl.classList.add('dragging');
                    if (event.dataTransfer) {
                        event.dataTransfer.effectAllowed = 'move';
                        event.dataTransfer.setData('text/plain', `clip:${index}`);
                    }
                });
                clipEl.addEventListener('dragend', clearDragVisuals);

                clipEl.querySelectorAll('[data-trim]').forEach(handle => {
                    handle.addEventListener('mousedown', event => {
                        event.stopPropagation();
                        event.preventDefault();
                        pause();
                        const edge = handle.dataset.trim;
                        const startX = event.clientX;
                        const initialClips = state.clips.map(c => ({ ...c }));
                        const targetClip = initialClips[index];
                        if (!targetClip) return;
                        pushHistory();
                        state.selectedTrack = 'video';
                        state.selectedId = targetClip.id;

                        const onMove = moveEvent => {
                            const dx = moveEvent.clientX - startX;
                            const deltaSourceSec = (dx / state.pxPerSec) * (targetClip.speed || 1);
                            state.clips = Core.trimClip(initialClips, index, edge, deltaSourceSec);
                            const nextLayout = getLayout();
                            const updated = nextLayout.clips[index];
                            if (updated) {
                                state.playhead = edge === 'left' ? updated.startTime : Math.max(updated.startTime, updated.endTime - 0.02);
                            }
                            renderTimeline();
                            renderInspector();
                            syncMonitorToPlayhead(true);
                        };
                        const onUp = () => {
                            window.removeEventListener('mousemove', onMove);
                            window.removeEventListener('mouseup', onUp);
                            setStatus(`已调整「${targetClip.name}」的${edge === 'left' ? '入点' : '出点'}`);
                        };
                        window.addEventListener('mousemove', onMove);
                        window.addEventListener('mouseup', onUp);
                    });
                });
            });

            // Bind A1 linked audio clicks -> select parent video clip
            els.audioLinked.querySelectorAll('[data-linked-clip-id]').forEach(el => {
                el.addEventListener('click', event => {
                    event.stopPropagation();
                    state.selectedTrack = 'video';
                    state.selectedId = el.dataset.linkedClipId;
                    renderTimeline();
                    renderInspector();
                });
            });

            // Bind A2 standalone audio clips (drag horizontally + left/right trim + razor split)
            els.audioTrack.querySelectorAll('[data-audio-clip-id]').forEach(el => {
                const index = Number(el.dataset.audioClipIndex);
                const clipId = el.dataset.audioClipId;

                el.addEventListener('click', event => {
                    event.stopPropagation();
                    state.selectedTrack = 'audio';
                    state.selectedId = clipId;
                    if (state.tool === 'razor') {
                        const rect = els.audioTrack.getBoundingClientRect();
                        state.playhead = Math.max(0, (event.clientX - rect.left) / state.pxPerSec);
                        performSplitAtPlayhead();
                        return;
                    }
                    renderTimeline();
                    renderInspector();
                });

                el.addEventListener('mousedown', event => {
                    if (event.target.dataset.audioTrim || state.tool === 'razor') return;
                    event.stopPropagation();
                    pause();
                    state.selectedTrack = 'audio';
                    state.selectedId = clipId;
                    const startX = event.clientX;
                    const initialStart = Number(state.audioClips[index]?.startTime || 0);
                    let moved = false;
                    const onMove = moveEvent => {
                        const dx = moveEvent.clientX - startX;
                        if (!moved && Math.abs(dx) < 3) return;
                        if (!moved) {
                            moved = true;
                            pushHistory();
                        }
                        const nextStart = Math.max(0, Number((initialStart + dx / state.pxPerSec).toFixed(3)));
                        if (state.audioClips[index]) {
                            state.audioClips[index] = { ...state.audioClips[index], startTime: nextStart };
                            renderTimeline();
                            renderInspector();
                        }
                    };
                    const onUp = () => {
                        window.removeEventListener('mousemove', onMove);
                        window.removeEventListener('mouseup', onUp);
                        if (moved) setStatus('已移动音频片段位置');
                    };
                    window.addEventListener('mousemove', onMove);
                    window.addEventListener('mouseup', onUp);
                });

                el.querySelectorAll('[data-audio-trim]').forEach(handle => {
                    handle.addEventListener('mousedown', event => {
                        event.stopPropagation();
                        event.preventDefault();
                        pause();
                        const edge = handle.dataset.audioTrim;
                        const startX = event.clientX;
                        const initialAudio = state.audioClips.map(c => ({ ...c }));
                        const target = initialAudio[index];
                        if (!target) return;
                        pushHistory();
                        state.selectedTrack = 'audio';
                        state.selectedId = target.id;
                        const onMove = moveEvent => {
                            const dx = moveEvent.clientX - startX;
                            const deltaSourceSec = (dx / state.pxPerSec) * (target.speed || 1);
                            state.audioClips = Core.trimAudioClip(initialAudio, index, edge, deltaSourceSec);
                            renderTimeline();
                            renderInspector();
                        };
                        const onUp = () => {
                            window.removeEventListener('mousemove', onMove);
                            window.removeEventListener('mouseup', onUp);
                            setStatus(`已裁剪音频「${target.name}」的${edge === 'left' ? '入点' : '出点'}`);
                        };
                        window.addEventListener('mousemove', onMove);
                        window.addEventListener('mouseup', onUp);
                    });
                });
            });

            updateTimecodeAndPlayhead(layout);
            drawAllWaveforms();
        }

        function renderInspector() {
            const layout = getLayout();
            const isAudio = state.selectedTrack === 'audio';
            const list = isAudio ? state.audioClips : state.clips;
            const layoutList = isAudio ? layout.audioClips : layout.clips;
            const index = list.findIndex(c => c.id === state.selectedId);
            const clip = index >= 0 ? layoutList[index] : null;
            if (!clip) {
                els.inspector.innerHTML = `
                    <div class="nle-inspector-section">
                        <h4>未选中片段</h4>
                        <div style="font-size:12px;color:var(--nle-text-muted);line-height:1.6;">点击 V1 视频轨、A1 伴音轨或 A2 音频轨上的任意片段，即可调整入/出点、倍速、音量、分割或删除。</div>
                    </div>
                    <div class="nle-inspector-section">
                        <h4>常用快捷键</h4>
                        <div class="nle-shortcuts-list">
                            <div><span>播放 / 暂停</span><kbd>Space</kbd></div>
                            <div><span>在播放头分割</span><kbd>S</kbd></div>
                            <div><span>删除选中片段</span><kbd>Delete</kbd></div>
                            <div><span>选择工具 / 剃刀工具</span><kbd>V / C</kbd></div>
                            <div><span>撤销 / 重做</span><kbd>Ctrl+Z / Y</kbd></div>
                            <div><span>缩放时间轴</span><kbd>Alt + 滚轮</kbd></div>
                            <div><span>适配完整时间轴</span><kbd>Shift + Z</kbd></div>
                        </div>
                    </div>
                `;
                return;
            }

            const speedPresets = [0.5, 0.75, 1, 1.25, 1.5, 2];
            els.inspector.innerHTML = `
                <div class="nle-inspector-section">
                    <h4>${isAudio ? 'A2 音频片段' : 'V1 视频片段'}</h4>
                    <div class="nle-inspector-clip-name">${escapeHtml(clip.name)}</div>
                    <div class="nle-inspector-clip-meta">源时长 ${Core.formatTimecode(clip.sourceDuration)} · 输出 ${Core.formatTimecode(clip.outputDuration)}${isAudio ? ` · 起点 ${Core.formatTimecode(clip.startTime)}` : ''}</div>
                </div>

                <div class="nle-inspector-section">
                    <h4>裁剪区间 (秒)</h4>
                    <div class="nle-prop-grid">
                        <label class="nle-prop-field">
                            <span>入点 (In)</span>
                            <input type="number" step="0.1" min="0" max="${Math.max(0, clip.outPoint - Core.MIN_CLIP_DURATION).toFixed(2)}" value="${clip.inPoint.toFixed(2)}" data-prop-in>
                        </label>
                        <label class="nle-prop-field">
                            <span>出点 (Out)</span>
                            <input type="number" step="0.1" min="${(clip.inPoint + Core.MIN_CLIP_DURATION).toFixed(2)}" max="${clip.sourceDuration.toFixed(2)}" value="${clip.outPoint.toFixed(2)}" data-prop-out>
                        </label>
                    </div>
                    <button type="button" class="nle-btn" data-prop-reset-trim>恢复完整时长</button>
                </div>

                <div class="nle-inspector-section">
                    <h4>播放倍速 (${clip.speed}x)</h4>
                    <div class="nle-speed-presets">
                        ${speedPresets.map(sp => `<button type="button" class="nle-chip ${Math.abs(clip.speed - sp) < 0.01 ? 'active' : ''}" data-prop-speed="${sp}">${sp}x</button>`).join('')}
                    </div>
                </div>

                <div class="nle-inspector-section">
                    <h4>音频音量 (${clip.muted ? '已静音' : `${Math.round(clip.volume * 100)}%`})</h4>
                    <label class="nle-prop-field">
                        <input type="range" min="0" max="2" step="0.05" value="${clip.muted ? 0 : clip.volume}" data-prop-volume>
                    </label>
                    <label class="nle-mute-toggle">
                        <input type="checkbox" ${clip.muted ? 'checked' : ''} data-prop-muted>
                        <span>静音此片段</span>
                    </label>
                </div>

                <div class="nle-inspector-section">
                    <h4>快捷操作</h4>
                    <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
                        <button type="button" class="nle-btn" data-prop-split>✂ 分割</button>
                        <button type="button" class="nle-btn" data-prop-dup>复制片段</button>
                    </div>
                    <button type="button" class="nle-btn danger" data-prop-del>🗑 删除此片段</button>
                </div>
            `;

            const updateClipProp = patch => {
                pushHistory();
                const targetList = isAudio ? state.audioClips : state.clips;
                const current = targetList[index];
                if (!current) return;
                targetList[index] = { ...current, ...patch };
                renderTimeline();
                renderInspector();
                syncMonitorToPlayhead(true);
            };

            const inInput = els.inspector.querySelector('[data-prop-in]');
            const outInput = els.inspector.querySelector('[data-prop-out]');
            inInput?.addEventListener('change', () => {
                const val = Number(inInput.value);
                if (!Number.isFinite(val)) return;
                updateClipProp({ inPoint: Number(Math.max(0, Math.min(clip.outPoint - Core.MIN_CLIP_DURATION, val)).toFixed(3)) });
            });
            outInput?.addEventListener('change', () => {
                const val = Number(outInput.value);
                if (!Number.isFinite(val)) return;
                updateClipProp({ outPoint: Number(Math.max(clip.inPoint + Core.MIN_CLIP_DURATION, Math.min(clip.sourceDuration, val)).toFixed(3)) });
            });
            els.inspector.querySelector('[data-prop-reset-trim]')?.addEventListener('click', () => {
                updateClipProp({ inPoint: 0, outPoint: clip.sourceDuration });
            });
            els.inspector.querySelectorAll('[data-prop-speed]').forEach(btn => {
                btn.addEventListener('click', () => updateClipProp({ speed: Number(btn.dataset.propSpeed) || 1 }));
            });
            const volInput = els.inspector.querySelector('[data-prop-volume]');
            volInput?.addEventListener('change', () => {
                const vol = Math.max(0, Math.min(2, Number(volInput.value)));
                updateClipProp({ volume: vol, muted: vol <= 0.001 });
            });
            const muteBox = els.inspector.querySelector('[data-prop-muted]');
            muteBox?.addEventListener('change', () => updateClipProp({ muted: Boolean(muteBox.checked) }));
            els.inspector.querySelector('[data-prop-split]')?.addEventListener('click', performSplitAtPlayhead);
            els.inspector.querySelector('[data-prop-dup]')?.addEventListener('click', duplicateSelectedClip);
            els.inspector.querySelector('[data-prop-del]')?.addEventListener('click', deleteSelectedClip);
        }

        function renderAll() {
            renderMediaPool();
            renderTimeline();
            renderInspector();
        }

        function performSplitAtPlayhead() {
            pause();
            if (state.selectedTrack === 'audio' && state.selectedId) {
                const res = Core.splitAudioClipAtTime(state.audioClips, state.selectedId, state.playhead);
                if (!res) {
                    setStatus('请将播放头移动到选中的音频片段内部再进行分割');
                    return;
                }
                pushHistory();
                state.audioClips = res.audioClips;
                state.selectedId = res.selectedId;
                renderAll();
                syncMonitorToPlayhead(true);
                setStatus('已在播放头处分割音频片段');
                return;
            }
            const res = Core.splitClipAtTime(state.clips, state.playhead);
            if (!res) {
                setStatus('请将播放头移动到片段内部（距离首尾至少 0.1 秒）再进行分割');
                return;
            }
            pushHistory();
            state.clips = res.clips;
            state.selectedTrack = 'video';
            state.selectedId = res.selectedId;
            renderAll();
            syncMonitorToPlayhead(true);
            setStatus('已在播放头处分割视频片段');
        }

        function duplicateSelectedClip() {
            if (state.selectedTrack === 'audio') {
                const index = state.audioClips.findIndex(c => c.id === state.selectedId);
                if (index < 0) return;
                pushHistory();
                const src = state.audioClips[index];
                const copy = {
                    ...src,
                    id: `aclip_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
                    startTime: Number((Number(src.startTime || 0) + Core.clipOutputDuration(src)).toFixed(3)),
                };
                state.audioClips.splice(index + 1, 0, copy);
                state.selectedId = copy.id;
                renderAll();
                setStatus(`已复制音频片段「${src.name}」`);
                return;
            }
            const index = state.clips.findIndex(c => c.id === state.selectedId);
            if (index < 0) return;
            pushHistory();
            const src = state.clips[index];
            const copy = {
                ...src,
                id: `clip_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
            };
            state.clips.splice(index + 1, 0, copy);
            state.selectedId = copy.id;
            renderAll();
            setStatus(`已复制片段「${src.name}」`);
        }

        function deleteSelectedClip() {
            pause();
            if (state.selectedTrack === 'audio') {
                const index = state.audioClips.findIndex(c => c.id === state.selectedId);
                if (index < 0) return;
                pushHistory();
                const removed = state.audioClips[index];
                state.audioClips.splice(index, 1);
                state.selectedId = state.audioClips[Math.min(index, state.audioClips.length - 1)]?.id || state.clips[0]?.id || '';
                if (!state.audioClips.length && state.clips.length) state.selectedTrack = 'video';
                renderAll();
                syncMonitorToPlayhead(true);
                setStatus(`已删除音频片段「${removed.name}」`);
                return;
            }
            const index = state.clips.findIndex(c => c.id === state.selectedId);
            if (index < 0) return;
            pushHistory();
            const removed = state.clips[index];
            state.clips = Core.deleteClipAtIndex(state.clips, index);
            state.selectedId = state.clips[Math.min(index, state.clips.length - 1)]?.id || '';
            renderAll();
            syncMonitorToPlayhead(true);
            setStatus(`已删除片段「${removed.name}」`);
        }

        function setZoom(nextPxPerSec, anchorClientX = null) {
            const prevPx = state.pxPerSec;
            const clamped = Math.max(10, Math.min(320, Math.round(nextPxPerSec)));
            if (clamped === prevPx && els.zoomSlider) {
                els.zoomSlider.value = String(clamped);
                if (els.zoomLabel) els.zoomLabel.textContent = `${Math.round((clamped / 64) * 100)}%`;
                return;
            }
            let anchorTime = null;
            let anchorOffsetX = 0;
            if (anchorClientX != null && els.scroll) {
                const rect = els.scroll.getBoundingClientRect();
                anchorOffsetX = Math.max(0, Math.min(rect.width, anchorClientX - rect.left));
                anchorTime = (els.scroll.scrollLeft + anchorOffsetX) / prevPx;
            }
            state.pxPerSec = clamped;
            if (els.zoomSlider) els.zoomSlider.value = String(state.pxPerSec);
            if (els.zoomLabel) els.zoomLabel.textContent = `${Math.round((state.pxPerSec / 64) * 100)}%`;
            renderTimeline();
            if (anchorTime != null && els.scroll) {
                els.scroll.scrollLeft = Math.max(0, anchorTime * state.pxPerSec - anchorOffsetX);
                syncTimelineScrollbar();
            }
        }

        function fitZoomToTimeline(notify = false) {
            const layout = getLayout();
            if (!layout.totalDuration) return;
            const avail = Math.max(240, (els.scroll.clientWidth || 720) - 36);
            setZoom(avail / layout.totalDuration);
            if (els.scroll) {
                els.scroll.scrollLeft = 0;
                syncTimelineScrollbar();
            }
            if (notify) setStatus(`已适配完整时间轴（总时长 ${Core.formatTimecode(layout.totalDuration)}）`);
        }

        // Scrubbing on ruler / playhead
        function startScrub(event) {
            event.preventDefault();
            pause();
            const updateFromClientX = clientX => {
                const rect = els.ruler.getBoundingClientRect();
                const x = Math.max(0, clientX - rect.left);
                const layout = getLayout();
                state.playhead = Math.max(0, Math.min(layout.totalDuration, x / state.pxPerSec));
                updateTimecodeAndPlayhead(layout);
                syncMonitorToPlayhead(true);
            };
            updateFromClientX(event.clientX);
            const onMove = e => updateFromClientX(e.clientX);
            const onUp = () => {
                window.removeEventListener('mousemove', onMove);
                window.removeEventListener('mouseup', onUp);
            };
            window.addEventListener('mousemove', onMove);
            window.addEventListener('mouseup', onUp);
        }

        els.ruler.addEventListener('mousedown', startScrub);
        els.playheadHead.addEventListener('mousedown', event => {
            event.stopPropagation();
            startScrub(event);
        });

        // V1 Track drag & drop (reorder video clips + drop from Media Pool)
        els.track.addEventListener('dragover', event => {
            if (!state.dragSourceType) return;
            event.preventDefault();
            if (event.dataTransfer) event.dataTransfer.dropEffect = state.dragSourceType === 'media' ? 'copy' : 'move';
            els.track.classList.add('is-drag-over');
            const { insertIndex, indicatorX } = computeDropSlotIndex(event.clientX);
            state.dragInsertIndex = insertIndex;
            els.dropIndicator.hidden = false;
            els.dropIndicator.style.left = `${indicatorX}px`;
        });
        els.track.addEventListener('dragleave', event => {
            if (!els.track.contains(event.relatedTarget)) {
                els.dropIndicator.hidden = true;
                els.track.classList.remove('is-drag-over');
            }
        });
        els.track.addEventListener('drop', event => {
            event.preventDefault();
            const { insertIndex, timeAtX } = computeDropSlotIndex(event.clientX);
            const sourceType = state.dragSourceType;
            const fromClipIdx = state.dragClipIndex;
            const fromMediaIdx = state.dragMediaIndex;
            clearDragVisuals();

            if (sourceType === 'media' && fromMediaIdx >= 0) {
                const media = state.mediaPool[fromMediaIdx];
                if (!media) return;
                if ((media.mediaKind || media.media_kind) === 'audio') {
                    addMediaPoolItemToTimeline(media, timeAtX);
                    return;
                }
                pushHistory();
                const res = Core.insertMediaAtIndex(state.clips, media, insertIndex);
                state.clips = res.clips;
                state.selectedTrack = 'video';
                state.selectedId = res.insertedClip.id;
                renderAll();
                syncMonitorToPlayhead(true);
                void ensureWaveformsForUrls([res.insertedClip.sourceUrl]);
                setStatus(`已将「${media.name}」插入到第 ${insertIndex + 1} 段`);
            } else if (sourceType === 'clip' && fromClipIdx >= 0) {
                if (insertIndex === fromClipIdx || insertIndex === fromClipIdx + 1) return;
                pushHistory();
                const moved = state.clips[fromClipIdx];
                state.clips = Core.reorderClip(state.clips, fromClipIdx, insertIndex);
                state.selectedTrack = 'video';
                state.selectedId = moved?.id || state.selectedId;
                renderAll();
                syncMonitorToPlayhead(true);
                setStatus(`已调整片段「${moved?.name || ''}」的顺序`);
            }
        });

        // A2 Audio Track drag & drop from Media Pool
        els.audioTrack.addEventListener('dragover', event => {
            if (state.dragSourceType !== 'media') return;
            event.preventDefault();
            els.audioTrack.classList.add('is-drag-over');
            const rect = els.audioTrack.getBoundingClientRect();
            const x = Math.max(0, event.clientX - rect.left);
            els.dropIndicator.hidden = false;
            els.dropIndicator.style.left = `${x}px`;
        });
        els.audioTrack.addEventListener('dragleave', event => {
            if (!els.audioTrack.contains(event.relatedTarget)) {
                els.dropIndicator.hidden = true;
                els.audioTrack.classList.remove('is-drag-over');
            }
        });
        els.audioTrack.addEventListener('drop', event => {
            event.preventDefault();
            const rect = els.audioTrack.getBoundingClientRect();
            const timeAtX = Math.max(0, (event.clientX - rect.left) / state.pxPerSec);
            const fromMediaIdx = state.dragMediaIndex;
            clearDragVisuals();
            if (fromMediaIdx < 0) return;
            const media = state.mediaPool[fromMediaIdx];
            if (!media) return;
            if ((media.mediaKind || media.media_kind) !== 'audio' && media.audio === false) {
                setStatus('该视频素材没有音轨，无法拖入音频轨');
                return;
            }
            pushHistory();
            const aclip = Core.createAudioClipFromMedia(media, timeAtX);
            state.audioClips.push(aclip);
            state.selectedTrack = 'audio';
            state.selectedId = aclip.id;
            renderAll();
            syncMonitorToPlayhead(true);
            void ensureWaveformsForUrls([aclip.sourceUrl]);
            setStatus(`已将「${media.name}」添加到 A2 音频轨 (${Core.formatTimecode(timeAtX)})`);
        });

        // HTML5 external OS file drop on Media Pool (supports Electron/WebView file.path in-place, else prompts native picker)
        els.mediaPool.addEventListener('dragover', event => {
            if (state.dragSourceType) return;
            event.preventDefault();
            els.mediaPool.classList.add('is-file-drop');
        });
        els.mediaPool.addEventListener('dragleave', event => {
            if (!els.mediaPool.contains(event.relatedTarget)) els.mediaPool.classList.remove('is-file-drop');
        });
        els.mediaPool.addEventListener('drop', event => {
            if (state.dragSourceType) return;
            event.preventDefault();
            els.mediaPool.classList.remove('is-file-drop');
            const files = [...(event.dataTransfer?.files || [])];
            const paths = files.map(f => f?.path).filter(Boolean);
            if (paths.length) {
                void handleExternalPathsDropped(paths, 'pool');
            } else if (files.length) {
                setStatus('浏览器安全限制无法读取本地原路径，请点击媒体池右上角「+ 导入素材」进行原位引用（零拷贝）');
            }
        });

        // Tauri native drag-drop listener (delivers real absolute OS file paths for zero-copy in-place import!)
        if (root.__TAURI__?.event?.listen) {
            Promise.resolve(root.__TAURI__.event.listen('tauri://drag-drop', event => {
                if (disposed) return;
                const paths = event?.payload?.paths;
                if (Array.isArray(paths) && paths.length) {
                    const pos = event?.payload?.position;
                    const overTimeline = Boolean(pos && els.scroll && pos.y >= els.scroll.getBoundingClientRect().top);
                    void handleExternalPathsDropped(paths, overTimeline ? 'timeline' : 'pool');
                }
            })).then(unlisten => {
                if (disposed) unlisten?.();
                else tauriUnlistenDrop = unlisten;
            }).catch(() => {});
        }

        // Clicking empty track area moves playhead
        [els.track, els.audioLinked, els.audioTrack].forEach(lane => {
            lane.addEventListener('mousedown', event => {
                if (event.target !== lane) return;
                startScrub(event);
            });
        });

        // Built-in elegant horizontal timeline drag scrollbar
        function syncTimelineScrollbar() {
            if (!els.scroll || !els.sbTrack || !els.sbThumb) return;
            const scrollWidth = Math.max(1, els.scroll.scrollWidth);
            const clientWidth = Math.max(1, els.scroll.clientWidth);
            const trackWidth = Math.max(1, els.sbTrack.clientWidth);
            const maxScroll = Math.max(0, scrollWidth - clientWidth);
            if (maxScroll <= 1) {
                els.sbThumb.style.width = `${trackWidth}px`;
                els.sbThumb.style.left = '0px';
                return;
            }
            const ratio = Math.min(1, clientWidth / scrollWidth);
            const thumbWidth = Math.max(36, Math.round(trackWidth * ratio));
            const maxThumbLeft = Math.max(0, trackWidth - thumbWidth);
            const thumbLeft = Math.round((els.scroll.scrollLeft / maxScroll) * maxThumbLeft);
            els.sbThumb.style.width = `${thumbWidth}px`;
            els.sbThumb.style.left = `${thumbLeft}px`;
        }

        els.scroll.addEventListener('scroll', syncTimelineScrollbar, { passive: true });
        els.sbThumb.addEventListener('mousedown', event => {
            event.preventDefault();
            event.stopPropagation();
            const startX = event.clientX;
            const startScrollLeft = els.scroll.scrollLeft;
            const scrollWidth = Math.max(1, els.scroll.scrollWidth);
            const clientWidth = Math.max(1, els.scroll.clientWidth);
            const maxScroll = Math.max(0, scrollWidth - clientWidth);
            const trackWidth = Math.max(1, els.sbTrack.clientWidth);
            const thumbWidth = Math.max(36, els.sbThumb.offsetWidth);
            const maxThumbLeft = Math.max(1, trackWidth - thumbWidth);
            els.sbThumb.classList.add('is-dragging');
            const onMove = moveEvent => {
                if (maxScroll <= 0) return;
                const dx = moveEvent.clientX - startX;
                els.scroll.scrollLeft = Math.max(0, Math.min(maxScroll, startScrollLeft + (dx / maxThumbLeft) * maxScroll));
                syncTimelineScrollbar();
            };
            const onUp = () => {
                els.sbThumb.classList.remove('is-dragging');
                window.removeEventListener('mousemove', onMove);
                window.removeEventListener('mouseup', onUp);
            };
            window.addEventListener('mousemove', onMove);
            window.addEventListener('mouseup', onUp);
        });
        els.sbTrack.addEventListener('mousedown', event => {
            if (event.target === els.sbThumb) return;
            const rect = els.sbTrack.getBoundingClientRect();
            const clickX = Math.max(0, Math.min(rect.width, event.clientX - rect.left));
            const scrollWidth = Math.max(1, els.scroll.scrollWidth);
            const clientWidth = Math.max(1, els.scroll.clientWidth);
            const maxScroll = Math.max(0, scrollWidth - clientWidth);
            const ratio = rect.width > 0 ? clickX / rect.width : 0;
            els.scroll.scrollLeft = Math.max(0, Math.min(maxScroll, ratio * scrollWidth - clientWidth / 2));
            syncTimelineScrollbar();
        });
        // Alt + Wheel (and Ctrl + Wheel) zoom anchored at cursor; normal wheel scrolls horizontally
        const handleTimelineWheel = event => {
            if (event.altKey || event.ctrlKey) {
                event.preventDefault();
                event.stopPropagation();
                setZoom(state.pxPerSec * (event.deltaY < 0 ? 1.18 : 0.85), event.clientX);
                return;
            }
            const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
            if (delta && els.scroll) {
                event.preventDefault();
                els.scroll.scrollLeft += delta;
                syncTimelineScrollbar();
            }
        };
        (els.timelinePanel || els.scroll).addEventListener('wheel', handleTimelineWheel, { passive: false });
        window.addEventListener('resize', syncTimelineScrollbar);

        // Controls
        els.importBtn?.addEventListener('click', () => { void handleImportLocalFiles(); });
        els.playBtn.addEventListener('click', togglePlay);
        overlay.querySelector('[data-nle-jump-start]').addEventListener('click', () => {
            pause(); state.playhead = 0; updateTimecodeAndPlayhead(); syncMonitorToPlayhead(true);
        });
        overlay.querySelector('[data-nle-jump-end]').addEventListener('click', () => {
            pause(); state.playhead = getLayout().totalDuration; updateTimecodeAndPlayhead(); syncMonitorToPlayhead(true);
        });
        overlay.querySelector('[data-nle-step-back]').addEventListener('click', () => {
            pause(); state.playhead = Math.max(0, state.playhead - 1 / (state.fps || 30)); updateTimecodeAndPlayhead(); syncMonitorToPlayhead(true);
        });
        overlay.querySelector('[data-nle-step-forward]').addEventListener('click', () => {
            pause(); state.playhead = Math.min(getLayout().totalDuration, state.playhead + 1 / (state.fps || 30)); updateTimecodeAndPlayhead(); syncMonitorToPlayhead(true);
        });
        els.muteBtn.addEventListener('click', () => {
            state.mutedMonitor = !state.mutedMonitor;
            els.muteBtn.textContent = state.mutedMonitor ? '🔇' : '🔊';
            syncMonitorToPlayhead(false);
        });

        overlay.querySelectorAll('[data-nle-tool]').forEach(btn => {
            btn.addEventListener('click', () => setTool(btn.dataset.nleTool));
        });
        overlay.querySelector('[data-nle-split]').addEventListener('click', performSplitAtPlayhead);
        overlay.querySelector('[data-nle-duplicate]').addEventListener('click', duplicateSelectedClip);
        overlay.querySelector('[data-nle-delete]').addEventListener('click', deleteSelectedClip);
        els.undoBtn.addEventListener('click', undo);
        els.redoBtn.addEventListener('click', redo);
        overlay.querySelector('[data-nle-zoom-out]').addEventListener('click', () => setZoom(state.pxPerSec / 1.25));
        overlay.querySelector('[data-nle-zoom-in]').addEventListener('click', () => setZoom(state.pxPerSec * 1.25));
        overlay.querySelector('[data-nle-zoom-fit]').addEventListener('click', () => fitZoomToTimeline(true));
        els.zoomSlider.addEventListener('input', () => setZoom(Number(els.zoomSlider.value)));

        els.codecSelect.addEventListener('change', () => { state.codec = els.codecSelect.value; });
        els.resSelect.addEventListener('change', () => { state.resolution = els.resSelect.value; });
        els.fpsSelect.addEventListener('change', () => { state.fps = Number(els.fpsSelect.value) || 30; });

        overlay.querySelector('[data-nle-reset]').addEventListener('click', () => {
            pause();
            pushHistory();
            state.clips = Core.buildDefaultTimeline(state.mediaPool);
            state.selectedTrack = 'video';
            state.selectedId = state.clips[0]?.id || '';
            state.playhead = 0;
            renderAll();
            syncMonitorToPlayhead(true);
            setStatus('已按输入顺序重新平铺 V1 视频轨');
        });

        function saveDraftToNode() {
            options.onSaveDraft?.({
                clips: state.clips.map(c => ({ ...c })),
                audioClips: state.audioClips.map(c => ({ ...c })),
                importedMedia: state.importedMedia.map(m => ({ ...m })),
                resolution: state.resolution,
                fps: state.fps,
                codec: state.codec,
                customTimeline: true,
            });
        }

        els.saveDraftBtn.addEventListener('click', () => {
            saveDraftToNode();
            close(false);
            options.toast?.('剪辑时间线已保存到节点');
        });
        overlay.querySelector('[data-nle-close]').addEventListener('click', () => {
            saveDraftToNode();
            close(false);
        });

        els.exportBtn.addEventListener('click', async () => {
            if (state.exporting) return;
            if (!state.clips.length) {
                setStatus('V1 视频轨没有可导出的片段，请先添加视频素材');
                return;
            }
            pause();
            saveDraftToNode();
            state.exporting = true;
            els.exportBtn.disabled = true;
            els.saveDraftBtn.disabled = true;
            els.exportBtn.textContent = '正在渲染导出…';
            setStatus('正在使用 FFmpeg 拼接混音并导出，请稍候…', true);
            try {
                await options.onExport?.({
                    clips: state.clips.map(c => ({ ...c })),
                    audioClips: state.audioClips.map(c => ({ ...c })),
                    importedMedia: state.importedMedia.map(m => ({ ...m })),
                    resolution: state.resolution,
                    fps: state.fps,
                    codec: state.codec,
                    mode: 'timeline',
                });
                close(false);
            } catch (err) {
                setStatus(`导出失败：${err?.message || err}`);
                els.exportBtn.disabled = false;
                els.saveDraftBtn.disabled = false;
                els.exportBtn.innerHTML = '<i data-lucide="download" class="w-3.5 h-3.5"></i><span>导出并输出到画布</span>';
                state.exporting = false;
            }
        });

        function onKeyDown(event) {
            if (disposed) return;
            const tag = (event.target?.tagName || '').toLowerCase();
            const isInput = tag === 'input' || tag === 'textarea' || tag === 'select';
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                if (!state.exporting) {
                    saveDraftToNode();
                    close(false);
                }
                return;
            }
            if (isInput) return;
            if (event.code === 'Space') {
                event.preventDefault(); event.stopPropagation(); togglePlay();
            } else if (event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === 'z') {
                event.preventDefault(); event.stopPropagation(); fitZoomToTimeline(true);
            } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
                event.preventDefault(); event.stopPropagation();
                if (event.shiftKey) redo(); else undo();
            } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
                event.preventDefault(); event.stopPropagation(); redo();
            } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd') {
                event.preventDefault(); event.stopPropagation(); duplicateSelectedClip();
            } else if (event.key.toLowerCase() === 's' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'b')) {
                event.preventDefault(); event.stopPropagation(); performSplitAtPlayhead();
            } else if (event.key === 'Delete' || event.key === 'Backspace') {
                event.preventDefault(); event.stopPropagation(); deleteSelectedClip();
            } else if (event.key.toLowerCase() === 'v') {
                event.preventDefault(); setTool('select');
            } else if (event.key.toLowerCase() === 'c') {
                event.preventDefault(); setTool('razor');
            } else if (event.key === 'ArrowLeft' || event.key === ',') {
                event.preventDefault(); pause();
                state.playhead = Math.max(0, state.playhead - (event.shiftKey ? 1 : 0.1));
                updateTimecodeAndPlayhead(); syncMonitorToPlayhead(true);
            } else if (event.key === 'ArrowRight' || event.key === '.') {
                event.preventDefault(); pause();
                state.playhead = Math.min(getLayout().totalDuration, state.playhead + (event.shiftKey ? 1 : 0.1));
                updateTimecodeAndPlayhead(); syncMonitorToPlayhead(true);
            } else if (event.key === 'Home') {
                event.preventDefault(); pause(); state.playhead = 0; updateTimecodeAndPlayhead(); syncMonitorToPlayhead(true);
            } else if (event.key === 'End') {
                event.preventDefault(); pause(); state.playhead = getLayout().totalDuration; updateTimecodeAndPlayhead(); syncMonitorToPlayhead(true);
            }
        }
        window.addEventListener('keydown', onKeyDown, true);

        function close(save = false) {
            if (disposed) return;
            if (save) saveDraftToNode();
            disposed = true;
            pause();
            if (tauriUnlistenDrop) {
                try { tauriUnlistenDrop(); } catch (_) {}
                tauriUnlistenDrop = null;
            }
            window.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('resize', syncTimelineScrollbar);
            try {
                els.monitor.pause();
                els.monitor.removeAttribute('src');
                els.monitor.load();
            } catch (_) {}
            audioPlayers.clear();
            overlay.remove();
            if (activeSession?.overlay === overlay) activeSession = null;
        }

        // Initial render + async metadata probe + waveform fetch
        renderAll();
        syncMonitorToPlayhead(true);
        requestAnimationFrame(syncTimelineScrollbar);

        const allUrls = [
            ...state.mediaPool.map(i => i.url),
            ...state.clips.map(c => c.sourceUrl),
            ...state.audioClips.map(c => c.sourceUrl),
        ];
        void Core.probeUrlsBatch(allUrls).then(cache => {
            if (disposed) return;
            state.clips = Core.hydrateClipsWithProbes(state.clips, cache);
            state.audioClips = Core.hydrateClipsWithProbes(state.audioClips, cache);
            renderAll();
            fitZoomToTimeline();
            syncMonitorToPlayhead(true);
            const audioUrls = [
                ...state.clips.filter(c => c.hasAudio !== false).map(c => c.sourceUrl),
                ...state.audioClips.map(c => c.sourceUrl),
            ];
            void ensureWaveformsForUrls(audioUrls);
        });

        activeSession = { overlay, close };
        return activeSession;
    }

    root.CanvasVideoEditorModal = { open };
})(typeof window !== 'undefined' ? window : globalThis);
