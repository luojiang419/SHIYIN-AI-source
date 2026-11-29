# PackageLock 空键需用 ConvertFrom-Json 哈希表模式

## 现象

PowerShell 7 直接解析 npm 的 `package-lock.json`：

```powershell
$lock = Get-Content package-lock.json -Raw | ConvertFrom-Json
```

会提示：

```text
The provided JSON includes a property whose name is an empty string
```

原因是 lockfile 的 `packages` 对象使用空字符串键 `""` 表示项目根包，普通 `PSCustomObject` 不能可靠表示该属性。

## 正确做法

使用哈希表模式：

```powershell
$lock = Get-Content package-lock.json -Raw | ConvertFrom-Json -AsHashtable
$rootVersion = $lock.packages[""].version
```

同时在校验脚本开头设置：

```powershell
$ErrorActionPreference = "Stop"
```

否则 `ConvertFrom-Json` 的非终止错误可能只打印警告，后续命令仍继续执行并产生误导性的“校验通过”。

## 本次结果

改用 `-AsHashtable` 后，已确认以下位置均为 `1.0.50`：

- `VERSION`
- `package.json`
- `package-lock.json` 顶层版本
- `package-lock.json` 根包版本
- Tauri 配置
- Cargo 清单和锁文件
- Python 后端版本
- 更新说明
