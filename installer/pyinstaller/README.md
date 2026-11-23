# Python 打包配置

- [canvas-backend.spec](canvas-backend.spec)：桌面后端 sidecar。
- [person-depth-worker.spec](person-depth-worker.spec)：人物深度独立运行组件。
- [video-depth-worker.spec](video-depth-worker.spec)：视频深度独立运行组件。

配置以 PyInstaller 提供的 `SPECPATH` 定位项目根目录；源码、数据输入均使用绝对路径，不依赖启动时的工作目录。正常构建继续通过 `tools/` 中的发布、安装器和组件脚本执行，无需手动复制 spec。

普通软件更新依然使用热更新流程；只有用户明确要求全量安装包时才运行安装器构建。固定模型不因目录整理重新发布。

[根目录布局](../../文档/根目录布局.md)
