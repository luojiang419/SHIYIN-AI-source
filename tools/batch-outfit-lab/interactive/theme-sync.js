// 演示只读取正式软件主题，不导入整套 RuntimeSync，避免回写账号偏好。
window.RuntimeSync = Object.freeze({setPreference(){}});
(() => {
    let previousMode = null;
    let pending = false;
    async function syncTheme(){
        if(pending || !window.StudioTheme) return;
        pending = true;
        try {
            const response = await fetch('/api/theme', {cache:'no-store'});
            if(!response.ok) return;
            const data = await response.json();
            if(!['light','dark','pure-white','system'].includes(data.mode) || data.mode === previousMode) return;
            previousMode = data.mode;
            localStorage.setItem('studio_theme', data.mode);
            localStorage.setItem('canvas_theme', data.mode);
            window.StudioTheme.apply(data.mode);
            document.documentElement.dataset.themeSource = data.source;
        } catch (_error) {
            // 安装版暂不可达时沿用已读取主题；首次打开则由原生主题模块跟随系统。
        } finally { pending = false; }
    }
    document.addEventListener('DOMContentLoaded', () => {syncTheme();setInterval(syncTheme,5000);});
    window.addEventListener('focus', syncTheme);
})();
