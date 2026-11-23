# Topaz 运行验证与崩溃修复

## 2026-11-01 输入探测崩溃与旧颗粒参数修复

当前状态：源码修复、原视频真实超分、相关回归、本机同步及安装目录下冻结后端真实任务验收全部完成。用户重新打开应用后重跑原节点；原失败任务记录未改写。下方 2026-09-24 记录为历史验证，不代表本轮机器路径与行为。

用户截图错误为“无法读取输入视频信息”。只读查询安装版任务 `topaz_video_9cc5e1b852d04f708d8a371856355a03`，失败输入是 `data/media/generated/minimax_h3_e246755ecc.mp4`，7,440,540 字节，1344×768、10.125 秒。视频文件存在且可用；Topaz 现位于 `C:\Program Files\Topaz Labs LLC\Topaz Video`，FFmpeg/FFprobe 为 8.1，程序版本 1.7.1.0，模型数据由现有注册表指向 `D:\APPdata`，不覆盖或搬移这些模型。

真实根因：该 Topaz 构建启用了 `--disable-decoder=h264 --disable-decoder=hevc`，但有 `h264_qsv/h264_cuvid` 和对应 HEVC 硬件解码。默认 ffprobe 打开原文件直接以 `0xC0000005` 退出且 stderr 为空；FFmpeg 默认使用 Intel QSV，报 MFX session -9。本机 NVIDIA RTX 3060 能以 `h264_cuvid` 正常读取、解码。同样故障在开发 Python 正常子进程中复现，排除仅由冻结 DLL 搜索目录导致。

修改：

- `canvas_core/topaz_video.py` 先用 `-nofind_stream_info` 读取容器头识别编码，再读取实际 Topaz 解码器列表。H.264/HEVC 优先已有软件解码，否则选择 NVIDIA CUVID；不再误用 QSV。完整探测和后续超分使用同一个明确解码器，其他编码沿用默认路径。进程失败保留十六进制退出码。
- `main.py` 将探测结果的 decoder 传入构建器。输出编码器使用已校验 settings 解析，避免新增输入 `-c:v` 后被误认为输出编码器。运行任务记录实际归一化后的设置。
- 完整参数实测另发现旧 `grain=.025, grain_size=.2` 导致 Topaz tvai_up 初始化失败；单独启用 blend=.05 可以成功，颗粒尺寸设为 1 可以成功。保留原颗粒量和 blend，把开启颗粒时小于 1 的旧尺寸归一到 1；前端默认及滑块最小值同步为 1，服务端兼容历史请求。未关闭颗粒或原图混合。
- `static/canvas.html` 更新 Topaz 脚本缓存标识。安装版只定向更新该脚本 URL，保留页面其他已有缓存版本与内容。
- `tests/test_topaz_video.py` 增加 QSV 崩溃复现、软件优先、HEVC/NVIDIA 选择、不支持解码器、空 stderr 退出码和旧颗粒参数兼容回归。`tests/support/topaz_packaged_check.py` 在独立账号和数据中调用真实冻结任务 API、下载输出、全片计帧，并校验输入 SHA-256 不变。

已完成验证：45 项相关 Python 测试与 4 个子测试、9 项画布/设置测试通过；Node 实际执行旧节点颗粒尺寸归一化通过，JS 语法检查及 Python 编译通过。使用原视频和原任务参数（旧颗粒尺寸归一到 1）真实完成整段 2× Topaz 超分，输出 2688×1536、10.125 秒、34,444,400 字节，无收费生图调用。

证据目录：`本地资料/测试记录/20261101-Topaz解码修复/`；本机执行脚本在 `.codex-tmp/`。不复用或修改正式用户任务状态，不提交原视频及日志。

本机交付：仅替换 `app/backend/canvas-backend/canvas-backend.exe`、`app/web/js/canvas-topaz-node.js` 及 `app/web/canvas.html` 中 Topaz 脚本的缓存 URL，保留其他安装文件。回退目录 `backup/topaz-decoder-20261101-140115/`。新后端 SHA-256 为 `ee74441b0e8bbebf766b4b4991a095218c43017f430d5d8c74bb03cca42750f9`；替换前后 60,234 项用户 data 文件的大小和修改时间完全一致。同步时用户桌面已退出，没有中断编辑或生成任务；不发布分发中心、不构建全量安装器。

安装目录下新后端的真实任务 API 验收成功：同一原视频副本、prob-4、2×、high、blend=.05、grain=.025、旧 gsize=.2 请求经兼容归一为 1，任务终态 succeeded，实际选择 h264_cuvid 输入、h264_nvenc 输出。下载结果 34,444,400 字节，2688×1536、10.125 秒；ffprobe 全片计数为 243 视频帧，AAC 音轨 317 音频帧。原输入 SHA-256 不变。证据 `installed/result.json`，可用输出 `installed/frozen-2x.mp4`。首轮测试工具误假设全新首账号使用 accounts 子目录；已按既有 admin 数据布局修正工具并重跑通过，不属于产品故障。

另从安装 app 根目录启动独立数据后端，实际提供的 Topaz JS 字节与安装文件一致，页面运行时缓存键为 `v=2.0.14.1793512742`，匹配该 JS 的实际修改时间；健康接口 status=ok、database=ok。首次 Web 检查误预期保留字面缓存标签，核实 main.py 会按 app_version+mtime 动态重写后，改为验证实际资源时间，检查通过。未改变缓存机制。全部独立验收后端均已退出，未启动或关闭用户正式桌面。

仓库布局、diff 空白检查通过；构建后 `.build` 0.100 GiB、`.codex-tmp` 小于 0.001 GiB，均低于 20 GiB。未进行人工界面点击验收或其他 Topaz 模型的逐一质量验收。

Git：继续使用 `codex/cutout-runtime-soundfile`，本轮产物包含本聊天上一轮已交付的抠像修复。保持此前任务 291 暂存状态；缺少 Git user.name/user.email，未冒用上游身份，未提交或推送。

## 2026-09-24 历史安装修复记录

状态：已完成。Topaz Video 1.7.1 官方安装程序修复重装完成；用已安装客户端后端生成的命令完成 `prob-4` 2× 视频放大，MPEG-4 和 H.264 输入均通过。

下一步：无。用户可刷新画布页面以清除先前缓存的检测错误。

TODO：
- [x] 让 `prob-4` 2× 最小任务生成非空视频，并用 `ffprobe` 验证 1280×720 输出。
- [x] 验证 H.264 输入，输出 15 帧、1280×720、3 秒 MP4。

最近验证（2026-09-24）：
- 已安装客户端后端的原始字节码检测结果为 `ready=True`，可识别 45 个模型定义，模型数据位于 `D:\ProgramData\Topaz Labs LLC\Topaz Video\models`。
- 用户指出的 `D:\ProgramData\Topaz Video AI\models` 保存旧版 Topaz 模型权重，修复前后均为 38,205 个文件、11,679,272,065 字节；该目录无 `tvai.tz` 和 `prob-4.json`，不能直接替代当前 Topaz Video 模型定义目录。项目目录修复前后均为 3 个文件、892,091 字节。
- Topaz 两处 `proxy.json` 原指向未运行的 `127.0.0.1:7890`，已禁用该代理；直连后缺失的 `prob-4`、`amq-13` 当前版本模型文件自动下载到 `D:\ProgramData\Topaz Labs LLC\Topaz Video\models`。
- 从 Topaz 官方 1.7.1 发布帖取得已签名 MSI，签名为 Topaz Labs LLC；静默安装返回 0，安装后的产品代码为 `{5C888877-2A5F-43C5-824D-99C83EDC2C86}`。原有模型与项目目录未减少文件。
- 单帧输入会使 Topaz FFmpeg 在 `opencv_world4120.dll` 以 `0xC0000005` 崩溃；将测试改为 3 秒、15 帧后，裸 `tvai_up` 滤镜返回 0，全部 15 帧处理成功。后续实际视频输入应至少包含多个帧。
- 已安装客户端后端构造的 `prob-4` 2× 命令：MPEG-4 输入得到 `.codex-tmp/topaz-e2e/topaz-prob4-2x-15frames.mp4`（455,708 字节）；H.264 输入得到 `.codex-tmp/topaz-e2e/topaz-prob4-h264-input.mp4`（434,368 字节）。`ffprobe -count_frames` 对两者均确认 H.264、1280×720、15 帧、3 秒；预览帧为 `.codex-tmp/topaz-e2e/topaz-preview.png`。
- 后续复测 `amq-13` 2×：H.264 输入得到 `.codex-tmp/topaz-e2e/topaz-amq13-2x-15frames.mp4`（442,502 字节），`ffprobe` 确认 H.264、1280×720、15 帧、3 秒。45 个模型定义中仅 `prob-4` 与 `amq-13` 经过实际输出验证；当前经典模型数据目录只有这两族的 3 个 `.tz3` 权重文件，其他模型依赖按需自动下载，未逐一验证。
- `python -m pytest tests/test_topaz_video.py tests/test_hot_update_release_guard.py -q`：19 passed。

分支：`fix/kling-cli-video-reference-routing`；相关提交：`6b8a2e5d`（已推送）。本任务的本机 Topaz 安装与配置改动不在 Git 中；工作区其他改动属于并行任务，勿覆盖。

验收：实际 Topaz 命令返回 0，输出文件非空，`ffprobe` 证实视频流为 1280×720 且至少 1 帧。

[CODEX_LONG_TASK_CONTINUE_V3]
