# 桌面打包冒烟需先关闭正在运行的 SHIYIN 实例

## 现象

执行 `tools/build-installer.ps1` 时，后端与 Tauri release 宿主已经成功编译，但 `smoke-desktop.ps1` 报错：存在正在运行的 SHIYIN AI 进程。

## 原因

打包态冒烟为避免单实例锁、端口和数据目录互相干扰，要求关闭全部已安装/开发态 SHIYIN AI 实例。在 Codex Desktop 会话正运行于项目应用时，强制结束该进程会中断当前任务。

## 处理方式

- 不强制结束承载当前会话的应用。
- 确认后端和桌面宿主已经生成后，使用 `tools/build-installer.ps1 -SkipBackend -SkipDesktop -SkipRuntimeSmoke` 复用产物完成安装包封装。
- 报告中明确标注本次未执行打包态运行冒烟，保留测试边界。

## 后续发布前检查

若要执行完整冒烟，应先保存工作、关闭所有 SHIYIN AI 实例，再单独运行完整 `npm run installer:build`。
