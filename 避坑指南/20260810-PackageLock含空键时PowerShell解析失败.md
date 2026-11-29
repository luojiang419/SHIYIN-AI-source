# package-lock.json 含空键时 PowerShell 解析失败

## 现象

使用以下命令读取 `package-lock.json` 版本时，PowerShell 报错：

```powershell
Get-Content -Raw package-lock.json | ConvertFrom-Json
```

错误说明 JSON 含名称为空字符串的属性，默认 `ConvertFrom-Json` 不支持。

## 原因

项目的 lockfile 合法包含空字符串属性名；这是 PowerShell 对象转换的限制，不是 JSON 文件损坏，也不是业务代码或 npm 锁文件错误。

## 解决方案

版本和 JSON 语法校验改用 Node：

```powershell
node -e "const fs=require('fs'); console.log(JSON.parse(fs.readFileSync('package-lock.json','utf8')).version)"
```

如果必须使用 PowerShell 7，也可评估 `ConvertFrom-Json -AsHashtable`，但跨环境验证优先使用项目已有的 Node 运行时。

## 后续规则

- 不要把此解析错误误判为 lockfile 损坏并重建依赖锁。
- 校验 `package.json`、`package-lock.json`、Tauri JSON 和更新说明时统一使用 Node `JSON.parse`。

## 2026-08-10 v1.0.134 构建复核

版本递增成功后，一致性检查再次因普通 `ConvertFrom-Json` 读取 lockfile 失败。未重建锁文件，改用 PowerShell 7 的 `ConvertFrom-Json -AsHashTable` 读取根 `version` 与 `packages['']` 后确认二者均为 `1.0.134`。后续仍优先按上文使用 Node `JSON.parse`。
