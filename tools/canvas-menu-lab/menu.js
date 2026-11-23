// 演示工具条复用正式画布菜单，不再重写openCreateMenu。
(() => {
    let layout = localStorage.getItem('menu-lab-layout') === 'split' ? 'split' : 'cascade';
    const banner = document.createElement('aside');
    banner.className = 'cm-lab-banner';
    banner.innerHTML = '<strong>右键菜单 · 真实画布演示</strong><span>空白处右键，按用途创建节点</span><label>布局 <select data-layout-picker><option value="cascade">紧凑级联</option><option value="split">用途分栏</option></select></label><label>主题 <select data-theme-picker><option value="light">暖浅色</option><option value="dark">深色</option><option value="pure-white">纯白</option><option value="system">跟随系统</option></select></label><button type="button" data-preview>展开菜单</button><button type="button" data-reset>新演示画布</button>';
    document.body.append(banner);
    banner.querySelector('[data-layout-picker]').value = layout;
    banner.querySelector('[data-layout-picker]').onchange = event => {
        layout = event.target.value; localStorage.setItem('menu-lab-layout', layout);
        classicPurposeMenu?.setLayout(layout);
    };
    banner.querySelector('[data-theme-picker]').value = window.StudioTheme?.getMode() || 'light';
    banner.querySelector('[data-theme-picker]').onchange = event => window.StudioTheme?.apply(event.target.value);
    banner.querySelector('[data-preview]').onclick = () => { openCreateMenu(Math.round(innerWidth*.56), Math.round(innerHeight*.24)); classicPurposeMenu?.setLayout(layout); };
    banner.querySelector('[data-reset]').onclick = () => location.href = '/static/canvas.html?id=menu-demo-' + Date.now();
    document.title = '右键菜单分类 · 真实画布演示';
})();
