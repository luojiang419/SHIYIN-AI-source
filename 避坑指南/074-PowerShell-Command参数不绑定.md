# 074：PowerShell `-Command` 后的参数不会绑定 `param`

## 错误写法

```text
powershell.exe -Command "param($a,$b) ..." valueA valueB
```

`valueA`、`valueB` 不会自动绑定到 `param($a,$b)`；脚本变量可能为空，且调用方若吞掉 stderr 会只看到泛化错误。

## 推荐写法

对于 Rust/Windows 子进程调用，使用 `Command::env` 设置明确环境变量，在 PowerShell 命令中读取：

```text
$zipPath = $env:SHIYIN_UPDATE_ZIP
$destinationPath = $env:SHIYIN_UPDATE_DESTINATION
```

优点：路径含空格、中文或单引号时不需要拼接命令字符串，不会产生命令注入，也能在脚本内显式校验空值。

## 验证

本项目以 `v1.0.80` ZIP 完整复现旧失败，并用环境变量方式成功解压，随后在 `v1.0.81` 发布。
