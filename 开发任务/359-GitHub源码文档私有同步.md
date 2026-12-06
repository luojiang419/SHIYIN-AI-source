# GitHub 源码文档私有同步

- 当前状态：2026-12-06 源码提交已推送至 GitHub 私有仓库，独立工作树源码已与既有备份核对。
- 下一步：新开发沿用各自任务文档。
- TODO：无。
- 最近验证：GitHub 回读确认源码分支位于 `abbbdfa0`，仓库 `luojiang419/SHIYIN-AI-source` 为 `PRIVATE`。
- 分支与提交：`fix/minimax-canvas-cluster-routing`，本次同步源码提交 `64f414f5`、`abbbdfa0`。
- 阻塞：无。

## 范围与验收

用户授权将全部源码和文档推送到 GitHub 并设置私有仓库。沿用已有远程，不新建仓库。项目经验 Markdown 文档纳入版本控制；账号配置、密钥、用户 data、模型、缓存、构建输出、备份目录和 `本地资料/` 继续排除。

独立工作树的未提交源码使用临时 Git 索引生成备份提交并保存到 `backup/source-20261129/` 分支，不改变原工作树文件、HEAD 或暂存区。所有本地开发分支和标签均核对并推送，远程历史只做普通推送。主目录最新源码快进到远程默认分支 `main`。

验收以 GitHub 仓库仍为私有、远程默认分支 SHA 与交付提交一致、全部本地分支和标签引用匹配、源码文档无遗漏为准。本任务仅同步 Git，不构建安装器、不发布应用更新、不更新本机安装程序。

## 同步前检查

- 411 份项目经验 Markdown 已纳入版本控制，继续排除本地备份、数据和凭据。
- 独立工作树使用临时索引保存为 20 个有实际源码差异的快照。仅换行差异及构建提取目录不另行入库。
- 对尚未推送的 2471 个历史文件对象（约 333 MB）检查高置信密钥模式与凭据文件路径，未发现匹配项。工作树待保存文件也通过同类检查。
- `git diff --cached --check` 剩余 25 项历史文档空白格式提示，保留原文；未改动应用功能，未重新执行构建或功能测试。
- `python tools/verify-repository-layout.py` 发现两处历史失效链接，均来自 `避坑指南/README.md`。缺失文件为 `SAM可选音频库误探测导致已下载仍失败.md` 和 `Topaz新版默认QSV探测崩溃与颗粒尺寸上限.md`。

## 独立工作树快照

| 工作树 | 备份分支 | 提交 |
| --- | --- | --- |
| `D:\data\codex\tree\pose-background-release\SHIYIN-AI` | `backup/source-20261129/pose-background-release-43819145` | `2730e752` |
| `D:\data\codex\tree\pose-direct-delivery\SHIYIN-AI` | `backup/source-20261129/pose-direct-delivery-9990ad9a` | `a81d0454` |
| `D:\data\codex\tree\pose-transfer-hot-update\SHIYIN-AI` | `backup/source-20261129/pose-transfer-hot-update-3d18c803` | `1c12a487` |
| `D:\data\codex\tree\pose-transfer-hotfix\SHIYIN-AI` | `backup/source-20261129/pose-transfer-hotfix-c89bb558` | `0966e98b` |
| `D:\data\codex\tree\tryon-direct-result-release\SHIYIN-AI` | `backup/source-20261129/tryon-direct-result-release-67879631` | `af754820` |
| `D:\data\codex\tree\tryon-hot-update\SHIYIN-AI` | `backup/source-20261129/tryon-hot-update-f7bb7e04` | `99704e06` |
| `D:\data\codex\tree\tryon-sequential-release\SHIYIN-AI` | `backup/source-20261129/tryon-sequential-release-b3265fa6` | `663fd0aa` |
| `D:\SHIYIN-Builds\batch-framing-hot-4fe2bbb8` | `backup/source-20261129/batch-framing-hot-4fe2bbb8-4fe2bbb8` | `fe1ce389` |
| `D:\SHIYIN-Builds\update-history-78681063` | `backup/source-20261129/update-history-78681063-78681063` | `6e42f286` |
| `E:\APP\.codex-release\shiyin-baseline-2.0.24` | `backup/source-20261129/shiyin-baseline-2-0-24-ec9f33aa` | `9a89e17b` |
| `E:\APP\.codex-release\shiyin-baseline-2.0.25` | `backup/source-20261129/shiyin-baseline-2-0-25-24e0a5e9` | `c227a5aa` |
| `E:\APP\.codex-release\shiyin-baseline-2.0.26` | `backup/source-20261129/shiyin-baseline-2-0-26-904a102f` | `4b7d7fbd` |
| `E:\APP\.codex-release\shiyin-image-repeat-20261112` | `backup/source-20261129/shiyin-image-repeat-20261112-d32b1f3b` | `af71bc37` |
| `E:\APP\.codex-release\shiyin-lookbook-20261118` | `backup/source-20261129/shiyin-lookbook-20261118-98a11d41` | `d95b65fc` |
| `E:\APP\SHIYIN-AI\worktrees\baseline-2.0.30` | `backup/source-20261129/baseline-2-0-30-5eb6c702` | `115f329f` |
| `E:\APP\SHIYIN-AI\worktrees\minimax-local-verify` | `backup/source-20261129/minimax-local-verify-b08969d7` | `286f21b2` |
| `E:\APP\SHIYIN-AI\worktrees\modelscope-full-updates` | `backup/source-20261129/modelscope-full-updates-0324ded3` | `916affff` |
| `E:\APP\SHIYIN-AI\worktrees\SHIYIN-Platform` | `backup/source-20261129/SHIYIN-Platform-8dfd05ce` | `bb143239` |
| `E:\APP\SHIYIN-AI-bug-release-176` | `backup/source-20261129/SHIYIN-AI-bug-release-176-bd08098f` | `7e9369be` |
| `E:\APP\SHIYIN-AI-canvas-menu-build-20260916` | `backup/source-20261129/SHIYIN-AI-canvas-menu-build-20260916-07646096` | `54ef6692` |

## 最终结果

- 源码提交 `50ce5d71` 包含 472 个文件的新增、修改或归档，随后补充本文完成记录并同步到同一 `main`。
- 362 个本地分支和 4 个标签全部推送并逐项回读核对，远程既有引用与历史保留，无强制推送。
- 20 个有内容差异的工作树快照已经上传；额外保留此前无分支引用的 `lookbook-publish-20260915-1029` 提交 `cb112027`，分支为 `backup/source-20261129/lookbook-publish-20260915-1029-cb112027`；其新增的 47 个历史文件对象也通过凭据模式检查。
- 仓库地址：https://github.com/luojiang419/SHIYIN-AI-source ，`visibility=PRIVATE`，默认分支 `main`。
- 本次没有应用功能改动，也没有安装版同步、全量打包或产品发布。前述两处历史文档链接缺失与空白格式提示保留，源码推送已完成。

## 2026-12-06 增量同步

- 当前工作树的两笔源码提交已快进推送至 `fix/minimax-canvas-cluster-routing`，分支包含 `开发任务/` 下的 436 个受版本控制文件。
- 核对 52 条工作树登记。现存工作树中未提交的源码差异已由 11 月 29 日的备份分支覆盖。另有一条已失效的临时工作树登记，其提交 `147e3bab` 已在 GitHub 上。
- 对照 363 个本地分支和 4 个标签的远程引用。本地 `main` 的提交已包含在远程 `main` 历史中。远程 `main` 的 `c9be5b37` 属于 LW 独立产品线，本次按原开发分支同步。

## 合入本机拾影主项目

- 将外部设备分支 `fix/minimax-canvas-cluster-routing` 的 `e1834ef8` 合入，带回裁剪左右及上下镜像、LinkFox JSON 响应协商和错误信息。保留本机的 YIZHI 共享图库、素材预览、画布素材多选与控件禁选。
- 从其他拾影功能分支补齐工程导出进度、原生保存、旧版兼容包图片去重、定位导出文件、AI 片场多参考图和助手历史、作品管理首屏索引。拾影安装版已有这些组件时以文件及冻结模块核对结果为准。既有安装端口沿用已部署拾影逻辑。
- 远程 `main` 的 LW 产品标识、更新源和用户数据目录独立。`feat/shiying-creative-platform` 的管理端与创作者端分端口运行，直接合并试算在账号、共享素材、登录和界面外壳等处产生冲突，平台分支仍待独立集成。历史发布分支及存档快照保留其原始用途。
- 58 项 Python 回归通过。AI 片场 7 项通过，另有一项浏览器用例整组运行超时，单独复测通过。用 Edge 验证经典和旧画布的裁剪输出像素方向。安装版同步裁剪前端及 LinkFox 后端，已隔离验证后端启动和账号流程，安装版正常重启并通过健康检查。回退原件位于本机 `20261206-204941-external-canvas-merge` 安装同步备份。

[CODEX_LONG_TASK_CONTINUE_V3]
