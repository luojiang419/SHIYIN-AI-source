# build-installer -IncrementVersion 误判失败

## 问题现象

执行：

```powershell
powershell -ExecutionPolicy Bypass -File .\tools\build-installer.ps1 -IncrementVersion
```

输出：

```text
Version incremented: 1.0.118 -> 1.0.119
Version increment failed.
```

版本文件已经成功写成 `1.0.119`，但父脚本仍然中断，导致后续构建没有继续执行。

## 原因

`build-installer.ps1` 调用的是 PowerShell 子脚本：

```powershell
& (Join-Path $PSScriptRoot 'increment-version.ps1')
```

子脚本成功执行时，可靠状态应看 `$?` 或让异常向外抛出。原脚本检查 `$LASTEXITCODE`：

```powershell
if ($LASTEXITCODE -ne 0) { throw 'Version increment failed.' }
```

`$LASTEXITCODE` 主要用于外部原生程序退出码，可能保留上一次外部程序的非零值。于是出现“版本已递增成功，但父脚本误判失败”的情况。

## 修复方式

改为检查 PowerShell 命令执行状态：

```powershell
if ($IncrementVersion) {
    & (Join-Path $PSScriptRoot 'increment-version.ps1')
    if (-not $?) { throw 'Version increment failed.' }
}
```

## 验证方式

不要再次自动递增版本。可以指定当前版本做幂等验证：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command '$LASTEXITCODE=7; & .\tools\increment-version.ps1 -Version 1.0.119; if (-not $?) { throw ''Version increment failed.'' }; Write-Host ''Increment script success check passed.'''
```

期望输出：

```text
Version incremented: 1.0.119 -> 1.0.119
Increment script success check passed.
```

## 后续注意

- PowerShell 一行命令里需要保留 `$?` 字面量时，外层命令建议用单引号，避免 `$?` 被外层 PowerShell 提前展开成 `True` 或 `False`。
- `New-Item` 在部分 PowerShell 版本中不支持 `-LiteralPath`，创建目录时可用 `-Path`。
