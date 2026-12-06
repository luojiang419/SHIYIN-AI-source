# 361 YIZHI 网络图库接入

[CODEX_LONG_TASK_CONTINUE_V3]

状态：源码交付完成，隔离安装版联调通过。运行中的本机安装版尚未同步。

- 素材库增加“网络图库”。手动填写 IP、端口和六位连接码，或从发现的设备卡片选取 IP 和端口后填写连接码。
- SHIYIN 后端向 YIZHI 请求 `GET /api/library/v1/catalog?code=六位码`，读取 `revision` 及 `collections[].items[]`。条目使用 `id`、`name`、`imageUrl` 和可选的 `thumbnailUrl`。站内相对地址按 YIZHI 服务地址解析。
- 局域网发现：SHIYIN 向 UDP 端口 41234 广播 UTF-8 文本 `YIZHI_DISCOVER_V1`。YIZHI 单播回应给请求源端口，使用 UTF-8 JSON `{"type":"yizhi-library-v1","name":"设备名","port":5173}`。SHIYIN 用回应来源 IP 和公布的 HTTP 端口连接。HTTP `GET /api/library/v1/discovery` 提供设备名称与服务类型。
- 只读浏览，活动图库每 30 秒检查目录更新，也可使用页面的“刷新”。连接配置在当前窗口会话中保留，切换标签或刷新页面仍可恢复。浏览器使用 YIZHI 或 NAS 地址加载图片，SHIYIN 仅处理目录元数据。

## 验证记录

- 与本机实际运行的 YIZHI 联调。通过物理网卡对应的子网广播发现设备，从设备卡片填入地址，验证错误码被拒、正确码返回 5 个图库及 1,708 项、Chrome 直接解码缩略图及访问原图。
- 在隔离测试图库验证手动连接、相对地址解析、绝对缩略图地址透传、30 秒自动刷新、搜索、切换标签、重载及移除连接。
- Python 和 JavaScript 语法检查通过，现有素材与画布回归测试 9 项通过。布局检查发现原有的两个“避坑指南”索引链接失效。
- 本机安装版为 2.0.34，含独立后端改动。标准 sidecar 构建缺少固定视频深度运行时压缩包；使用安装版生成定向候选，保留原有冻结模块、依赖和宿主版本。隔离候选的健康检查与浏览器联调通过。
- 运行中的安装版现场替换被自动审批以策略为由拦截，本轮保留当前运行状态。已验证候选保存在 `.build/yizhi-sidecar/probe/app/backend/canvas-backend/`，合并后的前端文件保存在 `.build/yizhi-sidecar/web-overlay/`。后续同步时，先退出桌面应用并备份对应文件，复制这五个文件后再启动检查 `/api/health` 及实际提供的素材库资源。
