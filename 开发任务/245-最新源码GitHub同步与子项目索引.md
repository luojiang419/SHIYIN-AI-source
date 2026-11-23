# 最新源码 GitHub 同步与子项目索引

- 当前状态：2026-11-01全部源码已成功推送GitHub，main与feat/ecommerce-tutorial-redesign均同步；远端提交及根tree SHA核验通过，仓库当前为Private。
- 下一步：后续继续在功能分支开发；GitHub默认分支已提供当前完整源码。
- TODO：无；本记录收尾提交同步至相同两条远程分支，并核对最终提交及根tree SHA。
- 最近验证：源码提交defeba4d两条远程SHA一致，GitHub API根tree SHA与本地一致；当前已跟踪2,242个文件，扫描当前快照及新增历史共2,332个唯一blob（新增历史559个），常见密钥特征命中均为测试凭据，无超过50MiB的新blob；git diff --check通过。
- branch/commit：`feat/ecommerce-tutorial-redesign`；源码提交 `defeba4d`；收尾文档提交见Git日志。
- 阻塞：无。

[CODEX_LONG_TASK_CONTINUE_V3]

## 范围与验收

用户要求将本项目最新源码推送到 GitHub，包含重构视界、深度图片、深度视频等开发项目。沿用已配置的公开仓库，不创建新仓库、不改写历史。主应用及已纳入仓库的独立项目使用当前开发分支的完整源码；`G:/app/A+` 是独立 Atlas 旧开发目录，存在未提交差异，不覆盖本仓库已验证的新局部编辑实现，也不修改该外部仓库。

README 增加源码入口，补交工作区原有的 Lookbook 教程构建脚本、桌面 bootstrap 检查脚本及教程任务记录。教程记录保留原阶段状态，不将同步当成教程验收。Git 忽略补充轮转日志，现有错误日志留在本地。

验收：GitHub `main` 与本地最终提交一致；重构视界独立源码、宿主集成、人物深度 worker、图片调参器、深度视频独立项目及宿主代码可从同一仓库获取。检查增量提交中的敏感信息特征、异常大文件与提交范围；补交脚本执行语法检查。本次只同步源码，不构建或发布安装包、热更新，不运行付费生成。

## 源码覆盖核对

同步前已跟踪文件数：`atlas-reconstruct-vision/` 90，`canvas_core/atlas/` 36，`static/atlas/` 10，`person_depth_worker/` 3，`tools/depth-map-tuner/` 15，`tools/video-depth-lab/` 51。主应用的其他图片、视频、画布、组件管理和发布源码随当前分支完整历史一起推送。敏感信息检查覆盖常见私钥、GitHub、Google、AWS 和 provider key 特征，不宣称能够识别所有未知格式的凭据。

## 推送结果

使用 `git push --atomic origin HEAD:refs/heads/main HEAD:refs/heads/feat/atlas-local-edit-demo` 成功快进远程 `main` 并创建功能分支，无 force push。远程默认分支仍为 `main`，仓库保持原有公开属性。`git ls-remote` 验证两条分支 SHA 一致，GitHub API 源码树未截断。此次未重跑各项目的完整功能测试；只检查同步范围、脚本语法、差异格式和远程文件完整性。

## 2026-10-20 全部源码再次同步

用户明确要求立即上传全部源代码，沿用 `luojiang419/SHIYIN-AI-source` 现有公开仓库。保持当前功能分支，将完整提交历史快进同步到默认 `main`，不改写远程历史。同步前工作区没有未提交或未跟踪文件，当前功能分支尚有两个本地提交未上传。

当前源码覆盖：`src/` 7，`static/` 220，`canvas_core/` 130，`src-tauri/` 77，`atlas-reconstruct-vision/` 102，`person_depth_worker/` 3，`tools/` 325，`distribution/` 16，`tests/` 395 个文件；其余已跟踪文档、配置和必要资产一并同步。现有忽略规则继续排除依赖、构建产物、模型、用户数据、本地凭据与缓存。

安全扫描覆盖当前源码和相对于远程 `main` 新增的全部历史 blob；两处通用凭据正则命中分别来自隔离 UI 测试账号密码和本地 mock gateway 的测试 key，均已复核上下文。本次仅同步现有源码，不修改业务代码，不运行构建、安装包发布或付费生成，也未重跑完整功能测试。

已执行 `git push --atomic origin HEAD:refs/heads/main HEAD:refs/heads/feat/media-mention-demo`，两条分支均成功快进至 `97b33be8`。随后通过 `git ls-remote` 确认 SHA，并通过 GitHub Git Trees API 将完整远端文件的路径、模式与 blob SHA 同本地逐项比较，1,986 个文件完全一致。本文件收尾提交继续使用相同推送方式同步，并核对最终两条远程分支 SHA。


## 2026-10-21 全部源码同步

用户明确要求“推送全部源代码到github”。沿用 `luojiang419/SHIYIN-AI-source`；依据既有同步约定，将当前完整源码快进至默认 `main` 和 `feat/canvas-purpose-menu`，不使用force，不推送其他历史开发分支。远程main经ls-remote确认与本地origin/main一致，是当前HEAD的祖先，待同步40个现有本地提交。

当前全部已跟踪源码及必要资产包括最新平台组、右键用途分类、重新打光、桌面登录隔离及其他已提交功能。补交工作区存量 `tools/relight-lab/verify_production.py` 与260/264任务进度，不改变其中尚未完成的安装版验收状态；忽略规则排除用户data、模型、凭据、依赖、缓存和本地构建产物。本次只同步源代码，不构建或发布软件更新。

预检：158个变更路径、287个新增历史blob；私钥、GitHub/OpenAI/AWS/Google常见特征无命中，无敏感凭据路径，无超过50MiB的新blob。`python -m py_compile tools/relight-lab/verify_production.py`、`git diff --check`通过；本轮不重复运行各功能完整测试。审计保存在 `本地资料/产出/验证输出/github-source-sync-20261021/audit.json`，该目录不提交。


同步结果：`git push --atomic origin HEAD:refs/heads/main HEAD:refs/heads/feat/canvas-purpose-menu`成功，默认main从 `1a198d25` 快进到 `87ac1e03`，功能分支同时创建，无force。`git ls-remote`核对两条分支的完整SHA与本地一致，工作区无待提交文件。GitHub Git Trees API未截断，2,069个文件逐项核对一致，报告保存在 `本地资料/产出/验证输出/github-source-sync-20261021/tree-verification.json`。已更新 `.git/codex-last-github-sync-date` 为2026-10-21。

此收尾文档和268任务同步状态记录随后提交并推送至相同两条分支；提交后以远程SHA与根tree SHA再次核对最终快照。用户可直接从默认main获取全部源码；本次没有发布软件更新，也不把未完成的其他任务验收标记为完成。

## 2026-10-25 全部源码同步

用户再次要求“推送全部源代码到github”。工作区无未提交或未跟踪文件；当前功能分支待上传3个提交，相对远端main共6个提交。沿用现有仓库及完整源码同步约定，不推送其他历史开发分支，不改写远程历史。

预检覆盖本次新增历史的68个blob（4,489,823字节），常见私钥、GitHub、OpenAI、Google和AWS密钥特征无命中，无超过50MiB的新blob。当前2,125个已跟踪文件随完整提交历史同步，依赖、构建产物、模型、用户数据和本地凭据继续遵循忽略规则。

已执行 `git push --atomic origin HEAD:refs/heads/main HEAD:refs/heads/feat/fixed-text-focus-editor`，两条分支均成功快进至 `25bcd05c86f59d77db7b2d0a36277ea9513b20b4`。`git ls-remote`核对远端提交一致；GitHub Git Commits API返回的根tree SHA `1d01a36edfb1c31d7075838bbe648ed81f9335e4` 与本地一致，确认完整源码快照一致。本次仅同步源码与进度文档，未修改业务代码、构建或发布软件更新，未重跑功能测试。此收尾文档提交继续同步到相同两条分支，并核对最终提交及根tree SHA。


## 2026-11-01 全部源码同步

用户要求“发布全部源代码到github”。沿用现有仓库 `luojiang419/SHIYIN-AI-source`；GitHub CLI确认仓库当前为Private，保持其现有属性（前文公开属性仅为历史记录）。同步前工作区干净，远程main是当前分支祖先，本次待同步38个提交；不推送其他历史分支，不改写远程历史。

当前2,242个已跟踪文件及完整提交历史一起同步，涵盖主应用、独立子项目、最新电商工作台、教程工具、配置、测试和项目文档。按既有忽略规则保留本地凭据、用户数据、依赖、模型和构建缓存；没有子模块指针需要另外发布。

预检扫描当前快照及新增历史共2,332个唯一blob，含559个新增历史blob。常见私钥、GitHub及provider密钥特征无命中；通用凭据字面量9处命中经上下文复核均为隔离测试账号、mock API或本地冒烟测试配置，不包含实际服务凭据。没有敏感凭据路径或超过50MiB的新blob，`git diff --check origin/main..HEAD`通过。审计保存于 `本地资料/产出/验证输出/github-source-sync-20261101/audit.json`。

`git push --atomic origin HEAD:refs/heads/main HEAD:refs/heads/feat/ecommerce-tutorial-redesign`成功，main从479eacd2快进至 `defeba4ddfb61e6cb957800a7030406acec7fedb`，并创建同SHA功能分支。`git ls-remote`确认两条分支提交一致；GitHub Git Commits API根tree SHA `684c20f8117c84b7ab8a8a0c788e59bc61b7c33d`与本地完全一致，源码核验报告为同目录的 `source-verification.json`。当日同步标记已更新为2026-11-01。

本次仅发布源码和同步记录，未修改应用代码、重跑功能测试或构建安装包；无需更新本地安装目录。此收尾记录提交继续推送相同两条分支，并核对最终提交与根tree SHA。
