# 发布脚本不依赖 Get-FileHash

## 问题

执行 `tools/publish-release.ps1 -Version 1.0.77` 时，当前 PowerShell 环境没有 `Get-FileHash`，脚本在上传前计算 SHA-256 的步骤终止，Release 未被创建。

## 原因

部分精简或兼容 PowerShell 环境未提供该 Cmdlet；将其作为发布链路的唯一依赖会造成环境差异失败。

## 处理

在 `tools/publish-release.ps1` 新增 `Get-Sha256`，用 .NET `System.Security.Cryptography.SHA256` 读取文件流并生成小写十六进制摘要。签名检查也改为先判断 `Get-AuthenticodeSignature` 是否存在。

## 后续规则

发布脚本涉及哈希、签名等基础能力时，优先使用 .NET 标准库或先检测 Cmdlet 可用性；发布前运行 `tests/test_desktop_updater_contract.py`。
