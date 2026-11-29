# 跨盘迁移后 Tauri 权限缓存引用旧工作区

## 问题表现

仓库从 `G:\data\app\SHIYIN-AI` 移到 `E:\APP\SHIYIN-AI` 后，Tauri Release 在自定义 `build.rs` 阶段失败：

```text
failed to generate desktop update command permissions
failed to read plugin permissions
... G:\data\app\SHIYIN-AI\src-tauri\target\release\build\tauri...\permissions\...
```

当前命令明明在 E 盘运行，但错误仍引用 G 盘。

## 根因

`src-tauri/target` 的 Cargo/Tauri 构建缓存包含旧工作区绝对路径。仅重新运行 `tauri build` 不会刷新所有依赖与权限生成目录，因此自定义构建脚本继续读取旧盘符下已经不存在的文件。

## 正确处理

1. 先只读确认目标缓存路径确实为当前项目的 `E:\APP\SHIYIN-AI\src-tauri\target`。
2. 在 `src-tauri` 目录执行标准 `cargo clean`，不要手工拼接递归删除路径。
3. 保留已成功生成的 PyInstaller 后端，后续使用：

```powershell
powershell -ExecutionPolicy Bypass -File tools\build-installer.ps1 `
  -SkipBackend `
  -DwposeSmokeInput "<真人原图>"
```

4. 重新构建后确认错误输出不再出现旧盘符，并核验生成的桌面 EXE 版本。

## 本次结果

- `cargo clean` 删除 9241 个缓存文件，共 3.6 GiB。
- Tauri `canvas-desktop v1.0.164` 全量重编译成功，Release EXE ProductVersion 为 1.0.164。
- 后续桌面冒烟被用户正在运行的正式版安全拦截；没有终止用户进程，而是复用产物完成安装器，并使用隔离冻结后端验证健康和 DWPose。

## 后续规避

- 仓库跨盘、改名或移动根目录后，首次 Tauri Release 前主动执行 `cargo clean`。
- 遇到构建错误引用不存在的旧绝对路径时，优先清理项目内生成缓存，不修改源码去适配旧路径。
- 不因冒烟冲突强制关闭用户正在使用的正式版。
