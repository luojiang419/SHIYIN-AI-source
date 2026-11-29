# 旧版更新 helper 监听权限缺失导致升级 smoke 超时

## 现象

运行：

```powershell
powershell -ExecutionPolicy Bypass -File tools\smoke-installer-updater.ps1 -FromInstaller dist\installer\SHIYIN-AI-Setup-1.0.112.exe -ToInstaller dist\installer\SHIYIN-AI-Setup-1.0.113.exe -ToVersion 1.0.113
```

180 秒后失败：

```text
Installer updater helper did not finish within 180 seconds.
```

更新日志停在：

```text
更新窗口已打开，等待页面注册进度监听器。
```

## 根因

`smoke-installer-updater.ps1` 会先安装旧版本，再复制旧版本安装目录里的 `SHIYIN AI.exe` 作为独立更新 helper。也就是说 `1.0.112 -> 1.0.113` 的升级会话使用的是 `1.0.112` 代码。

旧 helper 的 `updater.html` 在执行：

```js
await listen('update-progress', render);
await invoke('run_update_session');
```

如果 `listen` 因权限或注入问题失败，后续 `run_update_session` 不会执行，Rust 端就一直等待页面注册进度监听器。

## 本次修复

在 `1.0.113` 中修复后续版本的升级器：

- `src-tauri/capabilities/desktop-update.json` 增加 `core:event:allow-listen`。
- `desktop-placeholder/updater.html` 捕获 `listen` 失败并继续调用 `run_update_session`。
- `tests/test_desktop_updater_contract.py` 增加契约断言。

## 注意事项

- 这个修复不能改变已经发布的 `1.0.112` helper 行为。
- 如果必须支持 `1.0.112` 用户通过自动更新进入 `1.0.113`，需要另做兼容方案，例如让旧版本下载并启动一个外置已修复 updater，或提示用户使用完整安装包覆盖安装。
- 后续验证 `1.0.113 -> future` 时，应使用带有本次修复的 helper 作为来源版本。

