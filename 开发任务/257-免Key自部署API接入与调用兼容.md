# 免 Key 自部署 API 接入与调用兼容

当前状态：已完成实现和验证，随本文件提交。分支：`fix/keyless-api-services`，起点 `0760338e`。

下一步：用户重启源码服务后即可使用；未构建安装包或发布热更新。

TODO：无。

最近验证：87 项 Python 测试通过；自动发现、配置卡片和 MiniMax 设置页的三个浏览器检查均通过。通过修改后的后端验证用户地址，图片和视频类型分别返回对应模型，地址验证均为 200。

阻塞：无。

## 目标与验收

- 自定义 OpenAI 兼容服务只填地址即可自动获取相应用途模型，Key 可留空；有 Key 时继续正常鉴权。
- 空 Key 不发送空 Authorization 或 x-goog-api-key；读取、验证和通用图片/视频调用不因缺 Key 被本地拒绝。
- 上游需要鉴权时，保留其 401/403 和错误信息，不能当作连接成功。
- 实际运行设置页，验证免 Key 列表、选择和保存，并提供截图。
- 不修改用户 API 配置或在真实算力服务提交生成任务。

## 实现与验证记录

- `main.py`：移除通用模型读取、连接验证、异步验证和视频调用的空 Key 拦截；图片/聊天就绪判断允许有地址和模型的免 Key 服务。空 Key 省略鉴权头，有 Key 时沿用既有鉴权。保存配置读取统一使用安全存储入口。上游模型列表 401/403 直接保留失败，避免误触发其他协议探测。
- `static/js/api-settings-cards.js`、`static/api-settings.html`：只填地址即可自动读取，提示 Key 可选；有地址和模型的配置不再因空 Key 显示待配置，更新资源缓存版本。
- `tests/test_keyless_api_services.py`：覆盖空/非空鉴权头、远程就绪判断、新增和已保存配置、按类型读取、401/403、异步探测、图片和通用视频调用、H3 提交及查询。所有生成请求均为 MockTransport，不占用真实算力。
- 定向测试命令：`python -m pytest tests/test_keyless_api_services.py tests/test_api_provider_priority.py tests/test_api_model_discovery.py tests/test_api_base_url.py tests/test_api_config_backup.py tests/test_minimax_workbench_api.py tests/test_minimax_h3_video.py tests/test_minimax_h3_provider_migration.py -q --tb=short`，结果 87 passed。
- 浏览器脚本：`api_auto_model_discovery_ui_check.cjs`（13 次读取、6 次保存，含免 Key 图片/视频）、`api_config_cards_ui_check.cjs`、`minimax_workbench_ui_check.cjs` 均通过；无页面运行错误。
- 真实只读服务验证：以 `115.231.35.105:7866`、空 Key 分别调用项目模型读取与连接验证；图片为 `qwen-image-2.1-UC-Q6_K.gguf`，视频为 `minimax-h3`，均验证成功。报告 `.codex-tmp/keyless-api/live-report.json`。
- 截图 `.codex-tmp/api-auto-model-discovery/keyless-image-dark.png`、`keyless-video-dark.png` 已生成。页面使用隔离配置后端，模型清单取自上述真实服务报告；验证选择与保存时不写入用户实际配置。
- JavaScript 语法及 `git diff --check` 通过。无正式构建，无版本号变更。按当天同步记录仅本地提交，不自动推送。

[CODEX_LONG_TASK_CONTINUE_V3]
