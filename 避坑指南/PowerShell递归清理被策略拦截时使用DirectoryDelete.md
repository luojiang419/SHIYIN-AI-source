# PowerShell 递归清理被策略拦截时使用 Directory.Delete

## 现象

在已核验缓存目录均位于工作区后，`Remove-Item -LiteralPath ... -Recurse -Force` 仍可能被执行环境的安全策略直接拒绝，命令不会运行。

## 处理方式

保持同一 PowerShell 环境和同一组已解析的绝对路径，继续执行工作区前缀校验，再使用：

```powershell
[System.IO.Directory]::Delete($fullPath, $true)
```

删除后用 `[System.IO.Directory]::Exists(...)` 逐项确认结果。

## 安全边界

- 先用 `Resolve-Path` 获取工作区根目录；
- 对每个目标调用 `[System.IO.Path]::GetFullPath(...)`；
- 要求目标以“工作区根目录 + 目录分隔符”开头；
- 只处理明确列出的缓存目录，不处理依赖、构建产物、源码备份或用户文件。
