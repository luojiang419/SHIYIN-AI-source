# 可灵视频预览 FFmpeg 必须隐藏窗口

## 现象

可灵视频任务已经完成并保存到本地后，画布首次加载视频预览时会短暂弹出命令行窗口。

## 原因

视频下载使用 `httpx.AsyncClient`，本身不会创建控制台窗口；真正启动外部进程的是 `/api/media-preview` 首帧提取中的 `ffmpeg subprocess.run()`。Windows 桌面宿主下如果未传入 `CREATE_NO_WINDOW`，ffmpeg 会继承并显示控制台。

## 处理方式

所有媒体预览辅助进程通过 `hidden_subprocess_window_kwargs()` 注入 Windows-only `CREATE_NO_WINDOW`；非 Windows 返回空参数，避免跨平台传入 Windows 专属字段。

## 后续检查

遇到“接收视频后闪窗”时，先检查预览/转码/探针链路是否新增了直接 `subprocess.run` 或 `create_subprocess_exec`，不要只检查可灵 CLI 提交函数。
