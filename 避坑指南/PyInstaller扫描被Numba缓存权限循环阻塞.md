# PyInstaller 动态库扫描被 Numba 缓存权限循环阻塞

表现：Windows 受限账号执行后端构建，日志长时间停在 `Looking for dynamic libraries`；PyInstaller isolated 子进程持续消耗 CPU，却没有新的构建输出。

根因：该阶段会导入已收集的包来发现 DLL 路径，`rembg → pymatting → numba` 的缓存检查尝试在系统 Python 的包目录创建临时文件。目录存在、`os.access` 返回可写，但实际创建被拒绝，Python 3.12 的 `tempfile._mkstemp_inner` 将该情况当成临时文件名冲突，反复重试。

定位：仅对本轮构建子进程执行 `py-spy dump --pid <PID>`，确认堆栈位于 `tempfile._mkstemp_inner → numba.core.caching.ensure_cache_path → pymatting`。不要将正常高 CPU 一概当作卡死，也不要终止其他 Python 服务。

解决：将 `NUMBA_CACHE_DIR` 设置为项目内可写临时目录，再重新执行原构建。示例：

```powershell
New-Item -ItemType Directory -Path '.codex-tmp/numba-cache' -Force | Out-Null
$env:NUMBA_CACHE_DIR = (Resolve-Path '.codex-tmp/numba-cache').Path
python tools/build-hot-update.py --version <14位序号> --notes '<更新说明>'
```

验证：2026-10-18 正常热更新 `20261018232206`，指定项目缓存后生成了 `.nbi/.nbc`，PyInstaller 成功完成；5355 项包内与 ZIP 摘要全部一致，冻结关键模块与当前源码一致，包内后端隔离启动、账号和页面服务通过。证据在 `.codex-artifacts/update-cache-cleanup-release-20261018/` 的 `build-scan-stack.txt`、`build.log`、`verification.json`、`smoke.json`。

缓存仍遵循 `.codex-tmp` 20 GiB 上限，唯一发布产物保存在 `dist/hot-update/`。
