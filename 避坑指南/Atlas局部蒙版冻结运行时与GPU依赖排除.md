# Atlas SAM 蒙版：冻结运行时与 GPU 依赖排除

## 表现与根因

开发环境 SAM 能运行，冻结后端首次加载却可能提示组件不可用。旧 `legacy-2.0.3` 可选组件注册文件含 GB18030 标签，按 UTF-8 读取会被当成未安装；其 site-packages 只保留 Torch/Transformers 源码及若干原生扩展，缺少 regex/safetensors/tokenizers 的 Python 包装层、Torch codegen、动态导入的轻量子模块和部分 distribution metadata。

仅添加顶层 hiddenimports 仍可能缺少 jinja2.meta、huggingface_hub.dataclasses、tqdm.contrib.logging 等。Torch 还会读取源码，不能只把必要模块做成不带源文件的 PYZ。

PyInstaller 的依赖分析若在 DLL 搜索路径中发现 Torch，会从已被排除的 ONNX CUDA provider 继续带入 cublas/cufft/cudart/cudnn，虽没有打包 Torch 模块，也能让热更新凭空增加数百 MiB。

## 本次解决

- `local_masks.component_runtime_root` 只读兼容 UTF-8/GB18030，仍校验版本、安装目录、路径边界和必要文件，不重写注册文件，不因标签编码重新下载 5.7GB 组件。
- 大型 Torch/Transformers 和 SAM 权重继续留在可选组件。`canvas-backend.spec` 提供必要轻量包装层、动态子模块源文件和 metadata；保留相关许可证。
- 在 Analysis 后同时排除 ONNX CUDA providers 和目标路径 `torch/` 的原生库。`torchgen/` 为轻量 Python codegen 包，不能误删。
- 仅在显式 `ATLAS_MASK_DEBUG=1` 时向隔离验收返回异常原因链，正式界面显示可操作提示。
- 不默认发布 FASHN 研究权重：其继承的 SegFormer 许可限制研究/评估。正式使用已有 Apache-2.0 SAM，通过视觉定位与正负提示点选取具体服装，固定人物比例取点曾实际误选腿间和皮肤。

## 已验证

2026-10-15：实际冻结 EXE 复用旧可选组件，SAM 离线推理生成 770×884、13442px 裤装蒙版；脸区域 0，手绘修订与恢复通过。视觉定位重放的是已真实请求的结果，输入 SHA 一致，不将重放冒充在线测试。正式页面另有真实视觉→SAM→SHIYING 生图→明确应用的全链路证据。

热更新 20261015180321 排除误带 GPU 库后从 921223568 缩减到 287350129 字节；5343 个文件与 ZIP 每项 SHA 通过。发布前还要检查整个 manifest 中没有 `/_internal/torch/` 或模型权重，而非只检查 Python excludes。

可复现：`python tests/support/atlas_local_frozen_check.py <canvas-backend.exe>`，需要本次实图定位证据和已有可选组件。接口回归见 `tests/test_atlas_local_edits.py`、`tests/test_atlas_local_masks.py`。

## 立即应用与 deferred 入口

此次自动部署曾把 pending.deferred 设为 true 后启动宿主，触发现有宿主的重入：新宿主带 SHIYIN_HOT_READY_VERSION 启动，recover 虽跳过当前事务，但 apply_pending_update_on_startup 没跳过同版本 deferred，又开第二个 helper，第一会话就绪超时回滚。不要把手工修改 deferred 当作自动部署捷径。

恢复后1193项旧基准文件核对一致。最终复用正常 --prepare-hot-update 与 launch_helper 对应的 --run-update-session，pending.deferred保持false，等待旧主程序退出、签名与哈希检查、备份/回滚和就绪确认均由原更新器执行；最终5343项安装文件一致，ready生成、pending消失。此宿主延期入口旧问题本轮未改，未来若修需增加同版本就绪启动的重入测试。
