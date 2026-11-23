# GitHub 源码拉取、编译与本机更新

当前状态：远程 `main` 的最新源码 `fc2e33de` 已拉取并编译，本地安装目录已更新为 2.0.14，实际安装版启动、健康检查和启动维护均通过。
下一步：用户可直接继续使用已运行的本机安装版。未进行收费生成测试。

[CODEX_LONG_TASK_CONTINUE_V3]

## 目标与边界

2026-11-01 用户要求从 `https://github.com/luojiang419/SHIYIN-AI-source` 拉取源码，编译更新到本地安装目录。工作区原为空目录，已克隆到 `D:\APP\shiying-TOOLS`，远程 main 提交 `ac75eef1a98a26542e8da91717bd7069817cfe18`，版本 2.0.14。

实际安装目录为 `D:\Program Files\SHIYIN AI`，安装注册和 app/VERSION 为 2.0.6，已有热更新记录为 20261026192531。任务开始未发现安装目录内运行进程。仅更新应用文件，保留 data、账号、配置、作品和固定模型，不发布分发中心，不构建全量安装器，不推送 GitHub。

## 构建与验证

- `npm ci` 完成；`npm run canvas:engine-build`、`npm run css:build` 完成。
- 版本同步检查：9 处一致为 2.0.14。
- `cargo build --release --locked --manifest-path src-tauri/Cargo.toml` 成功。
- 补齐本机 Python 构建依赖，含 CPU torch 2.6.0（spec 需要兼容源文件与元数据，后端不内置 torch 权重）。
- 从安装版复用人物深度 worker，SHA-256 与源码固定值 `2b75ee4c77e759ca0dc3467fabcca81c66696d444d3cefb7e9ea5d67683e70da` 一致；视频深度 cpu/cuda126/cuda128 overlay 均经哈希与内嵌代码比对通过。
- `tests/test_build_layout.py` 和 `tests/test_hot_update_release_guard.py` 合计 13 项通过。初次检查在生成 worker-overlays 前有 1 项缺少构建资源，补齐且验证资源后重跑全部通过。
- `python tools/smoke-api.py` 通过：318 个 HTTP 操作、24 个页面，账号认证、权限、账号数据与 WebSocket 隔离通过；测试数据隔离，不调用收费生成 API。
- `python -m compileall -q main.py backend_entry.py canvas_core` 和仓库布局验证通过。

## 产物与恢复

候选目录 `dist/local-2.0.14`；本机证据目录 `本地资料/测试记录/20261101-本机源码更新`。部署脚本为忽略目录中的 `.codex-tmp/local_delivery.py`，逐文件备份将被替换的原件，部署后逐项 SHA-256 验证，并在首次启动前比较 data 全部文件大小和修改时间，确认同步未改动用户数据。后续启动会正常产生运行日志及数据库迁移。

## Git

本地分支 `chore/local-update-20261101`。不修改业务源码，构建生成的跟踪文件在候选固化后恢复到远程源码版本；仅提交交付记录与索引。

## 本机交付结果

- 后端 PyInstaller 构建成功。候选共 2195 文件、581873738 字节，逐项大小与 SHA-256 清单在证据目录。
- 隔离桌面冒烟通过：启动 4848ms，版本 2.0.14，第二实例退出码 0，首实例保留，宿主退出后后端联动退出。
- 性能记录：该次桌面进程树私有内存 1057.26MiB，未达到脚本 250MiB 参考目标；没有启用强制内存门禁，不将此项报告为通过。
- 冻结后端 Topaz 模型目录支持、Atlas 路由、自由换衣深度辅助函数检查全部通过。媒体冒烟通过上传/画布/作品/预览、两账号隔离、无效图像拒绝、条件缓存304；影视联动工程往返、幂等接收与媒体字节一致通过。均使用隔离数据与本地假服务。
- 首轮逐文件更新 673 项，覆盖前后 data 的 22801 文件大小和修改时间完全一致。回退目录为 `backup/local-update-20261101-102425`，更改文件原件及 restore-manifest.json 已保存。
- 实际安装启动暴露旧依赖残留：安装目录旧 `backports.zstd` 干扰新 urllib3，触发 `ZstdError` 缺失。已停止本任务宿主，将后端目录整体移到回退目录 `retired-merged-backend`，再复制已验证候选后端。未修改业务源码或用户配置。
- 首次启动前另备份 data/database、config、accounts、workflows 至回退目录的 `data-before-first-start`。安装版启动可能正常迁移数据库与更新日志，保留此快照供恢复。
- 实际安装版 `/api/health` 返回 2.0.14、database=ok、schema_version=4，启动维护全部完成；`/login` 返回200且正文按换行归一化后与安装文件完全一致，未登录受保护静态资源返回401。
- 本机地址为 `http://127.0.0.1:3000`；检查后已关闭宿主，确认后端状态 stopped 且对应进程退出。用户启动程序后该地址才恢复服务。
- 没有创建新账号、修改登录配置或调用收费生成接口；未进行人工界面点击验收。应用版本和实际服务已更新；未运行安装器，系统卸载条目中的旧版本文本可能仍为 2.0.6。

最终文件复核：2195 项候选文件 SHA-256 全部一致；后端 1884 文件与候选集合完全一致，无旧依赖残留。仓库布局与缓存上限检查通过。

Git 交付：交付记录和避坑指南共4文件已暂存，但本地提交因未配置 user.name/user.email 失败（Author identity unknown）。未修改全局 Git 身份，未冒用上游作者；源代码 HEAD 保持 ac75eef1，未推送。


后续Git交付：2026-11-02 用户授权统一推送全部源码和任务文档，已核实GitHub账号并补齐仓库级提交身份。本任务此前“未提交/未推送”是历史阶段记录，统一交付与新设备入口见[任务296](296-源码与任务文档跨设备接力.md)。

## 2026-11-02：远程 main `fc2e33de` 再次拉取并更新安装版

- 用户要求以 GitHub `main` 最新源码覆盖本地并编译到 `D:\Program Files\SHIYIN AI`。工作树开始时无未提交文件；远程从 `6a45381d` 更新到 `fc2e33de43560b1354ed1c32cc0bd11362c0be98`，当前源码工作树与该提交同步。
- 未运行 `installer:build`、全量安装器或热更新发布。完成前端资源构建、`cargo build --release --locked --manifest-path src-tauri/Cargo.toml` 和 PyInstaller 冻结后端构建；候选目录为 `dist/local-source-fc2e33de/stage`，共 5470 个文件、550953433 字节。
- 候选桌面冒烟通过：健康状态 `ok`、版本 `2.0.14`、单实例限制和宿主退出后的后端联动均正常。进程树私有内存约 1007.62 MiB，未启用 250 MiB 参考值强制门禁，不将该参考项报告为通过。
- 部署前查询安装版任务库，没有 queued/running/pending/finalizing/recovery_pending 等活跃任务。替换前的应用文件已移至 `D:\Program Files\SHIYIN AI\backup\local-source-fc2e33de-20261102-094036`；只更新宿主、冻结后端、前端、技能、连接器和许可证。用户 data、账号、作品、配置、固定模型和可选运行时均不在写入范围。
- 用户 data 部署前后均为 78556 个文件、80678944725 字节；候选目录全部 5470 个文件与安装目录对应文件的 SHA-256 一致。实际安装版窗口标题和页面均显示 `SHIYIN AI V2.0.14`，`/api/health` 返回 `ok`、`database=ok`、`schema_version=4`，全部启动维护步骤完成。`tests/test_build_layout.py` 与 `tests/test_hot_update_release_guard.py` 共 13 项通过。
- 缓存上限检查：`.build` 约 1.45 GiB、`.codex-tmp` 约 7.89 GiB，均低于 20 GiB。构建产生的受跟踪前端和 Tauri schema 文件已经恢复到远程源码内容；没有提交构建产物或用户数据。
