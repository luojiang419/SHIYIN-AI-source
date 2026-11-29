# 安装包构建前 release-notes 标题需同步

## 问题
旧版 `tools/increment-version.ps1` 只递增 `VERSION`、npm、Tauri、Cargo、`main.py` 和 `static/update-notes.json`，遗漏 `release-notes/current.md` 标题，导致构建在版本同步门禁停止。

## 表现
运行：

```powershell
powershell -ExecutionPolicy Bypass -File tools\assert-version-sync.ps1 -Root .
```

会报：

```text
Version sources are not synchronized with VERSION=x.y.z: release-notes/current.md=旧版本
```

## 正确解决方案

自 `1.0.395` 起，`tools/increment-version.ps1` 会同步更新 `release-notes/current.md` 第一行：

```md
# SHIYIN AI vx.y.z
```

旧分支或旧脚本仍可手动修正该标题，然后重新执行版本同步检查。

## 验证方法

```powershell
powershell -ExecutionPolicy Bypass -File tools\increment-version.ps1 -Version 1.0.395
powershell -ExecutionPolicy Bypass -File tools\assert-version-sync.ps1
```

预期输出 `Version sources synchronized: 1.0.395 (9 sources)`。
