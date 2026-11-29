# Atlas 聚焦背景滤镜与贝塞尔视图过渡

## 表现与根因

2026-10-16 在当前真实页面隔离演示中复查发现：单个 `backdrop-filter` 元素配合带孔 `clip-path`，屏幕上的选中区域也被模糊，单看计算样式及滤镜属性会误判通过。改为四块外围滤镜后，如果父容器使用 `opacity` 动画或 `will-change:opacity`，当前Chromium又会隔离子块取背景的范围，造成只有变暗、没有实际模糊。

原卡片入口先同步执行平移，再从冒泡事件追加动画，会产生一帧跳变；只给viewport的CSS transform加transition还会让标定层和局部画笔位置不同步。

## 解决方法

- 聚焦遮罩使用上/下/左/右四个独立矩形，中心区域无滤镜元素覆盖。父容器保持默认不透明度，不添加opacity/will-change；在四块自身执行透明度缓动。
- 由演示扩展替换当前内存中的 `focusSlotFromCard` 入口，在原平移发生前计算目标zoom/pan。通过requestAnimationFrame、统一贝塞尔进度更新视图、标定层和遮罩位置，保留原静态文件。
- 快速切换从实时state重建起点；手动操作取消旧帧，动画结束统一刷新逐框菜单位置，避免每帧循环读写所有菜单。
- 导出从原像素/图层重新合成，查看滤镜不参与像素输出。

## 验证

`tools/atlas-batch-layers-demo/verify-focus-motion.cjs` 验证淡化中间值、无瞬移、快速切换、手动接管、适配、减少动态效果与导出像素一致。屏幕对照隐藏滤镜层前后：选中区域0像素差，外围面料亮度约63.7%，按均值归一的Laplacian清晰度约1.14%，证明模糊确实生效。截图在 `.codex-artifacts/atlas-batch-layers-demo/focus-motion-05.png` 与 `focus-motion-unfiltered.png`。几何回归覆盖两种插槽布局、10个区域、固定面板避让和小窗口。
