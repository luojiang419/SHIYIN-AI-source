# 原始版封装：PyInstaller 窗口子系统与 UTF-8

## 现象

原始 `main.py` 通过 Windows PowerShell 读取后再写回时，中文字符串被转成乱码，Tauri 编译报 Rust 字符串未闭合。使用 PyInstaller `console=False` 的 sidecar 在部分启动方式下进程常驻但未监听端口。

## 原因

- Windows PowerShell 5.1 的 `Get-Content` 默认编码不是 UTF-8，不能直接用于中文源码的读写。
- 无窗口 bootloader 在当前环境下启动原始 FastAPI 进程不稳定，无法提供可观测的启动日志。

## 处理

- 所有原始 Python、HTML、Rust 文本改用 `[IO.File]::ReadAllText` 与 `WriteAllText(..., UTF8Encoding(false))`。
- 原始 sidecar spec 使用 `console=True`；Tauri 已将 stdout/stderr 重定向到日志文件，不会额外打开可见控制台窗口。
- 构建后用独立端口启动 sidecar，确认首页 HTTP 200 和 `/api/app-info` 响应，再生成 Inno 安装包。
