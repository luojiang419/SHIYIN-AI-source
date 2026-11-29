# Windows PowerShell 探测不存在的 GitHub Release

## 问题表现

发布脚本设置 `$ErrorActionPreference = "Stop"` 后执行 `gh release view <尚不存在的 tag>`，脚本在读取 `$LASTEXITCODE` 前就以 `NativeCommandError` 终止。

## 触发条件

- Windows PowerShell 5.1。
- 原生命令将预期的“不存在”信息写入 stderr。
- 脚本全局使用 `$ErrorActionPreference = "Stop"`。

## 根本原因

Windows PowerShell 会把原生命令的 stderr 包装成错误记录；在 `Stop` 策略下，即使非零退出码本来只是探测结果，也会提前终止脚本。

## 无效尝试

仅使用 `2>$null` 隐藏 stderr 仍可能先产生错误记录，不能保证脚本继续读取 `$LASTEXITCODE`。

## 正确解决方案

只在预期允许失败的探测命令周围临时切换到 `Continue`，使用 `try/finally` 恢复原策略，并在命令后严格检查允许的退出码。正式创建、上传、校验步骤继续保持 `Stop`。

## 验证方法

对一个确定不存在的 tag 执行发布脚本，确认它继续进入 draft 创建；对网络或鉴权等非预期退出码仍应终止。

## 如何避免

不要把“命令失败用于判断是否存在”的原生命令直接放在全局 `Stop` 策略下；为预期退出码建立局部边界。

## 影响模块

- `tools/publish-person-depth-component.ps1`
