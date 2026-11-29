# PowerShell 读取 package-lock 需使用 AsHashTable 并启用终止错误

`package-lock.json` 的 `packages` 对象包含空字符串键 `""`。PowerShell 7 默认 `ConvertFrom-Json` 会对该键报非终止错误，后续变量可能为 `$null`；如果校验脚本未设置 `$ErrorActionPreference = 'Stop'`，命令仍可能退出 0，造成版本一致性假阳性。

发布校验必须同时使用：

```powershell
$ErrorActionPreference = 'Stop'
$lock = Get-Content -Raw package-lock.json | ConvertFrom-Json -AsHashTable
$rootVersion = $lock['version']
$packageVersion = $lock['packages']['']['version']
```

还应逐项断言期望值，不能只依赖 `Select-Object -Unique` 的数量。
