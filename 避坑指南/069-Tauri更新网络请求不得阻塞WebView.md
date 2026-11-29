# Tauri 更新网络请求不得阻塞 WebView

## 现象

用户点击“检查更新”后，窗口卡顿；代理 TLS 连接失败时，错误信息会在网络超时后才返回。

## 原因

`#[tauri::command]` 使用同步 `ureq` 请求 GitHub Release。命令在桌面事件处理路径运行，网络握手和读取过程会占用 WebView 的响应时间。

## 处理

- 将检查与下载命令改为异步 Tauri 命令，并通过 `tauri::async_runtime::spawn_blocking` 执行阻塞网络和文件任务。
- 自动代理模式按环境代理、本机 `127.0.0.1:7890`、直连的顺序回退；连接失败时仅写入 `data/update/updater.log`。
- 自动检查失败不得显示弹窗；用户手动检查才显示简洁的应用内错误。

## 验证

构建后确认 ACL 允许 `check_for_update`，并用便携烟测确认主程序和后端正常启动、关闭及数据隔离。
