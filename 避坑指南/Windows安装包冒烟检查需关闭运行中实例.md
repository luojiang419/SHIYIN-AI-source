# Windows 安装包冒烟检查需关闭运行中实例

## 现象

执行 `tools/build-installer.ps1 -IncrementVersion` 时，后端和 Tauri 宿主均已成功编译，但 `smoke-desktop.ps1` 因检测到已运行的 SHIYIN AI 进程而中止，提示需要先关闭所有现有实例。

## 原因

桌面冒烟脚本会启动待验收的打包目录，并要求系统中不存在其他 SHIYIN AI 实例，避免端口、单实例锁和父子进程退出测试互相干扰。本次检测到旧版安装目录中的 `SHIYIN AI.exe`（PID 9444，版本 1.0.216）。

## 处理方式

1. 优先让用户关闭正在使用的 SHIYIN AI 窗口，再重新执行完整构建。
2. 若只需交付安装包且不能中断用户进程，可复用已经成功生成的后端/Tauri 产物，使用 `-SkipBackend -SkipDesktop -SkipRuntimeSmoke` 完成静态资源校验和 Inno Setup 打包。
3. 交付时必须明确说明运行时冒烟检查未执行，不能将其描述为完整运行时验收通过。

## 预防

打包前先检查 `Get-Process -Name 'SHIYIN AI'`；构建机或发布机应保持 SHIYIN AI 全部退出后再运行完整打包流程。
