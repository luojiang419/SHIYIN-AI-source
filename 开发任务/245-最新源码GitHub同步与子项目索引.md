# 最新源码 GitHub 同步与子项目索引

- 当前状态：2026-10-16 已将最新源码完整推送至 GitHub `main` 和 `feat/atlas-local-edit-demo`，远程源码树核验通过。
- 下一步：后续开发继续沿用功能分支，GitHub 默认入口直接提供最新源码。
- TODO：无开发遗留；本记录的收尾提交随即同步至上述两个分支。
- 最近验证：两条远程分支均为源码同步提交 `a3d33fc3`；通过 GitHub API 读取该提交的完整源码树，六组项目文件数与本地一致，关键 worker、Rust 入口及局部编辑文件存在。增量历史 5,372 个文本 blob 的常见密钥特征扫描零命中，5,502 个新增 blob 无超过 50 MiB 的文件；补交 Python/PowerShell 脚本语法和 `git diff --check` 通过。
- branch/commit：`feat/atlas-local-edit-demo`；源码同步提交 `a3d33fc3`，本文件收尾提交可由 Git 日志查询。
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
