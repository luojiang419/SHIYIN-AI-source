# 207 - CC Switch 自动接入与首次启动引导

[CODEX_LONG_TASK_CONTINUE_V3]

- 当前状态：2026-11-12 离线识别与最小模型请求验证已合入 main，并随 2.0.23 双端全量基线及完整热更新发布；用户后续明确发布指令已取代前一轮暂缓构建要求，详见任务322
- 下一步：本机保存编辑后正常退出重开，以加载磁盘上的 2.0.23；CC Switch 无需运行
- TODO：无开发待办，后续沿用项目默认构建和安装交付约定
- 最近验证：2026-11-12 专项与 Responses 协议测试 `53 passed`；浏览器验证中/失败/重试/跳过及窄屏检查通过；源码与冻结后端真实最小请求均通过；安装版隔离启动、认证后页面与新增接口注册检查通过
- branch/commit：`fix/ccswitch-offline-detection` / 本地提交见 Git；当日同步标记为 2026-11-12，不重复自动推送
- 阻塞：无功能阻塞；仓库布局检查存在两条与本次修改无关的既有文档失效链接，详见本次记录

## 目标

首次进入软件时使用现有磨砂玻璃弹窗完成三步引导：先填写图片生成 API Key；AI助手为空时，从本机 CC Switch 保存的 Codex 配置查找时颖代理地址和同条配置的 Key，优先当前供应商，向用户展示脱敏结果，确认后写入 AI助手配置；最后选择快捷保存或手动保存。用户已经手工配置 AI助手时不检测、不覆盖。CC Switch 无需运行，目标配置无需处于选中状态。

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

## 2026-11-12 CC Switch 离线配置识别

- 旧读取器只查询 `is_current=1`，目标供应商保存在数据库但未被选中时会漏读；还会把外部 Codex 生效文件中的目标地址与当前数据库供应商的 Key 组合，存在配置错配。
- 改为只读扫描 `%USERPROFILE%/.cc-switch/cc-switch.db` 中保存的 Codex 配置，优先当前项，再按排序与创建时间选择有效目标项。地址和 `OPENAI_API_KEY` 必须来自同一条供应商记录；没有配置地址时才读取该供应商的端点表。显式非目标地址不会被历史端点覆盖。
- 不读取运行中 CC Switch 的服务、代理或 Codex 生效文件；保留原读取函数名和参数兼容调用。异常数据库、缺少端点表、坏记录及空 Key 均安全跳过，不阻塞引导。固定模型、Responses 协议、确认导入和已有助手配置保护保持原流程。
- 修改文件：`canvas_core/ccswitch_import.py`、`tests/test_ccswitch_onboarding.py`。专项和协议测试共 `45 passed`，新增 10 项回归测试覆盖未选中、无当前项、代理生效文件、配置错配、损坏记录和只读数据库等情形。
- 冻结后端仅替换 `canvas_core.ccswitch_import`，校验安装版模块与修改前源码一致，其他冻结模块和归档成员均保持原样，保留运行归档前缀。候选后端使用独立用户配置及数据目录，只有离线 CC Switch 数据库且目标项未选中；实际引导 GET、POST 导入、配置持久化、脱敏响应和重复导入保护均通过。未发起外部生成请求，也未关闭用户 CC Switch 或 SHIYIN AI。
- 已同步 `D:/Program Files/SHIYIN AI/app/backend/canvas-backend/canvas-backend.exe`，SHA-256：`b663e70e359964f6a4fc8a3eecd0775b726aae4643796ba47a67dd57c147e9d7`。回退原件：`D:/Program Files/SHIYIN AI/data/hotfix-backups/20261112-090400-ccswitch-offline/canvas-backend.exe`。安装磁盘模块可读取本机真实目标配置，当前服务 `/api/health` 返回 200；运行中的进程须正常退出重开后使用新逻辑。
- 未构建全量安装包、未向分发中心发布、未递增正式版本；仅本地提交，不自动重复推送。验证报告保存在忽略目录 `本地资料/测试记录/ccswitch-offline-20261112/`。
- `python tools/verify-repository-layout.py` 已执行，失败于既有 `避坑指南/README.md` 的两条失效链接：`SAM可选视频元数据探测导致接口上传失败.md`、`Topaz新版默认QSV探测失败与离线缓存处理.md`；该索引在任务开始前已存在未提交改动，本次不修改。
- 构建后缓存上限检查：`.build` 7.213 GiB、`.codex-tmp` 11.421 GiB，均低于 20 GiB；统计跳过重解析点。同步完成后回收本次冻结候选的临时 EXE，保留安装原件备份和验证报告。

## 2026-11-12 识别后最小请求验证

- 识别成功后自动调用 `POST /api/onboarding/ai-assistant/validate-ccswitch`，后端使用对应密钥向固定 `/v1/responses` 发送 `Reply OK.`，模型 `gpt-5.6-terra`，最大输出 16 token，`store=false`、`stream=false`，总超时 15 秒。不以模型目录、HTTP 200 或读到 Key 代替模型可用性，必须得到有效的模型文本回复。
- 页面显示验证中、验证通过或失败；验证通过后才提供确认导入，失败可重试或稍后配置。导入接口也强制验证，不能绕过前端直接导入无效密钥。按地址、模型与 Key 摘要缓存成功结果 5 分钟，确认时复用；更换 Key 或缓存到期须重新验证。失败不缓存，上游错误正文和异常内容不出现在响应中。
- 修改 `canvas_core/ccswitch_import.py`、`main.py`、`static/index.html`，扩充既有 Python 与浏览器测试；`python -m pytest tests/test_ccswitch_onboarding.py tests/test_responses_protocol.py -q` 为 `53 passed`。浏览器检查通过，覆盖验证中不导入、失败提示、重试成功后导入、失败跳过、390px 窄屏以及既有引导流程；已查看实际失败状态截图。
- 源码真实最小调用约 2.69 秒通过；冻结后端真实调用通过，最终一轮为 3.23 秒，并验证成功后导入及已有配置保护。仅发送本项验证所需极短模型请求，没有创建应用生成任务。
- 用户提出“这里不需要编译，后续还有其他更改”之前，已完成后端增量打包和本机前后端同步，未构建全量安装器。期间安装目录收到并行的 2.0.22 更新，其主模块覆盖新增验证路由；在保留该更新及 `canvas_core.image_workflow_provider` 的基础上补回验证路由。最终冻结后端 SHA-256 为 `ab37b641557726fb0d91b1a28025c3221f51aa2d5ece50e97dfd98fd36eba642`，页面 SHA-256 为 `b75a9ab59752305ffee45258f57c835f3b144ac8a21bbbd26e8479a48bc1f08a`。
- 最终回退目录：`D:/Program Files/SHIYIN AI/data/hotfix-backups/20261112-091844-ccswitch-validation/`。已从安装目录启动隔离后端，健康检查 HTTP 200；认证后实际页面包含新版本标记与验证逻辑，缓存策略 `no-store, max-age=0, must-revalidate`，新增接口在 OpenAPI 中注册。当前用户运行进程未重启。
- 用户最新要求优先于默认安装交付规则：接下来其他更改先做源码和必要测试，用户要求后再统一构建、同步；不再自动继续此类操作，也不回滚已完成的同步。报告与相关截图存于忽略目录 `本地资料/测试记录/ccswitch-validation-20261112/`。布局检查仍仅报上节两条既有失效文档链接。
