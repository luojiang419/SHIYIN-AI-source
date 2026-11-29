# Windows 安装包构建：现有进程会阻断桌面冒烟测试

## 现象

执行 `tools/build-installer.ps1` 时，后端和 Tauri 桌面端已经成功构建，但 `smoke-desktop.ps1` 报错：

```text
Desktop smoke test requires all existing SHIYIN AI instances to be closed first (PID: 51340)
```

## 原因

桌面运行时冒烟测试需要启动并检查打包后的 SHIYIN AI 实例。为避免与现有实例共享端口、锁定资源或混淆进程状态，脚本主动拒绝在已有实例运行时继续。

## 处理方式

不强制终止用户正在运行的实例，复用已完成的后端和桌面产物，执行：

```powershell
powershell -ExecutionPolicy Bypass -File tools/build-installer.ps1 -SkipBackend -SkipDesktop -SkipRuntimeSmoke
```

随后单独运行 `tools/verify-installer-artifact.ps1 -Version <版本>`，确认安装器文件、版本、大小、签名状态和 SHA-256。

## 后续建议

若需要完整运行时冒烟，应先由用户保存工作并关闭所有 SHIYIN AI 实例，再执行不带 `-SkipRuntimeSmoke` 的构建流程。
