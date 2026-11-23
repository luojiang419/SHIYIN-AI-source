# 207 - CC Switch 自动接入与首次启动引导

[CODEX_LONG_TASK_CONTINUE_V3]

- 当前状态：原流程已发布；2026-10-20 已完成图片 Key 后续启动不重复提醒的源码修复与验证，未发布
- 下一步：无
- TODO：无
- 最近验证：2026-09-22 专项测试 `69 passed`；三步引导完成深色桌面、浅色桌面和 `390x844` 窄屏截图检查；打包后端独立启动并通过 `/api/health`；完整热更新 `20260922101959` 已由分发中心标记为 `published`
- branch/commit：本次修复 `fix/image-key-startup-reminder` / 本地提交见 Git；当日同步标记为 2026-10-20，不重复自动推送
- 阻塞：无

## 目标

首次进入软件时使用现有磨砂玻璃弹窗完成三步引导：先填写图片生成 API Key；AI助手为空时，再从本机 CC Switch 当前 Codex 配置读取时颖代理地址和 Key，向用户展示脱敏结果，确认后写入 AI助手配置；最后选择快捷保存或手动保存。用户已经手工配置 AI助手时不检测、不覆盖。

自动导入固定使用：

- 模型：`gpt-5.6-terra`
- 请求协议：`Responses API`
- Responses 端点：`/v1/responses`
- 请求地址仅接受：`https://xsy-proxy.shiyingai.com`

## 方案与边界

- CC Switch 数据库只读打开，不修改 CC Switch 或 Codex 文件。
- API Key 只在后端读取，前端仅返回脱敏预览；用户确认后进入软件现有 DPAPI 安全存储。
- AI助手已有 Key，或持久化配置偏离系统默认值时，视为用户手工配置并跳过自动接入。
- 首次引导按缺失项动态跳步；CC Switch 不存在或配置不匹配时允许跳过，不阻塞进入软件。
- 保留现有图片平台保存逻辑，第二步导入成功后广播平台配置变化。
- 快捷保存复用现有原生目录选择器和可写性校验，确认后进入静默保存；手动保存继续在每次下载时弹出系统保存窗口。
- 已经设置快捷保存目录的用户跳过第三步；其余用户选择后保存一次性引导完成标记，后续可在软件设置中切换。

## 涉及文件

- `canvas_core/ccswitch_import.py`
- `main.py`
- `static/index.html`
- `tests/test_ccswitch_onboarding.py`
- `tests/test_ecommerce.py`

## 验收标准

- 用户手工配置 AI助手时检测接口返回已配置，且确认导入不覆盖。
- AI助手为空且 CC Switch 当前供应商命中时，返回脱敏候选并可确认导入。
- 导入结果固定为 `gpt-5.6-terra` + `Responses API`，Key 不出现在 HTTP 响应或日志中。
- 三步引导在深浅主题和窄屏下无重叠，步骤切换带滑动淡变并遵守减少动态效果设置。
- 第三步会随快捷保存/手动保存选择更新模式说明，并明确设置页切换入口。
- 后端和前端专项测试通过，完成非 `web-only` 热更新发布。

## 交付记录

- 发布类型：完整热更新（桌面宿主、后端、前端），不是全量安装包
- 版本：`20260922101959`
- 最低桌面宿主：`2.0.1`
- 文件数：`8083`
- 包大小：`2815.7 MiB`
- 清单根：`app/web`、`app/backend/canvas-backend`
- SHA-256：本地包与 manifest 一致
- 分发中心：`published`，目标版本为 `20260922101959`
- 缓存：`.build` 约 `0.59 GiB`，`.codex-tmp` 约 `7.18 GiB`，均低于 `20 GiB`

全套 pytest 结果为 `1919 passed, 40 failed`。失败集中在本次任务开始前已存在的画布增量渲染、媒体队列、主题缓存版本和构建契约等未提交改动；本任务专项与直接受影响测试为 `69 passed`。

## 2026-10-20 图片 Key 仅首次提醒

- 用户明确保留首次启动的图片 Key 步骤，仅取消后续启动重复要求输入。首次实际展示后，按账号 ID 在本机 localStorage 保存提醒标记，选择“稍后设置”也生效。后续缺少 Key 不再锁住助手和保存方式步骤；API 设置仍可手动配置。
- 已完成旧版保存方式引导的用户直接视为无需再次提醒，避免升级后因缺少本地新标记重复弹出。提醒记录不写入任何平台 Key，不改变平台配置。
- 修改 `static/index.html`；扩充既有 `tests/support/startup_onboarding_ui_check.cjs`，同步 `tests/test_ecommerce.py` 的相关契约。
- `node tests/support/startup_onboarding_ui_check.cjs` 通过：首次图片页和原保存流程、跳过后刷新及新窗口不重复、后续助手与保存可继续、旧用户不弹窗、不同账号互不影响、深浅主题与 390px 窄屏布局；跳过流程无平台 PUT、无页面异常。
- `python -m pytest tests/test_ccswitch_onboarding.py -q`：9 passed。电商契约单项在 setUpClass 遇到仓库现有 `static/gpt-chat.html` 缺失，无法执行；未扩展修改无关模块。`git diff --check` 通过。
- 未构建安装包、未发布热更新、未覆盖本地安装版。用户数据和其他任务的未提交文档保持原样。
