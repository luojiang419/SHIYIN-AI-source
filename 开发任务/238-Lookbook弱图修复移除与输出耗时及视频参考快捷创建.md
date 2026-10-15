# Lookbook弱图修复移除与输出耗时及视频参考快捷创建

当前状态：Lookbook总耗时口径修复完成并验证；主徽标显示完整任务耗时，悬停保留本图生图耗时。尚未发布。
下一步：按需要发布更新；运行中客户端与已有画布不改动。
TODO：无开发遗留项。
最近验证：本轮56项定向pytest通过；真实Chromium隔离浏览器复现10m46总耗时/1m26生图、分批回填、去重、复制与保存刷新恢复均通过，页面JS错误为0；JS语法及diff检查通过。下文145项等为上轮验证。
branch/commit：`feat/lookbook-canvas-tutorial` / 本轮提交见本文最新Git提交；未push。
阻塞：无。当天GitHub同步检查记录为2026-10-15，本轮仅本地提交。

[CODEX_LONG_TASK_CONTINUE_V3]

## 2026-10-15：最终耗时遗漏故事、分镜和质检

- 对应安装版任务`ecommerce_3f5543741a34422f9ca2661c8450bfb9`：created_at至updated_at为646.190秒（约10m46）；故事89.063秒，分镜409.969秒，准备总计501.484秒（已包含故事/分镜，不可再重复相加），图片生成86.673秒、单图85.766秒，质检51.062秒。1m26与单图85.766秒相符。
- 根因：`syncEcommerceLookbookPartial`优先用单图`generation_elapsed_seconds`写入runMs，最终回填虽计算了完整等待时间，却因同URL去重保留先前图片元数据。标题泛称“生成耗时”，使单图API耗时被误读为整个Lookbook等待时间。
- 修复使用服务端任务创建/完成时间作为总耗时，避免刷新后本机计时重置；分批图片在到图时冻结，最终再补齐质检耗时。单图生图耗时另存并在提示中标明；普通图片/视频耗时口径保持原样。不修改安装版已有画布。
- 实现仅改前端：`ecommerceLookbookTotalRunMs`使用任务created_at/updated_at，分批使用当前图片的完成时间，不用轮询时间滚动累加；`ecommerceLookbookTimedItem`分别保存总耗时与单图耗时。最终回填、后续连线复制及生成日志共用同一任务总耗时。缺少服务端任务时间的旧响应保留原回退逻辑。
- 浏览器首次回归发现估计runMs覆盖后补单图耗时的兼容问题，已修正优先级；最终新旧两类数据均通过。`.codex-tmp/lookbook-total-duration/results.json`记录总耗时646190.3ms、单图85766ms与保存恢复，截图已实际打开检查。普通图片2m32、视频1m05、旧响应补齐13s均保留。
- 本轮没有调用外部生图，也没有更改安装版数据库。缓存检查`.build`13.81GiB、`.codex-tmp`11.89GiB，均低于20GiB；已有无关未跟踪文件保持原样。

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
