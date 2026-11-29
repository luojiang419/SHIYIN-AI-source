# 避坑指南 095：PowerShell 脚本参数不要使用保留变量 Host

## 问题

远端媒体服务部署脚本最初把服务器地址参数命名为 `$Host`。PowerShell 内置 `$Host` 是只读运行时变量，脚本启动阶段就报“Cannot overwrite variable Host”，尚未执行任何 SSH 操作。

## 处理

将参数改为 `$RemoteHost`，并同步所有 SSH/SCP 目标引用。重新执行前确认脚本能正常解析参数。

## 规则

PowerShell 参数和局部变量避免使用 `$Host`、`$HOME`、`$PID`、`$args` 等内置变量名；服务器地址统一使用 `$RemoteHost`。
