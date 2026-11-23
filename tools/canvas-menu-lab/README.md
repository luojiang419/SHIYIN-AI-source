# 真实画布菜单分类演示

启动：`powershell -ExecutionPolicy Bypass -File tools/canvas-menu-lab/start.ps1`，访问 <http://127.0.0.1:3033/>。

使用正式画布页面、节点实现和无限画布引擎。在空白处右键，菜单按用途分组；顶部可切换紧凑级联/用途分栏和主题。分类内按钮保留原有 `onclick`，多选整理、下载也沿用正式事件。

正式菜单实现已迁移至 `static/js/canvas-purpose-menu.js` 和 `static/css/canvas-purpose-menu.css`，通过 `canvas.js` 接入原始节点事件。演示复用正式模块；`menu.js`/`menu.css` 只提供顶部布局与主题体验工具条，不再覆盖菜单函数。

`server.py` 仅在 HTML 响应中加入演示工具条。配置来自已有隔离fixture，画布和上传媒体独立保存在 `本地资料/产出/验证输出/canvas-menu-lab-data/`。支持真实节点创建、拖动、连线、历史与刷新恢复；未启用在线生成。上传上限30MB。

检查无工具条的正式页面：`python tools/canvas-menu-lab/server.py --port 3034 --production --data-dir 本地资料/产出/验证输出/canvas-menu-production-data`，访问 <http://127.0.0.1:3034/>。此模式原样返回正式 `canvas.html`，不注入演示脚本或样式。

顶部“新演示画布”创建新ID，保留已有演示数据。此入口供布局查阅，不构建或发布正式版本。
