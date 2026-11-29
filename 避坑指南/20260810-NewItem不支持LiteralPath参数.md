# PowerShell New-Item 不支持 LiteralPath 参数

## 现象

在当前 PowerShell 环境中执行 `New-Item -ItemType Directory -LiteralPath <path>` 报错：`A parameter cannot be found that matches parameter name 'LiteralPath'`。

## 原因

`New-Item` 在该环境使用 `-Path` 创建文件或目录；`-LiteralPath` 不是可用参数。`Test-Path`、`Resolve-Path`、`Get-Content` 等命令仍可使用 `-LiteralPath`。

## 解决方法

先通过可信根目录拼接并确认绝对路径，再使用：

```powershell
New-Item -ItemType Directory -Path $target
```

涉及删除或移动时仍需先验证解析后的绝对路径位于预期项目目录内。
