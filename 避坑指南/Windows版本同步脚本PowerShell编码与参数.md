# Windows 版本同步脚本的 PowerShell 踩坑

## 问题

在 PowerShell 5.1 中直接对无 BOM 的 UTF-8 JSON 使用 `Get-Content | ConvertFrom-Json`，包含中文的 `static/update-notes.json` 会按系统代码页解码并解析失败。另一个差异是 Windows PowerShell 的 `New-Item` 没有 `-LiteralPath` 参数。

## 解决

- 版本同步脚本统一使用 `[IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)` 读取 JSON 和文本。
- 创建备份目录使用 `New-Item -Path`，复制文件仍使用 `Copy-Item -LiteralPath`。
- 构建前运行 `tools/assert-version-sync.ps1`，先验证所有版本源，再进入 Tauri/Inno Setup 编译。

## 后续规避

Windows PowerShell 脚本处理中文无 BOM 文件时，不依赖 `Get-Content` 默认编码；删除或递归操作前继续使用明确、已验证的路径。
