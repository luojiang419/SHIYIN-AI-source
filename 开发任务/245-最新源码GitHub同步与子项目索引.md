# 最新源码 GitHub 同步与子项目索引

- 当前状态：2026-10-20 已将当前全部源码快进推送至 GitHub `main` 和 `feat/media-mention-demo`，远程完整源码树核验通过。
- 下一步：后续开发继续沿用功能分支；GitHub 默认分支已提供最新源码。
- TODO：无；本文件收尾记录随即提交并同步至上述两条分支。
- 最近验证：两条远程分支均为 `97b33be8`；GitHub API 完整源码树未截断，1,986 个文件的路径、模式和 blob SHA 与本地逐项一致。当前源码与新增历史共 2,138 个文本 blob 的常见密钥特征扫描仅命中两个已确认的本地测试占位凭据；未发现私钥或真实 token 特征、敏感凭据路径、超过 50 MiB 的 blob。`git diff --check` 通过。
- branch/commit：`feat/media-mention-demo`；业务源码提交 `08b1a6e7`，源码同步检查提交 `97b33be8`，最终收尾提交可由 Git 日志查询。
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
