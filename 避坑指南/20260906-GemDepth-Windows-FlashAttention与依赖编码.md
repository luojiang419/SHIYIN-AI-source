# GemDepth Windows FlashAttention 与 pip 依赖清单编码

## 问题表现

1. GemDepth 在 Windows 官方 CUDA PyTorch 上进入推理后报 `RuntimeError: No available kernel. Aborting execution.`。
2. 新虚拟环境执行 `pip install -r requirements-runtime.txt` 时，带中文注释的 UTF-8 无 BOM 文件被按 CP936 解码并报 `UnicodeDecodeError`。

## 触发条件

- Windows PyTorch wheel 没有编译上游代码强制指定的 `SDPBackend.FLASH_ATTENTION`。
- PowerShell/系统区域环境让 pip 以本地编码读取无 BOM requirements 文件。

## 根本原因

- GemDepth 的两套 attention 实现都直接限定 FlashAttention，禁止 PyTorch 自动选择可用 SDPA 后端；这与 Windows 官方 wheel 的能力不匹配。
- requirements 注释不是依赖所需内容，却让 pip 的默认文本解码路径依赖系统代码页。

## 无效尝试

- 仅把顶层 `vggt.layers.attention.Attention` 替换为兼容实现无效，因为 GemDepth 同时通过 `model.vggt.layers.attention` 加载了另一份模块实例。
- 原样重试 pip 不会改变 CP936 解码行为。

## 正确解决方案

- 在工具适配层同时替换 `vggt.layers.attention` 与 `model.vggt.layers.attention`，并替换 `model.tools.blocks.Attention`，调用不限定 backend 的 `torch.nn.functional.scaled_dot_product_attention`，让 PyTorch 自动选择可用后端。
- 不为此安装 Windows 不稳定的 `triton/xformers`，继续使用上游已有的纯 PyTorch RoPE 回退。
- requirements 文件保持 ASCII；部署脚本设置 `PYTHONUTF8=1` 与 `PYTHONIOENCODING=utf-8`。

## 验证方法

- GemDepth 官方权重、8-frame、392 输入尺寸在 RTX 4070 Ti SUPER 16GB 上真实完成 8 帧推理。
- 峰值 CUDA allocated 约 6.69GiB、reserved 约 8.03GiB，H.264 深度视频输出有效。
- 清华 PyPI 镜像成功安装 `easydict==1.13`。

## 如何避免

- 集成上游 attention 时不要假设所有 PyTorch 平台都包含 FlashAttention；先探测 backend，或允许 SDPA 自动选择。
- 同一源码可能通过不同包名前缀重复导入，monkey patch 时核对实际 traceback 的模块全名。
- Windows 部署清单尽量保持 ASCII，且在自动化脚本中显式启用 Python UTF-8。

## 影响模块

- `tools/video-depth-lab/worker/models.py`
- `tools/video-depth-lab/setup.ps1`
- `tools/video-depth-lab/requirements-runtime.txt`

