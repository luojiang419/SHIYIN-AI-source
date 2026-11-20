(function () {
    'use strict';
    const cacheKey = 'shiying.runtime.capabilities';
    const fallback = {runtime_mode:'source', platform:{enabled:false}, desktop_updater:true};
    let capabilities = fallback;
    let account = null;
    let pending;

    function pathValue(flag) {
        return flag.split('.').reduce((value, name) => value?.[name], capabilities);
    }

    function has(flag) {
        if (flag === 'personal') return !pathValue('platform.enabled');
        if (flag === 'server') return capabilities.runtime_mode === 'server';
        if (capabilities.runtime_mode === 'server' && ['local_assets','shared_folders','kling_cli','worker_status'].includes(flag)) {
            return Boolean(account?.is_admin);
        }
        return Boolean(pathValue(flag));
    }

    function allowed(element) {
        const flag = element.dataset.capability;
        return (!element.hasAttribute('data-admin-only') || Boolean(account?.is_admin)) && (!flag || has(flag));
    }

    function apply(root = document) {
        for (const element of root.querySelectorAll('[data-capability]')) {
            element.hidden = !allowed(element);
        }
        document.documentElement.classList.toggle('platform-mode', has('platform.enabled'));
    }

    async function fetchCapabilities() {
        try {
            const saved = JSON.parse(sessionStorage.getItem(cacheKey) || 'null');
            if (saved?.expiresAt > Date.now()) return saved.value;
        } catch (_) {}
        try {
            const response = await fetch('/api/runtime/capabilities', {cache:'no-store', signal:AbortSignal.timeout(5000)});
            if (!response.ok) return fallback;
            const value = await response.json();
            try {sessionStorage.setItem(cacheKey, JSON.stringify({expiresAt:Date.now()+30000,value}));} catch (_) {}
            return value;
        } catch (_) {
            return fallback;
        }
    }

    async function fetchAccount() {
        const response = await fetch('/api/account/me', {cache:'no-store', signal:AbortSignal.timeout(5000)});
        return response.ok ? (await response.json()).account : null;
    }

    function ready(identity) {
        if (identity) account = identity;
        if (!pending) {
            pending = (async () => {
                try {
                    if (window.parent !== window && window.parent.StudioRuntime) {
                        const inherited = await window.parent.StudioRuntime.ready();
                        capabilities = inherited.capabilities;
                        account = inherited.account;
                    } else {
                        const response = await Promise.allSettled([fetchCapabilities(), account || fetchAccount()]);
                        capabilities = response[0].value || fallback;
                        account = response[1].value || null;
                    }
                } catch (_) {
                    capabilities = await fetchCapabilities();
                    account = await fetchAccount().catch(() => null);
                }
                apply();
                return {capabilities, account};
            })();
        }
        return pending;
    }

    function providerHint(kind, original = '') {
        if (has('platform.enabled') && !account?.is_admin) {
            return document.documentElement.lang.startsWith('en')
                ? 'This service is unavailable. Contact your administrator.'
                : '该能力暂未开通，请联系管理员';
        }
        return original || (document.documentElement.lang.startsWith('en')
            ? 'Configure the required service in API settings.'
            : '请在 API 设置中配置对应服务。');
    }

    function invalidate() {
        try {sessionStorage.removeItem(cacheKey);} catch (_) {}
    }

    function imagePreviewUrl(url, size = 400) {
        const path = String(url || '').split(/[?#]/, 1)[0];
        if (!/^\/platform-media\/[a-f0-9]{64}\.[a-z0-9]{1,8}$/.test(path)) return '';
        const width = size <= 512 ? 400 : size <= 1024 ? 1024 : 2048;
        return `${path}?w=${width}`;
    }

    function openAdmin(route = 'overview') {
        if (!account?.is_admin || capabilities.runtime_mode !== 'server' || !capabilities.admin_port) return false;
        const target = new URL(capabilities.admin_base_url || location.origin);
        if (!capabilities.admin_base_url) target.port = String(capabilities.admin_port);
        target.pathname = '/static/admin-console.html';
        target.hash = '#/' + String(route || 'overview').replace(/^#?\/?/, '');
        window.open(target.href, '_blank', 'noopener');
        return true;
    }

    window.StudioRuntime = {ready, has, apply, allowed, invalidate, providerHint, imagePreviewUrl, openAdmin, isAdmin:() => Boolean(account?.is_admin)};
    if (window.parent !== window || !['/', '/static/index.html'].includes(location.pathname)) {
        document.addEventListener('DOMContentLoaded', () => void ready(), {once:true});
    }
})();
