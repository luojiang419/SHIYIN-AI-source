# Lookbook弱图修复移除与输出耗时及视频参考快捷创建

当前状态：实现与验证已完成。
下一步：按需要发布热更新，本轮未发布。
TODO：无开发遗留项。
最近验证：145 项定向 pytest 通过；补充逐张耗时及进度回填断言后，故事生成 35 项复测通过；两组真实 Chromium 隔离浏览器检查通过，页面 JS 错误为 0；脚本语法与 `git diff --check` 通过。
branch/commit：`fix/lookbook-output-timing-video-reference` / 本文与实现一并提交（具体提交以 Git HEAD 为准）；本轮未 push。
阻塞：无。当天 GitHub 同步检查记录为 2026-10-14，本轮仅本地提交。

[CODEX_LONG_TASK_CONTINUE_V3]

验收标准：

1. Lookbook 不显示弱图修复选项；旧节点、旧请求即使开启修复也不额外生成，保留质检结果。
2. Output 中生成图片和视频右上角持续显示耗时，预览和保存恢复后保留；Lookbook 分批回填的逐张耗时稳定。
3. 视频节点和视频素材节点右侧拖拽菜单出现“视频生成”，点击创建视频生成节点并连接 `reference-video`，可在输入和提交引用中读取该视频。

实现入口：`static/js/canvas-lookbook-node.js`、`static/js/canvas.js`、`canvas_core/lookbook_brief.py`、`main.py`。发布工具从 `static/` 打包前端，`app/web` 是历史生成副本，本轮不修改。

交付记录：

- 删除弱图修复控件与后端重生、复检路径；兼容旧字段但始终关闭修复。质检的分数、问题与建议保留。
- 输出耗时不再受 viewed 状态影响；Lookbook 保存逐图生成秒数，旧响应缺失时冻结首次回填耗时；后续轮询不累加已完成图的耗时。增量渲染只更新耗时徽标，保留已有媒体元素。
- 视频素材节点和已生成视频节点的输出端口菜单增加“视频生成”，传递 `reference-video` 角色，沿用正常创建、连线与历史事务。
- `static/canvas.html` 增加对应脚本缓存标识；正式版本仍为 2.0.7。
- 浏览器实际拖拽两类视频节点，确认新节点参考连接、来源视频进入模拟生成请求；耗时显示、增量补齐、保存刷新恢复通过。生成接口均模拟，未消耗外部生图/视频额度。
- 浏览器记录及截图位于 `.codex-tmp/output-timing-video-reference/` 与 `.codex-tmp/lookbook-latency-ui/`，属于可再生缓存，不提交。
- 历史媒体若完全没有耗时元数据，无法凭空还原真实耗时；有 runMs 或 generation_elapsed_seconds 的旧输出立即显示。
- 缓存检查：`.build` 13.76 GiB，`.codex-tmp` 11.40 GiB，均未超过 20 GiB；已有未跟踪 `错误logs/` 保持原样。
