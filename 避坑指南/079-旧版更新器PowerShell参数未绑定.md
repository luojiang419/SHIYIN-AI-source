# 079-旧版更新器 PowerShell 参数未绑定

## 现象

v1.0.85 及更早便携版下载完成更新 ZIP 后，在安装阶段弹出“解压更新包失败”。ZIP 的大小与 SHA-256 均正确。

## 根因

旧实现通过 `powershell.exe -Command` 执行以下脚本，并把 ZIP 和目标目录作为命令字符串后的尾随参数：

```rust
"param($zipPath,$destinationPath) Expand-Archive -LiteralPath $zipPath -DestinationPath $destinationPath -Force",
&zip.display().to_string(),
&destination.display().to_string(),
```

PowerShell 5.1 不会以该方式可靠地将尾随参数绑定给 `param(...)`，导致 `$zipPath` 为空并报 `ParameterArgumentValidationError`。

## 处理方式

更新器必须通过环境变量（或 `-File` 脚本参数）传递路径。当前实现使用：

```rust
.env("SHIYIN_UPDATE_ZIP", zip)
.env("SHIYIN_UPDATE_DESTINATION", destination)
```

并由 PowerShell 脚本从环境变量读取路径。

## 回归要求

- 用历史 v1.0.85 ZIP 执行旧命令，预期复现路径为空错误。
- 用环境变量版本执行同一 ZIP，预期成功解压。
- 旧版本无法依靠自身更新器自动修复时，必须向用户提供一次手动安装新版的迁移路径。
