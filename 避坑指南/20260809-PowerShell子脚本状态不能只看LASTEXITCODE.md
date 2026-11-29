# PowerShell 子脚本状态不能只看 `$LASTEXITCODE`

## 问题现象

安装后运行冒烟实际已经成功，健康检查、数据目录与后端清理均正确，但外层脚本仍报告失败。

## 根因

外层脚本调用另一个 PowerShell 脚本后使用 `$LASTEXITCODE` 判断结果。子脚本内部会启动并主动结束桌面进程，进程退出码可能残留在 `$LASTEXITCODE` 中，即使子脚本自身执行成功，也会被外层误判为失败。

## 解决方式

对 PowerShell 脚本调用立即保存布尔状态：

```powershell
& $smokeScript @arguments
$runtimeSmokeSucceeded = $?
if (-not $runtimeSmokeSucceeded) {
    throw "Runtime smoke failed"
}
```

`$LASTEXITCODE` 只用于明确调用原生可执行文件且需要读取其退出码的场景。

## 后续规避

- PowerShell 脚本到 PowerShell 脚本：用 `$?` 或显式异常。
- PowerShell 脚本到原生程序：可用 `$LASTEXITCODE`。
- 冒烟脚本主动终止被测进程时，应验证业务状态与资源清理，不把被测进程的终止码等同于脚本失败。

