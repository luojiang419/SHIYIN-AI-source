# PowerShell 校验与桌面冒烟进程冲突

## 1. `Get-FileHash` 在构建子进程中不可用

### 现象

PyInstaller 和 Tauri 均编译成功，ZIP 也已经生成，但构建在最后计算 SHA-256 时失败：

```text
Get-FileHash : The term 'Get-FileHash' is not recognized
```

### 原因

由 `npm` 拉起的 Windows PowerShell 子进程未能加载提供 `Get-FileHash` 的模块。该问题与 ZIP 或编译产物无关，但会让发布脚本返回失败。

### 处理

- `tools/build-portable.ps1` 改用 `System.Security.Cryptography.SHA256` 计算校验值。
- `tools/smoke-portable.ps1` 的资源哈希检查使用同一实现。
- 不再依赖 PowerShell 模块自动加载，兼容精简环境。

## 2. 已运行的 Canvas 会干扰桌面冷启动冒烟

### 现象

旧版 Canvas 正在运行时，新版测试进程会被单实例插件拦截；若测试脚本仍探测默认 3000 端口，会误把旧版后端当成新进程并随后报告运行状态文件缺失。

### 处理

- `tools/smoke-desktop.ps1` 启动前检测现有 `Canvas.exe`，存在时直接给出明确 PID 提示。
- 桌面冒烟使用隔离端口 3118，并在测试副本的 `data/config/app.json` 中关闭局域网监听。
- 不自动结束用户正在运行的 Canvas，避免中断生成任务或丢失未完成操作。

### 后续执行

关闭所有 Canvas 窗口并从托盘退出后运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/smoke-desktop.ps1
```
