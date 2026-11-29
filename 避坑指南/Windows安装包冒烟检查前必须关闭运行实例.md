# Windows 安装包冒烟检查前必须关闭运行实例

## 现象

`npm run installer:build` 已完成 PyInstaller 与 Tauri release，但在桌面冒烟检查阶段失败，并提示 `Desktop smoke test requires all existing SHIYIN AI instances to be closed first`。

## 原因

冒烟脚本需要验证新构建的单实例行为、主进程存活及后端随父进程退出。已有安装版或开发版 SHIYIN AI 实例会占用单实例锁，使这组检查无法判定新构建是否通过。

## 处理方式

先用进程路径核验占用 PID 确实属于 SHIYIN AI，再关闭该实例后重跑安装包脚本。不要直接结束不相关的同名或 WebView 进程。

## 本次结果

首次构建被 PID 39064（`D:\Program Files\SHIYIN AI\SHIYIN AI.exe`）阻断；核验后关闭该实例，第二次构建的启动、内存、单实例、后端退出和数据目录冒烟均通过，安装包成功生成。
