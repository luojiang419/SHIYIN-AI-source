# 042-PowerShell创建备份目录使用Path而不是LiteralPath

## 问题现象

创建备份目录时使用：

```powershell
New-Item -ItemType Directory -Force -LiteralPath $path
```

当前 PowerShell 环境报错：

```text
A parameter cannot be found that matches parameter name 'LiteralPath'.
```

后续 `Copy-Item` 因目录没有创建成功继续报：

```text
Could not find a part of the path ...
```

## 触发条件

在本项目当前 Windows / PowerShell 环境下，`New-Item` 对目录创建不接受 `-LiteralPath` 参数。

## 正确处理

创建目录时使用 `-Path`：

```powershell
New-Item -ItemType Directory -Force -Path $dir | Out-Null
```

复制文件时仍可使用 `Copy-Item -LiteralPath`，避免路径中中文或特殊字符被误解析：

```powershell
Copy-Item -LiteralPath $src -Destination $dest -Force
```

## 本轮处理结果

改用 `New-Item -Path` 后，`backup/060-1.0.46测试构建交付/source` 下的版本文件、Tauri 配置和后端入口文件已成功备份。

