// 顶部只提供演示操作，所有节点及端口仍由真实画布渲染和处理。
const groupOrderBanner = document.createElement('aside');
groupOrderBanner.className = 'group-order-lab-banner';
groupOrderBanner.innerHTML = '<div><strong>平台组 · 实时顺序演示</strong><span>拖动换位，卡片轻柔让位；编号与下游实时同步</span></div><select aria-label="演示主题"><option value="light">暖浅色</option><option value="dark">深色</option><option value="pure-white">纯白</option><option value="system">跟随系统</option></select><button data-lab-action="fit">查看全图</button><button data-lab-action="direct">独立输入演示</button><button data-lab-action="group">新建平台组</button><button data-lab-action="reset">重置演示</button>';
document.body.append(groupOrderBanner);
const groupThemeSelect = groupOrderBanner.querySelector('select');
groupThemeSelect.value = window.StudioTheme?.getMode() || 'light';
groupThemeSelect.onchange = () => window.StudioTheme?.apply(groupThemeSelect.value);
groupOrderBanner.querySelector('[data-lab-action="fit"]').onclick = () => {
    board.scrollTop = 0; board.scrollLeft = 0;
    window.scrollTo(0, 0);
    const box = nodeBounds(nodes.map(n => n.id));
    const rect = board.getBoundingClientRect();
    const scale = Math.min(1, (rect.width - 150) / box.w, (rect.height - 210) / box.h);
    viewport = {x: 75 - box.x * scale, y: 140 - box.y * scale, scale};
    render(); scheduleViewportSave();
};
groupOrderBanner.querySelector('[data-lab-action="group"]').onclick = () => addOutputNode();
groupOrderBanner.querySelector('[data-lab-action="direct"]').onclick = () => {
    location.href = '/static/canvas.html?id=direct-input-' + Date.now();
};
if (new URLSearchParams(location.search).get('id')?.startsWith('direct-input-')) {
    groupOrderBanner.querySelector('strong').textContent = '独立输入 · 拖动排序演示';
    groupOrderBanner.querySelector('span').textContent = '在图片或视频节点内拖动缩略图，体验跟手排序与柔光让位';
}
groupOrderBanner.querySelector('[data-lab-action="reset"]').onclick = () => {
    // 使用新演示ID，避免删除用户正在操作的演示画布。
    location.href = '/static/canvas.html?id=group-demo-' + Date.now();
};
document.title = '平台组 · 隔离画布演示';
