# 3D导演台节点类型与WebView缓存

- 经典画布的 director3d 节点即使有独立 body 分支，若标题映射遗漏，会被通用图片生成标题兜底覆盖；新增类型时需同步 `renderNode` 标题链。
- 智能画布特殊节点共用 `smart-image` 数据类型是兼容设计，不能只凭 CSS 类名判断其功能类型；应使用 `specialType` 分派逻辑，并通过专用功能节点 class 覆盖图片节点外观。
- 桌面 WebView 可能长期缓存画布脚本。功能修复涉及 `canvas.js` 或 `smart-canvas.js` 时，HTML 脚本 URL 必须带递增应用版本参数，确保安装更新后加载新脚本。
