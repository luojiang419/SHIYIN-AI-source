# 重启安装版前必须清除测试用 CANVAS 环境变量

## 现象

2026-11-18 任务331第二部分部署后台补丁，重启 `D:\Program Files\SHIYIN AI\SHIYIN AI.exe` 后健康检查正常，但后端进程命令行是 `--data-dir e:\APP\SHIYIN-AI\.codex-tmp\upload-perf\data`。桌面版实际打开的是隔离测试数据目录，没有用户作品，也没有记住的登录状态。

## 原因

- 隔离测试按[隔离测试必须在启动前设置CANVAS_DATA_DIR](隔离测试必须在启动前设置CANVAS_DATA_DIR.md)设置了 `CANVAS_DATA_DIR`、`CANVAS_PORT` 等变量。
- 代理工具的命令行会话会保留这些变量，后续 `Start-Process` 启动的桌面宿主继承了它们。
- 宿主发现数据根时读取 `CANVAS_DATA_DIR`，再以 `--data-dir` 传给后端，于是安装版整体切到测试目录。WebView2 配置目录也随之建在测试目录里。

## 正确做法

1. 启动安装版前清除当前会话里的全部 `CANVAS_*` 变量：
   ```powershell
   Get-ChildItem env: | Where-Object Name -like 'CANVAS_*' | ForEach-Object { Remove-Item "env:$($_.Name)" }
   ```
2. 启动后核对后端命令行的 `--data-dir`，并确认 `/api/health` 中 `startup_maintenance.steps.work_index.changed` 等数据与真实数据一致：
   ```powershell
   Get-CimInstance Win32_Process -Filter "Name='canvas-backend.exe'" | Select-Object CommandLine
   ```
3. 隔离测试服务尽量在单独的后台进程里设置变量，不要在之后还要启动安装版的会话里设置。
4. 删除测试数据目录前确认没有安装版进程在使用它；被占用的 WebView2 文件说明仍有桌面窗口指向该目录。
