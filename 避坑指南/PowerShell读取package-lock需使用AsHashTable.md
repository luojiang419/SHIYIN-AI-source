# PowerShell 读取 package-lock 需使用 AsHashTable

## 问题现象

使用 PowerShell 7 的 `ConvertFrom-Json` 直接读取 `package-lock.json` 时会报错：JSON 包含名称为空字符串的属性。

## 原因

`package-lock.json` 的 `packages` 对象使用空字符串键 `""` 表示项目根包。默认的 `PSCustomObject` 无法表示这个属性名。

## 解决方法

读取锁文件时使用哈希表模式：

```powershell
$lock = Get-Content package-lock.json -Raw | ConvertFrom-Json -AsHashtable
$rootVersion = $lock['packages']['']['version']
```

不要用 `$lock.packages.''.version` 读取根包版本；版本一致性检查应同时校验 `$lock['version']` 与 `$lock['packages']['']['version']`。
