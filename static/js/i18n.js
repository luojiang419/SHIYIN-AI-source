(function(){
    const VERSION = '2026.10.20.cleanup-abnormal.2.clear-inputs.1.generation-wait.1.perf-hotpath.1';
    const scripts = [
        '/static/js/i18n-core.js',
        '/static/js/i18n/common.js',
        '/static/js/i18n/studio.js',
        '/static/js/i18n/api-settings.js',
        '/static/js/i18n/canvas.js',
        '/static/js/i18n/smart-canvas.js',
        '/static/js/i18n/ecommerce.js',
        '/static/js/i18n/works.js',
    ];
    const moduleVersions = {
        '/static/js/i18n/common.js': '20261128-settings-tabs-order',
        '/static/js/i18n/api-settings.js': '20261128-settings-compact',
        '/static/js/i18n/ecommerce.js': '20261124-result-compare',
    };
    const resourceUrl = src => src + '?v=' + (moduleVersions[src] || VERSION);
    const tags = scripts.map(src => '<script src="' + resourceUrl(src) + '"></script>').join('');
    if(document.readyState === 'loading' && document.currentScript){
        document.write(tags);
        return;
    }
    scripts.reduce((promise, src) => promise.then(() => new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = resourceUrl(src);
        script.onload = resolve;
        script.onerror = reject;
        document.head.appendChild(script);
    })), Promise.resolve()).then(() => window.StudioI18n?.apply?.()).catch(err => console.error('Failed to load i18n modules', err));
})();
