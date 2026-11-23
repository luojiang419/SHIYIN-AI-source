(function () {
    'use strict';

    const invoke = (command, args) => {
        const call = window.__TAURI__?.core?.invoke || window.__TAURI_INTERNALS__?.invoke;
        if (!call) return Promise.reject(new Error('自动更新只在 Windows 桌面版中可用。'));
        return call(command, args);
    };

    let activeModal = null;
    let checking = false;

    function closeModal() {
        activeModal?.remove();
        activeModal = null;
    }

    function showModal(info) {
        closeModal();
        const version = `v${String(info.latestVersion || '').replace(/^v/i, '')}`;
        const notes = String(info.releaseNotes || '').trim() || '本次 Release 未提供更新说明。';
        const modal = document.createElement('div');
        modal.className = 'studio-modal';
        modal.innerHTML = `
            <div class="studio-modal-panel" role="dialog" aria-modal="true" aria-label="更新已下载完成">
                <div class="studio-modal-head"><div><div class="studio-modal-kicker">SHIYIN AI</div><h2 class="studio-modal-title">发现新更新</h2></div><button class="studio-modal-close" type="button" aria-label="关闭">×</button></div>
                <div class="studio-modal-body"><p class="studio-modal-copy">新版本 ${version} 已准备好。现在更新会关闭并重启软件；也可以安排到下次启动时更新。</p><div class="update-notes-box"><div class="update-notes-head"><strong>更新说明</strong><span class="update-notes-version">${version}</span></div><p class="update-notes-empty"></p></div></div>
                <div class="studio-modal-actions"><button class="studio-modal-btn" type="button" data-action="defer">下次启动更新</button><button class="studio-modal-btn primary" type="button" data-action="apply">立即更新</button></div>
            </div>`;
        modal.querySelector('.update-notes-empty').textContent = notes;
        modal.querySelector('.studio-modal-title').textContent = info.downloaded ? '更新已下载完成' : info.kind === 'hot' ? '发现局域网热更新' : '发现软件更新';
        modal.querySelector('.studio-modal-copy').textContent = `${info.kind === 'hot' ? '热更新' : '新版本'} ${version} · ${(Number(info.assetSize || 0) / 1048576).toFixed(1)} MB。点击立即更新后下载并验证，完成后自动退出、安装并重新启动。请先保存正在编辑的内容。`;
        modal.querySelector('[data-action="defer"]').textContent = info.downloaded ? '下次启动更新' : '稍后提醒';
        modal.querySelector('.studio-modal-close').addEventListener('click', closeModal);
        modal.querySelector('[data-action="defer"]').addEventListener('click', async () => {
            try {
                if (info.downloaded) await invoke('defer_downloaded_update');
                closeModal();
                if (info.downloaded) alert(`已安排在下次启动时更新到 ${version}。`);
            } catch (error) { alert(`安排更新失败：${error.message || error}`); }
        });
        const button = modal.querySelector('[data-action="apply"]');
        let applying = false;
        const applyUpdate = async () => {
            if (applying) return;
            applying = true;
            let activityTimer = 0;
            button.disabled = true;
            button.textContent = '正在启动更新器…';
            try {
                if (!info.downloaded) {
                    const started = Date.now();
                    const renderActivity = () => { button.textContent = `正在处理… ${Math.floor((Date.now() - started) / 1000)}秒`; };
                    renderActivity();
                    activityTimer = setInterval(renderActivity, 1000);
                    modal.querySelector('.studio-modal-copy').textContent = '正在下载单个增量包，并在本机解包、校验变化文件。较慢磁盘可能需要一些时间，中断后可重试并续传。';
                    await invoke('download_update');
                    info.downloaded = true;
                }
                clearInterval(activityTimer);
                button.textContent = '正在启动独立更新器…';
                await invoke('apply_downloaded_update');
            } catch (error) {
                applying = false;
                button.disabled = false;
                button.textContent = '重试更新';
                modal.querySelector('.studio-modal-close').hidden = false;
                alert(`更新失败：${error.message || error}`);
            }
            finally { clearInterval(activityTimer); }
        };
        button.addEventListener('click', applyUpdate);
        document.body.append(modal);
        activeModal = modal;
        if (info.continuation) {
            modal.querySelector('.studio-modal-title').textContent = '正在自动补齐更新';
            modal.querySelector('[data-action="defer"]').hidden = true;
            modal.querySelector('.studio-modal-close').hidden = true;
            setTimeout(applyUpdate, 0);
        }
    }

    function showStatusModal(title, message) {
        closeModal();
        const modal = document.createElement('div');
        modal.className = 'studio-modal';
        modal.innerHTML = `
            <div class="studio-modal-panel" role="dialog" aria-modal="true" aria-label="${title}">
                <div class="studio-modal-head"><div><div class="studio-modal-kicker">SHIYIN AI</div><h2 class="studio-modal-title"></h2></div><button class="studio-modal-close" type="button" aria-label="关闭">×</button></div>
                <div class="studio-modal-body"><p class="studio-modal-copy"></p></div>
                <div class="studio-modal-actions"><button class="studio-modal-btn primary" type="button" data-action="confirm">确定</button></div>
            </div>`;
        modal.querySelector('.studio-modal-title').textContent = title;
        modal.querySelector('.studio-modal-copy').textContent = message;
        modal.querySelector('.studio-modal-close').addEventListener('click', closeModal);
        modal.querySelector('[data-action="confirm"]').addEventListener('click', closeModal);
        document.body.append(modal);
        activeModal = modal;
    }

    async function checkAndDownload(options = {}) {
        if (checking) return;
        checking = true;
        const button = options.button;
        const originalText = button?.textContent;
        if (button) { button.disabled = true; button.textContent = '正在检查…'; }
        try {
            const result = await invoke('check_for_update');
            // 补齐计划跨重启续跑时静默处理，避免每个中间版本都弹出一次提示。
            // 即使当前清单暂时不可用，也要保留续跑状态并交给后台重试。
            if (result.continuation) {
                if (!result.available) return result;
                if (!result.downloaded) await invoke('download_update');
                await invoke('apply_downloaded_update');
                return result;
            }
            if (!result.available) {
                if (options.manual) showStatusModal('当前已是最新版本', `当前版本 v${result.currentVersion} 已是最新版本。`);
                return result;
            }
            if (options.continuationOnly && !result.continuation) return result;
            showModal(result);
            return result;
        } catch (error) {
            if (options.manual) showStatusModal('检查更新失败', String(error?.message || error || '未知错误'));
            throw error;
        } finally {
            checking = false;
            if (button) { button.disabled = false; button.textContent = originalText || '检查更新'; }
        }
    }

    window.openDesktopUpdater = () => checkAndDownload({manual: true}).catch(() => {});

    function reply(target, origin, requestId, payload) {
        target?.postMessage({type: 'desktop-update-settings:response', requestId, ...payload}, origin || location.origin);
    }

    async function saveCanvasDownloads(items = []) {
        const directory = await invoke('choose_download_directory');
        if (!directory) return {cancelled: true, count: 0};
        let count = 0;
        for (const item of Array.isArray(items) ? items : []) {
            const url = String(item?.url || '').trim();
            const name = String(item?.name || '').trim();
            if (!url || !name) continue;
            const response = await fetch(url);
            if (!response.ok) throw new Error(`下载 ${name} 失败（HTTP ${response.status}）`);
            const bytes = Array.from(new Uint8Array(await response.arrayBuffer()));
            await invoke('write_download_file', {directory, filename: name, data: bytes});
            count += 1;
        }
        return {cancelled: false, count};
    }

    function replyCanvasDownload(target, origin, requestId, payload) {
        target?.postMessage({type: 'desktop-canvas-download:response', requestId, ...payload}, origin || location.origin);
    }

    window.addEventListener('message', async event => {
        if (event.origin && event.origin !== location.origin) return;
        const data = event.data || {};
        if (data.type === 'desktop-update-settings:get') {
            try { reply(event.source, event.origin, data.requestId, {settings: await invoke('get_update_settings')}); }
            catch (error) { reply(event.source, event.origin, data.requestId, {error: error.message || String(error)}); }
        }
        if (data.type === 'desktop-update-settings:save') {
            try { reply(event.source, event.origin, data.requestId, {settings: await invoke('save_update_settings', {settings: data.settings})}); }
            catch (error) { reply(event.source, event.origin, data.requestId, {error: error.message || String(error)}); }
        }
        if (data.type === 'desktop-update:check') {
            checkAndDownload({manual: true}).then(result => reply(event.source, event.origin, data.requestId, {result})).catch(error => reply(event.source, event.origin, data.requestId, {error: error.message || String(error)}));
        }
        if (data.type === 'desktop-canvas-download:save') {
            try {
                const result = await saveCanvasDownloads(data.items);
                replyCanvasDownload(event.source, event.origin, data.requestId, result);
            } catch (error) {
                replyCanvasDownload(event.source, event.origin, data.requestId, {error: error.message || String(error)});
            }
        }
    });

    document.addEventListener('DOMContentLoaded', async () => {
        try {
            const settings = await invoke('get_update_settings');
            if (settings.updatePolicy === 'automatic') {
                setTimeout(() => checkAndDownload().catch(() => {}), 1200);
                setInterval(async () => {
                    if (activeModal || document.hidden) return;
                    try {
                        if ((await invoke('get_update_settings')).updatePolicy === 'automatic') await checkAndDownload();
                    } catch (_) {}
                }, 60000);
            } else if (settings.updatePolicy !== 'disabled') {
                setTimeout(() => checkAndDownload({continuationOnly: true}).catch(() => {}), 1200);
            }
        } catch (_) {
            // 浏览器模式不加载桌面更新器，不影响正常使用。
        }
    }, {once: true});
})();
