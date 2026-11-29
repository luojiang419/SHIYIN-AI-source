# 036-交付备份文件需同步到source目录

## 问题现象

本次补充 `tools/clean-development-cache.ps1` 的交付备份时，第一次复制目标写成了：

```powershell
backup\052-一键换衣游戏化预览交付\tools\clean-development-cache.ps1
```

实际交付备份结构为：

```powershell
backup\052-一键换衣游戏化预览交付\source\tools\clean-development-cache.ps1
```

因此 `Copy-Item` 报错：找不到目标路径中的 `tools` 目录。

## 原因

交付备份目录分为备份根目录和 `source` 源码副本目录；源码文件必须复制到 `source` 下保持相对路径。只看备份根目录时容易误以为可以直接写入同名子目录。

## 解决方式

改为复制到 `source\tools\clean-development-cache.ps1`，并重新校验源文件和备份文件 SHA256 一致：

```powershell
BE3CA4EE2EA44085533CD2EFF82B2BB6F040DAF7B9781FEDF7204EAEC7745EC8
```

## 后续避免

1. 交付备份里的源码副本统一写入 `backup\<序号-说明>\source\<原相对路径>`。
2. 更新备份清单前，先检查备份目录是否存在 `source` 层。
3. 对单文件补同步，复制后立即用 `Get-FileHash` 校验源文件和备份文件一致。
