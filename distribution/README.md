# LW无限画布独立分发中心

本目录提供 `LW无限画布` 的独立局域网分发服务。它与 SHIYIN AI、MiniMax H3 的版本、数据目录、签名根和活动更新索引完全隔离。

## 运行与数据边界

- 开发运行：`python -m distribution.launcher`。
- 编译独立控制面板：`powershell -ExecutionPolicy Bypass -File tools/build-distribution-center.ps1`。
- 本机数据目录：`D:\LW-Infinite-Canvas-Distribution`。
- 管理接口：`127.0.0.1:3013`，必须使用本机 token。
- 局域网下载：本机 IPv4 `:3011`；UDP 发现：`:3012`。
- 客户端默认不启用局域网软件更新；只有用户明确配置地址并启用后才访问。
- 服务端响应使用 `X-LW-Canvas-*` 标识，不复用旧产品响应头。

不要删除数据目录中的 `signing-key`。更换密钥等同于创建新的信任根，必须同步迁移所有客户端公钥。

## 构建与发布

后续默认发布签名热更新，只有用户明确要求时才构建全量安装器。

- 默认构建与发布：`python tools/build-hot-update.py --publish --notes "本次更新说明"`。
- 热更新包：`LW-Infinite-Canvas-Hot-Update-<release>.lwcanvas-update`。
- 仅前端改动可增加 `--web-only`；涉及 Python、Rust 或宿主变化时不得使用该选项。
- 公网发布工具：`tools/publish-modelscope-hot-update.py`。
- 独立魔搭仓库：`jiangjiang419/lw-infinite-canvas-updates`。
- 公网活动索引：`public/latest.json`；全量安装索引：`public/full.json`；兼容目录：`public/catalog.json`。

发布工具先上传包体和清单，再进行匿名回读、摘要与签名校验，最后切换活动索引。没有已签名产物时不得创建占位索引；仓库中缺少活动索引表示当前尚未发布正式版本。

## 导入与校验

控制面板可导入包含 `manifest.json`、`.lwcanvas-update` 和构建期 `files` 的更新快照。导入时会校验整包 SHA-256、ZIP 条目和签名文件清单后才发布。全量包只导入已存在的 `LW-Infinite-Canvas-Setup-<version>.exe`。

人物深度、视频深度模型和其他固定资源独立保留，不随软件热更新重复打包。除非明确替换固定资源，不修改其版本和摘要。

客户端只接受嵌入公钥对应的 Ed25519 签名清单。所有 v3 下载均为一个支持 Range 续传的 `.lwcanvas-update` 包；旧的未签名更新入口不属于本产品更新链路。

## 后台运行

关闭控制面板不终止分发服务。需要暂停局域网下载时使用“停止服务”。托盘只轮询经认证的桌面状态接口；面板隐藏后停止完整状态轮询。服务启动日志记录数据初始化、端口绑定和管理接口就绪阶段，便于区分数据与网络问题。
