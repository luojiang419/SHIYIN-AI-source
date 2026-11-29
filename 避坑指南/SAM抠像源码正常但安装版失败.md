# SAM 抠像源码正常但安装版失败

## 表现与根因

源码下点击分割、透明 PNG 导出正常，安装版分割与导出返回 500。原 `canvas-backend.spec` 为优化 ONNX 后端体积，整体排除了 `torch` 和 `transformers`；接入 SAM 后这两项成为必需依赖，源码测试无法检出冻结包缺失。

补齐依赖后还遇到两个独立问题：

- Hugging Face 缓存的快照文件是软链接。把 `config.json`、`model.safetensors` 的来源路径先 `resolve()`，会让 PyInstaller 用 blob 哈希作为包内文件名，模型目录存在但无法加载。
- Transformers 会检测可选音视频包。开发环境中的 `torchcodec` 被间接收集，但缺少其发行元数据，`processing_utils → audio_utils` 导入时抛出 `PackageNotFoundError`，即使业务只做图片分割也失败。

## 解决与验证

- 显式打包 SAM 模块、PyTorch/Transformers 必需依赖和固定 revision 的权重/配置。保留快照逻辑文件名，使用 `absolute()`，不要解析为 blob 名。
- 安装版从 `_MEIPASS/models/sam-vit-base` 加载权重；构建阶段校验文件齐全，运行阶段不依赖开发机缓存。
- 排除 SAM 不需要的 `torchcodec`、`av`、`torchaudio`、`librosa`、训练辅助包，避免半打包的可选模块被探测到。
- 使用 `console=True` 保留标准流；Tauri 已有 `CREATE_NO_WINDOW` 和日志重定向。窗口子系统问题另见《原始版封装-PyInstaller窗口子系统与UTF8》。
- 必须执行冻结程序的真实模型测试，不能只看构建成功或健康接口。`tests/support/cutout_packaged_check.py` 使用独立数据目录和端口，设置 `HF_HUB_OFFLINE=1`、`TRANSFORMERS_OFFLINE=1`。2026-09-17 默认 GPU、禁用 CUDA 的 CPU 均通过真实分割和导出，结果为原尺寸 `1112×869` RGBA、alpha 范围 `0–255`。
- 前端分割失败必须禁用保存并显示具体原因；不能因为已经有提示点就允许保存，也不能显示“模型就绪”。

本次未发布热更新。正式发布需要包含新后端，前端热更新无法补齐推理依赖。

## 真实主壳的 iframe 样式也必须纳入界面验收

2026-09-17 发布后发现独立全屏抠像只显示遮罩。`static/index.html` 默认隐藏非 active 路由 iframe，并将其设为 inert；新弹层挂入顶层后继承这些规则。简化 HTML 宿主的测试通过不能说明真实主壳可用。

修复时显式隔离弹层 iframe 的可见性和路由状态；随后按用户要求把抠像嵌入现有图片编辑器，临时扩展既有画布 iframe，全屏退出或路由离开时恢复样式。公共返回按钮位于宿主，不能依赖工具 iframe 成功加载。`tests/support/image_editor_unified_check.cjs` 已用完整 `static/index.html`、真实画布和真实 SAM 验证全屏、工具切换、保存、错误页退出、Esc 和路由恢复。独立弹层故障注入测试直接读取主壳的 iframe CSS 与路由函数，防止再次漏测。
