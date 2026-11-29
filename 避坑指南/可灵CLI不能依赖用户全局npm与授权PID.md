# 可灵 CLI 不能依赖用户全局 npm 与授权 PID

## 问题表现

开发机能够使用可灵，安装用户选择可灵时却无法打开授权页面；界面有时提示已打开，但没有可见浏览器。

## 根本原因

旧环境解析要求系统 Node/npm/kling 全部存在；安装器没有携带它们。登录用 Popen 后丢弃 stdout/stderr，只凭 PID 声称浏览器成功打开，网络失败、端口冲突和浏览器打开失败都不可见。

## 正确解决方案

官方 CLI 0.1.3 是包含依赖的单文件入口，可携带独立 Node 执行；用官方 tarball 与 SHA-512、Node ZIP 与 SHA-256，构建阶段准备到 app/runtime/kling。不要把 npx 当成无 npm 方案，不拷贝开发者凭据或全局 npm 配置。

官方 login 保持原 OAuth/PKCE 流程，捕获允许域名的授权 URL，监测退出/超时，错误只归类不回传 token 或原始日志。备用入口通过本机管理员 API 调用系统浏览器，避免仅依赖桌面 WebView 的 target=_blank。

## 验证方法

- 清空 PATH、独立 KLING_HOME、中文和空格路径，执行两区 --version 和全新账号 who_am_i。
- 模拟浏览器启动失败、网络错误、重复点击与超时，检查备用链接、自动刷新、权限边界。
- 运行 tests/test_kling_portable_runtime.py 与 tests/support/kling_login_ui_check.cjs。

## 影响模块

canvas_core/kling_cli.py、kling_runtime.py、kling_login.py、可灵 API、视频节点连接面板、Windows 安装器构建。
