# Shiying 接口域名迁移

当前状态：源码实现与验证已完成，随本文件本地提交。分支：`fix/shiying-api-domain`，起点 `0c1306ad`。

下一步：安装版可通过已发布的 2.0.11 全量安装包或配套正常热更新 `20261020123626` 更新后生效。双端发布与回读已完成，详见任务259；保留原 API Key，无需重新填写。

TODO：本次源码修改无剩余项。

最近验证：68 项 Python 定向回归通过；首次设置页面深色、浅色、窄屏浏览器检查通过；新域名 `/v1/models` 无 Key 请求返回预期 HTTP 401 JSON；`git diff --check` 通过。

阻塞：无。

## 目标与验收

- Shiying 默认 API 地址改为 `https://api.tiantoken.com`，首次设置和重构视界入口同步。
- 读取和保存配置时自动将旧 `www.shiying-api.com` / `shiying-api.com` 地址迁移到新域名，保留接口路径和其他用户参数。
- 保留 `shiying` 平台 ID、现有 API Key 存储槽及模型配置，用户无需更换 Key。
- 自定义其他域名不受影响；验证迁移幂等性、旧 Key 随请求原样使用，避免向停用域名请求。
- 本任务修改源码并本地提交；不构建全量安装包，不修改正式版本号。

## 实现与验证

- `main.py`：默认地址更新；配置规范化阶段精确匹配旧主机名，迁移 base URL、绝对图片接口和 Responses 接口地址，保留路径、查询参数及自定义其他域名。读取即生效，随后正常保存时写入新地址。
- `static/index.html`：首次设置缺省平台地址同步更新。
- `canvas_core/atlas/{shiyin_bridge,ai_provider}.py` 与 `atlas-reconstruct-vision/atlas/` 对应来源：默认接口和独立分析地址同步；独立图片生成显式传入 imgx `--base-url`，避免外部脚本的旧默认地址被使用。
- 保留平台 ID `shiying`、安全存储键 `API_PROVIDER_SHIYING_KEY` 和独立 Atlas 的 `SHIYING_API_KEY`，不重置或重写用户 Key。模拟请求验证旧安全存储 Key 被原样传到新主机，公开平台响应仍显示 `has_key=true`，不暴露 Key。
- 新增 `tests/test_shiying_domain_migration.py`，覆盖缺省/旧地址/路径/大小写/自定义地址、绝对接口地址、幂等性、模型参数保留、密钥读取与请求鉴权、独立 Atlas 和 imgx 入口。
- 同步相关已有测试中的旧域名；修复两处既有测试桩过时问题：Atlas 鉴权函数测试缺失安全存储依赖并仍断言远程服务必须有 Key；电商平台测试假数据库缺少 `get_setting` 且预期平台列表落后于当前默认配置。
- 验证命令：`python -m pytest tests/test_shiying_domain_migration.py tests/test_api_base_url.py tests/test_api_provider_priority.py tests/test_api_config_backup.py tests/test_atlas_image_providers.py tests/test_keyless_api_services.py tests/test_ecommerce.py::EcommerceBackendTests::test_provider_list_keeps_user_added_platform_ids_and_default_presets -q --tb=short`，结果 **68 passed**。
- `node tests/support/startup_onboarding_ui_check.cjs` 通过，截图位于 `.codex-tmp/startup-onboarding-ui/`；未向用户实际配置写入测试 Key。
- 新域名连接验证只发送无鉴权只读 GET；真实用户 Key 的服务端有效性与真实生图未测试，测试未产生生成费用。
- 缓存上限只读检查：`.build` 约 205 MiB、`.codex-tmp` 约 5.5 MiB，均未超过 20 GiB。
- 当天 Git 同步标记已有 `2026-10-20`，本任务仅本地提交，不自动推送。

[CODEX_LONG_TASK_CONTINUE_V3]
