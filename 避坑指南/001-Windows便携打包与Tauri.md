# Windows 便携打包与 Tauri 避坑指南

## npm 镜像元数据过期

现象：官方存在的 `@tauri-apps/cli` 版本在 `npmmirror` 返回 `ETARGET`，或 npm 长时间使用 stale cache。

处理：使用官方 registry、显式本机代理和项目级临时缓存：

```powershell
npm install --registry=https://registry.npmjs.org --proxy=http://127.0.0.1:7890 --https-proxy=http://127.0.0.1:7890 --cache=.npm-cache
```

成功后清理 `.npm-cache`，不要修改用户全局 npm 配置。

## Windows PowerShell 5 与 UTF-8

无 BOM 的 `.ps1` 含中文时，Windows PowerShell 5 可能按系统代码页解析，出现乱码甚至字符串语法错误。构建脚本中的运行时消息保持 ASCII；用户文档仍使用 UTF-8 中文。

2026-09-09 补充：即使中文仅存在于注释，也可能让后续赋值语句被吞并，且语法检查不报错。`build-installer.ps1` 因此未执行 `$klingRuntime` 赋值，Python 报 `--output: expected one argument`。保留中文的脚本应保存为 UTF-8 BOM；修复后用 Windows PowerShell 的 `Parser.ParseFile` 确认 AST 包含目标赋值，并实际完成构建。不要仅以“无语法错误”判定通过。

## Tauri Windows 图标

即使 `bundle.active=false`，`tauri-build` 仍需要 `src-tauri/icons/icon.ico` 生成 Windows 资源。使用 `tauri icon` 生成后至少保留 `icon.ico` 和配置引用的 `icon.png`。

## ureq 3 超时 API

ureq 3 的请求构建器没有 `.timeout()`；正确写法是：

```rust
ureq::get(url)
    .config()
    .timeout_global(Some(Duration::from_millis(500)))
    .build()
    .call()
```

## PyInstaller onedir

- 入口不内嵌 Web、workflow 或用户数据，发布暂存阶段再复制只读资源。
- Uvicorn 的协议实现需要作为 hidden imports 收集。
- `tzdata` warning 在 Windows 使用系统时区时不是运行阻断；真正验收必须直接启动打包后的 Sidecar。

## WebView2 内存口径

不要只统计 `Canvas.exe`。应递归统计 Tauri、Sidecar 与全部 `msedgewebview2` 子进程的 PrivateMemorySize64。本项目完整口径约 339–344 MB；禁用 GPU 虽可能降低部分进程开销，但会伤害画布和视频性能，不应作为默认配置。

## 备份不要复制编译目录

递归复制 `src-tauri` 会把 `target` 一并复制，体积可超过 1 GiB。源码备份必须排除 `src-tauri/target`；本次使用 `clean-backup-build-output.ps1` 做路径校验后清理误带的编译产物。
