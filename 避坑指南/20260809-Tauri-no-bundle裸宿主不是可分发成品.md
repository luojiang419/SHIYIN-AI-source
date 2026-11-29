# Tauri `--no-bundle` 裸宿主不是可分发成品

## 问题现象

`tauri build --no-bundle` 成功生成 `src-tauri/target/release/SHIYIN-AI.exe`，但直接双击后程序立即退出，用户看到的表现是“安装包或当前构建无法运行”。

## 根因

该 exe 只是 Tauri 桌面宿主，并不包含项目运行所需的完整目录：

- `app/backend/canvas-backend/canvas-backend.exe` 后端侧车；
- `app/web` 前端静态资源；
- 安装器创建的数据目录、快捷方式和卸载信息。

因此“Rust/Tauri 编译成功”不等于“可分发版本可以运行”。同一宿主放入完整的安装器分阶段目录后可以正常启动，证明问题不在宿主二进制本身，而在交付物不完整。

## 解决方式

- 内部裸宿主命令改名为 `desktop:host-build`，只供安装器流水线调用。
- 默认 `desktop:build` 改为构建完整安装包。
- 在 Inno Setup 封包前，对完整分阶段目录执行桌面启动冒烟，验证后端健康、静态资源、单实例、数据目录与父进程退出清理。
- 安装器生成后静默安装到隔离目录，再对真实安装目录执行同一套运行冒烟。

## 后续规避

- 不向用户交付 `src-tauri/target/release/SHIYIN-AI.exe`。
- 对外只交付 `dist/installer/SHIYIN-AI-Setup-<version>.exe`。
- 构建准入必须包含“完整目录实际启动”，不能只检查文件存在、版本号或编译退出码。

