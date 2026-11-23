(function(){
    const KEY = 'studio_theme';
    const LEGACY_KEY = 'canvas_theme';
    const THEME_MODES = ['light', 'dark', 'pure-white', 'system'];
    const SCALE_KEY = 'studio_ui_scale_mode';
    const SCALE_OPTIONS = ['auto', '100', '115', '125', '140'];

    const systemPreference = window.matchMedia?.('(prefers-color-scheme: dark)');

    function normalizeThemeMode(theme){
        return THEME_MODES.includes(theme) ? theme : 'system';
    }

    function currentThemeMode(){
        const saved = localStorage.getItem(KEY) || localStorage.getItem(LEGACY_KEY) || 'system';
        return normalizeThemeMode(saved);
    }

    function resolvedTheme(theme=currentThemeMode()){
        const mode = normalizeThemeMode(theme);
        if(mode === 'system') return systemPreference?.matches ? 'dark' : 'light';
        return mode;
    }

    function currentTheme(){
        return resolvedTheme();
    }

    function applyTheme(theme){
        const mode = normalizeThemeMode(theme || currentThemeMode());
        const next = resolvedTheme(mode);
        const dark = next === 'dark';
        const pureWhite = next === 'pure-white';
        document.documentElement.classList.toggle('studio-theme-dark', dark);
        document.documentElement.classList.toggle('theme-dark', dark);
        document.documentElement.classList.toggle('studio-theme-pure-white', pureWhite);
        document.documentElement.classList.toggle('theme-pure-white', pureWhite);
        document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
        if(document.body){
            document.body.classList.toggle('studio-theme-dark', dark);
            document.body.classList.toggle('theme-dark', dark);
            document.body.classList.toggle('studio-theme-pure-white', pureWhite);
            document.body.classList.toggle('theme-pure-white', pureWhite);
        }
        window.dispatchEvent(new CustomEvent('studio-theme-change', { detail: { theme: next, mode } }));
    }

    function ensureScaleStyle(){
        if(document.getElementById('studio-scale-style')) return;
        const style = document.createElement('style');
        style.id = 'studio-scale-style';
        style.textContent = `
            html.studio-scale-managed {
                --studio-ui-scale: 1;
            }
            html.studio-ui-scaled body:not(.studio-scale-host) {
                width: calc(100% / var(--studio-ui-scale)) !important;
                min-height: calc(100vh / var(--studio-ui-scale)) !important;
                zoom: var(--studio-ui-scale);
            }
            html.studio-ui-scaled body.studio-scale-viewport:not(.studio-scale-host) {
                height: calc(100vh / var(--studio-ui-scale)) !important;
            }
            html.studio-ui-scaled body:not(.studio-scale-host) > .app-shell,
            html.studio-ui-scaled body:not(.studio-scale-host) > .shell,
            html.studio-ui-scaled body:not(.studio-scale-host) > .asset-page {
                width: calc(100% / var(--studio-ui-scale)) !important;
            }
            html.studio-ui-scaled body:not(.studio-scale-host) > .app-shell,
            html.studio-ui-scaled body:not(.studio-scale-host) > .shell {
                height: calc(100vh / var(--studio-ui-scale)) !important;
            }
            html.studio-ui-scaled body:not(.studio-scale-host) > .asset-page {
                min-height: calc(100vh / var(--studio-ui-scale)) !important;
            }
            @supports not (zoom: 1) {
                html.studio-ui-scaled body:not(.studio-scale-host) {
                    zoom: 1;
                    transform: scale(var(--studio-ui-scale));
                    transform-origin: 0 0;
                }
            }
        `;
        document.head.appendChild(style);
    }

    function isFramed(){
        try {
            return window.self !== window.top;
        } catch(e) {
            return true;
        }
    }

    function normalizeScaleMode(mode){
        return SCALE_OPTIONS.includes(mode) ? mode : 'auto';
    }

    function currentScaleMode(){
        try {
            return normalizeScaleMode(localStorage.getItem(SCALE_KEY) || 'auto');
        } catch(e) {
            return 'auto';
        }
    }

    function autoScale(){
        // 浏览器的 screen 尺寸在 WebView2 高 DPI 环境下并不稳定；自动放大
        // 会使固定视窗页面超出可视区域。自动模式保持 100%，需要放大时由用户手动选择。
        return 1;
    }

    function scaleForMode(mode){
        const next = normalizeScaleMode(mode);
        if(next === 'auto') return autoScale();
        return Math.max(1, Math.min(1.4, Number(next) / 100));
    }

    function updateScaleBodyClasses(){
        if(!document.body) return;
        const hasFrameHost = !!document.querySelector('.app-shell iframe, iframe.active');
        document.body.classList.toggle('studio-scale-host', hasFrameHost && !isFramed());
        const computed = window.getComputedStyle(document.body);
        const viewportLocked = computed.overflow === 'hidden' || computed.overflowY === 'hidden' || !!document.querySelector('.app-shell, .shell');
        document.body.classList.toggle('studio-scale-viewport', viewportLocked);
    }

    function scaleOptedOut(){
        return document.documentElement.dataset.studioScale === 'off';
    }

    function applyScale(mode){
        ensureScaleStyle();
        const next = normalizeScaleMode(mode);
        const optedOut = scaleOptedOut();
        const value = optedOut ? 1 : scaleForMode(next);
        const scaled = !optedOut && Math.abs(value - 1) > 0.01;
        document.documentElement.classList.add('studio-scale-managed');
        document.documentElement.classList.toggle('studio-ui-scaled', scaled);
        document.documentElement.style.setProperty('--studio-ui-scale', value.toFixed(3));
        updateScaleBodyClasses();
        window.dispatchEvent(new CustomEvent('studio-ui-scale-change', { detail: { mode: next, scale: value } }));
    }

    function allowsNativeContextMenu(target){
        const element = target?.closest?.('[data-native-context-menu], input, textarea, [contenteditable=""], [contenteditable="true"]');
        if(!element) return false;
        if(element.matches?.('[data-native-context-menu]')) return true;
        if(element.matches?.('textarea, [contenteditable=""], [contenteditable="true"]')) return true;
        if(!element.matches?.('input')) return false;
        const type = String(element.type || 'text').toLowerCase();
        return ['text','search','url','tel','email','password','number'].includes(type);
    }

    function suppressNativeContextMenu(event){
        if(allowsNativeContextMenu(event.target)) return;
        event.preventDefault();
    }

    function broadcastScale(mode){
        document.querySelectorAll('iframe').forEach(frame => {
            try {
                frame.contentWindow?.postMessage({ type: 'studio-ui-scale', mode }, '*');
            } catch(e) {}
        });
    }

    function setScaleMode(mode, shouldBroadcast = true){
        const next = normalizeScaleMode(mode);
        try {
            localStorage.setItem(SCALE_KEY, next);
        } catch(e) {}
        applyScale(next);
        if(shouldBroadcast) broadcastScale(next);
        if(shouldBroadcast) (window.RuntimeSync || window.top?.RuntimeSync)?.setPreference?.('ui_scale', next);
    }

    let resizeTimer = null;
    function scheduleAutoScaleRefresh(){
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => {
            if(currentScaleMode() === 'auto') {
                applyScale('auto');
                broadcastScale('auto');
            }
        }, 160);
    }

    window.StudioTheme = {
        key: KEY,
        modes: THEME_MODES.slice(),
        get: currentTheme,
        getMode: currentThemeMode,
        apply: applyTheme,
        set(theme){
            const mode = normalizeThemeMode(theme);
            localStorage.setItem(KEY, mode);
            localStorage.setItem(LEGACY_KEY, mode);
            applyTheme(mode);
            (window.RuntimeSync || window.top?.RuntimeSync)?.setPreference?.('theme', mode);
        }
    };

    window.StudioScale = {
        key: SCALE_KEY,
        options: SCALE_OPTIONS.slice(),
        getMode: currentScaleMode,
        getScale: () => scaleForMode(currentScaleMode()),
        apply: applyScale,
        set: setScaleMode
    };

    applyTheme(currentThemeMode());
    applyScale(currentScaleMode());
    document.addEventListener('contextmenu', suppressNativeContextMenu, { capture:true });

    document.addEventListener('DOMContentLoaded', () => {
        applyTheme(currentThemeMode());
        applyScale(currentScaleMode());
    });
    window.addEventListener('message', event => {
        if(event.data?.type === 'studio-theme') applyTheme(event.data.theme);
        if(event.data?.type === 'studio-ui-scale') setScaleMode(event.data.mode, false);
    });
    window.addEventListener('storage', event => {
        if(event.key === KEY || event.key === LEGACY_KEY) applyTheme(currentThemeMode());
        if(event.key === SCALE_KEY) applyScale(currentScaleMode());
    });
    window.addEventListener('resize', scheduleAutoScaleRefresh);
    systemPreference?.addEventListener?.('change', () => {
        if(currentThemeMode() === 'system') applyTheme('system');
    });

    if(!window.RuntimeSync){
        const script = document.createElement('script');
        script.src = '/static/js/runtime-sync.js?v=2026.09.10.toolbar.1&perf-hotpath=20261118.1';
        document.head.appendChild(script);
    }
})();
