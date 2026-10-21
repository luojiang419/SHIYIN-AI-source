# SHIYIN 独立分发中心

后续默认热更新，只有用户明确要求时才编译全量安装包。

- 开发运行：`python -m distribution.launcher`。
- 编译独立控制面板：`powershell -ExecutionPolicy Bypass -File tools/build-distribution-center.ps1`。
- 默认构建与发布：`python tools/build-hot-update.py --publish --notes "本次更新说明"`。产物为单个 `.shiyin-update` 签名增量包；仅变动时重编桌面宿主和 backend，不生成安装器。
- 旧版兼容：`--legacy-bridge` 构建包含宿主、后端和前端的完整兼容热更新检查点，最低宿主2.0.0，不构建全量安装器。普通更新仍默认最低2.0.7。旧bootstrap/updater发布线已停用。
- 仅前端改动：增加 `--web-only`；涉及 Python、Rust 变化时禁止此选项。
- 管理：`127.0.0.1:3013`，必须使用本机 token；局域网下载：本机 IPv4 `:3011`；UDP 发现：`:3012`。
- 本机数据：`D:\SHIYIN-Distribution`。不要删除 signing-key；换密钥必须重新迁移客户端公钥。

控制面板“选择目录”可导入包含 `manifest.json`、`.shiyin-update` 和构建期 `files` 的热更新快照；服务会校验整包 SHA-256、ZIP 内每个条目及签名文件清单后才发布。模型选择已有 `data/system/components/person-depth` 或 `video-depth` 根目录，服务会复制当前 installation 并计算哈希。全量包仅导入已存在的 EXE。

关闭控制面板不终止服务。需要暂停局域网下载时点击“停止服务”。服务启动时是否自动分发在设置中控制，Windows登录自启动可在“外观与后台运行”中开关。

自2026-10-21起移除客户端反馈、运行心跳、硬件信息与错误日志收集；旧客户端上传接口返回HTTP410，历史数据库/文件仅保留在磁盘，不再查询或展示。更新与下载请求所需的IP、应用版本和发送流量统计继续用于资源分发。

托盘每秒只请求经过认证的`/api/desktop-status`（设置、桌面动作和服务开关）；完整面板隐藏时停止状态轮询。发布说明保存在`release_summaries`，清单只在首次读取或内容变更时解析；SQLite触发器确保外部管理脚本修改/删除发布后摘要及时失效。

客户端已删除分发服务器生命周期，设置页仅保留下载源。更新清单公钥固定在客户端，陌生签名被拒绝。具备 `package-v3,fast-extract-v1` 的2.0.x先收到兼容宿主的完整检查点，再跟进最新发布。1.0.x和不具备此能力的客户端使用活动2.0.11基准安装包，在原安装目录覆盖安装保留data，再检查更新。所有v3下载均为一个支持Range续传的 `.shiyin-update`。旧的未签名热更新接口返回409并提供覆盖安装说明。

公网发布：`tools/publish-modelscope-hot-update.py` 上传并匿名回读更新包后，更新 `public/latest.json`，同时保留 `public/catalog.json` 的完整2.0.x兼容检查点与最新补齐目标。新宿主优先读取latest，旧宿主继续读取catalog。首次需发布legacy-bridge；没有有效签名兼容检查点时拒绝普通发布，防止后续纯前端更新再次阻断旧客户端。

服务端为每次目录响应附加独立Ed25519签名的最终目标版本。用户首次确认更新后，客户端在 `data/update/catchup.json` 保存补齐计划；后续重启自动下载并应用下一步，直到已应用序号达到目标才清除。手动检查策略也会续跑已确认计划，明确关闭更新则暂停。软件完全关闭时不安装常驻代理，下一次启动后再自动补齐最新累积快照。

## 桌面外观与后台

服务设置可选择跟随系统/深色/浅色，Windows原生标题栏与页面同步。启用“关闭窗口时收至系统托盘”后，可通过托盘恢复；顶部“后台运行”也可直接隐藏。退出控制面板不停止独立下载服务。

“开机自动运行”实际控制当前用户HKCU Run启动项，登录后按“自动运行时隐藏至托盘”选项显示或后台运行。旧Startup快捷方式迁移为disabled备份；重新部署不会重置开关。当前不支持登录前的系统服务启动。
