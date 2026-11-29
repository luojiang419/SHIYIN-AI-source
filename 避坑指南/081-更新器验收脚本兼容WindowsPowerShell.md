# 更新器验收脚本兼容 Windows PowerShell

## 现象

运行 `powershell -File tools\smoke-updater.ps1` 时出现“无法对空值表达式调用方法”。

## 原因

脚本使用了 `.NET ProcessStartInfo.ArgumentList`。该属性在 PowerShell 7 的运行时可用，但 Windows PowerShell 5.1 使用的 .NET Framework 不提供它，导致在添加更新器参数时失败。

## 处理

- 写入 `data/update/pending.json` 前先创建 `data/update` 目录；
- 改用所有目标 PowerShell 版本均支持的 `ProcessStartInfo.Arguments` 字符串传参；
- 用 Windows PowerShell 对真实 `v1.0.88 → v1.0.89` ZIP 升级复验，确认用户数据保留、`app` 完整替换。

## 后续

涉及 Windows PowerShell 的发布脚本不得依赖 `ArgumentList`，应使用字符串参数或先验证所用 .NET API 的兼容性。

## 2026-09-21：Rust 路径与组件安装脚本

- 表现：批量深度工具组件安装时 `Join-Path` 提示参数 drive 为空；修复路径后中文 JSON 又无法解析。
- 根因：Rust `canonicalize()` 生成 `\\?\E:\...` 路径，Windows PowerShell 5.1 provider 不兼容；`Get-Content` 默认 ANSI 错读无 BOM 的 UTF-8 清单。只在 PowerShell 7 手动测试会漏掉这两个问题。
- 处理：脚本入口把 `\\?\UNC\server\share` 还原为 `\\server\share`，把本地路径的 `\\?\` 前缀去掉；JSON 必须显式 `-Encoding UTF8`。SHA-256 可使用 .NET 流式计算，避免子进程模块自动加载环境导致 `Get-FileHash` 不可用。
- 验证：`tools/video-depth-lab/tests/test_component_bootstrap.py` 真实启动 `powershell.exe`，使用中文空格目录和 UTF-8 清单，覆盖完整离线组件安装；并以扩展路径调用真实运行时 Small/Base 准备流程。
