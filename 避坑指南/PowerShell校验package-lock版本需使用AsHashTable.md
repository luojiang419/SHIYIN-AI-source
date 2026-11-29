# PowerShell 校验 package-lock 版本需使用 `-AsHashTable`

## 问题现象

使用下面的方式解析 `package-lock.json` 会报错：

```powershell
Get-Content -Raw package-lock.json | ConvertFrom-Json
```

错误提示为 JSON 中包含名称为空字符串的属性。

## 原因

npm 的 lockfile 在 `packages` 对象中使用空字符串键 `""` 表示项目根包。PowerShell 将 JSON 转换为 `PSCustomObject` 时不支持该属性名。

## 正确做法

使用哈希表解析，并通过索引访问根包：

```powershell
$lock = Get-Content -Raw package-lock.json | ConvertFrom-Json -AsHashTable
$lock.version
$lock.packages[''].version
```

进行版本一致性检查时，应同时校验顶层 `version` 和 `packages[''].version`。

## 后续规避

- 不要用默认 `ConvertFrom-Json` 解析 npm lockfile。
- 不要为了绕过空键而改写 `package-lock.json` 结构。
- 版本脚本完成后，继续检查 `VERSION`、npm、Tauri、Cargo、Python 与更新说明中的所有版本源。
