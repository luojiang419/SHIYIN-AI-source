# Topaz 自带 FFmpeg 能力必须实测，不可沿用系统 FFmpeg 假设

## 问题

Topaz Video AI 自带的 `ffmpeg.exe` 是定制版本。即使普通系统 FFmpeg 常见 `libx264`，该定制版本也可能完全不包含此编码器；仅凭常规 FFmpeg 经验展示参数，会让节点生成必然失败的命令。

极小分辨率测试素材（本次为 160×90）还可能让 `tvai_up` 在模型初始化后以 Windows 访问冲突退出，并留下 0 字节输出。这不能代表正常视频处理能力。

此外，在当前桌面环境中，Windows PowerShell 5 的模块搜索路径可能无法正确加载 `Get-AuthenticodeSignature` 所需模块，而 PowerShell 7 可正常工作。

## 正确做法

1. 使用 Topaz 自带 `ffmpeg.exe -encoders` 枚举真实编码能力，不把系统 FFmpeg 能力映射过去。
2. 使用 `ffmpeg.exe -h filter=tvai_up` 对照当前安装版本的滤镜参数范围和默认值。
3. 节点默认值应贴近滤镜原生安全默认值：`estimate=0`、`blend=0`、`gsize=0`、`vram=1`、`instances=0`。
4. 冒烟素材使用至少 640×360 的短视频，再检查退出码、非零文件和 ffprobe 输出尺寸。
5. Authenticode 检测优先调用 `pwsh`，再回退到 `powershell.exe`。
6. Topaz 进程异常退出时不得把临时文件原子替换为正式输出；0 字节临时文件必须按限定目录和命名规则清理。

## 本次验证

- 640×360、5 fps、1 秒测试视频经 `prob-4` 处理成功。
- 输出为 1280×720 H.264，可被 Topaz 自带 ffprobe 正常解析。
- Topaz 模型处理退出码为 0。
- 实测该安装的 H.264/H.265 NVIDIA 编码器可用，`libx264` 不存在，因此已从节点选项和后端白名单移除。
