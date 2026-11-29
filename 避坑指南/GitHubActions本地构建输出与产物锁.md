# GitHub Actions / 本地便携构建输出与产物锁

## 现象

本地使用受限终端执行 `tools/build-portable.ps1` 时，PyInstaller 与 Tauri 子进程可能在终端输出提前返回后仍继续运行。此时再次启动构建会让 Cargo 等待 `target` 目录锁，并可能暂时覆盖 ZIP 但尚未重新写入校验文件。

## 处理方式

1. 先检查 `cargo`、`rustc`、`node` 进程以及目标 ZIP、`.sha256` 的写入时间。
2. 不在已有构建进程运行期间启动第二次全量构建。
3. 已完成后端与桌面编译但需要重新生成包时，使用：

```powershell
powershell -ExecutionPolicy Bypass -File tools\build-portable.ps1 -SkipBackend -SkipDesktop
```

4. 必须再运行 `tools\verify-release-artifact.ps1 -Version <version>`，确认 ZIP 文件名、SHA-256、大小和签名状态一致后才能发布。

## 验证结果

本次 v1.0.91 使用“仅重打包”恢复了完整的 ZIP 与校验文件；随后本地与 GitHub Actions 的产物验收均通过。
