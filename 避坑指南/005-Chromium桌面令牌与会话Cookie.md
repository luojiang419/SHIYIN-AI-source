# Chromium 桌面令牌与会话 Cookie

## 2026-10-20：桌面记忆不得按 loopback 识别

- 表现：Web 注册或登录偶尔影响桌面下次恢复的账号。本机代理会让远端请求也显示为 `127.0.0.1` / `::1`。
- 根因：desktop 运行模式与 loopback 只是部署信息，不能证明请求来自桌面宿主；唯一 `desktop_login` 被 Web 登录覆盖，bootstrap 又优先采用通用账号 Cookie。
- 处理：宿主以每进程随机凭据交换独立运行 Cookie，桌面账号与 Web 账号分开保存 Cookie，HTTP/WebSocket 使用同一选择函数；运行凭据失效或账号 Cookie 丢失时禁止回退为 Web 账号。只有主动登录可更新记忆。首次迁移更换独立桌面会话，防止旧 Web 退出撤销桌面记忆。
- 验证：修复前同一本机代理注册流程恢复 `WebAccount`，修复后恢复 `DesktopOwner`；25 项账号相关回归、9 项实际浏览器流程、Rust 编译检查通过。见 `开发任务/260-桌面账号与Web登录隔离.md`。
- 当前桌面模式凭据交换在进程生命周期内可重复，避免一次性令牌窗口耗尽；source 模式保留有限重放校验。下面的一次性令牌记录是旧版本行为，不能据此取消宿主身份校验。

## 现象

使用多个 `chrome --headless --dump-dom` 进程做浏览器冒烟时，第一个进程成功消耗桌面启动令牌，第二个进程访问受保护静态页却被重定向到设备配对页。

## 原因

桌面启动令牌是一次性的；`/api/auth/bootstrap` 设置的是浏览器会话 Cookie。每个 headless 命令退出后会话 Cookie 随进程结束，不能靠同一用户目录在新进程中恢复。

## 解决

新增 `tools/smoke-ecommerce-browser.py`：保持单个 Chromium 进程存活，通过 DevTools Protocol 先完成 bootstrap，再在同一会话内导航、执行交互断言和截图。

## 后续规避

- 一次性桌面令牌只能消费一次。
- 需要跨页面的浏览器测试必须复用同一个浏览器进程和会话。
- 不要为了测试便利把桌面 bootstrap Cookie 改成长期 Cookie。
