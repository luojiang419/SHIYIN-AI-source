# 浏览器验证每个新 Profile 需要新 Bootstrap 令牌

## 问题

桌面隔离服务的 `/api/auth/bootstrap?token=...` 是一次性令牌流程。完整浏览器冒烟脚本启动 Chrome 后会消费该 token 并写入当前浏览器 profile 的 cookie。

如果随后再用一个全新的 Chrome profile 复用同一个服务和同一个 token，页面会被导向 `/pair`，表现为等待 `window.EcommerceStudio`、能力接口或静态页面加载超时。

## 正确做法

1. 每个新 Chrome profile 对应一个新的隔离服务实例，或复用已经完成 bootstrap 的同一个 profile。
2. 聚焦 CDP 验证如果要连续重跑，先执行：

```powershell
powershell -ExecutionPolicy Bypass -File tools\browser-smoke-server.ps1 -Stop
powershell -ExecutionPolicy Bypass -File tools\browser-smoke-server.ps1 -Port 目标端口
```

3. 不要把 `/pair` 超时误判为页面功能损坏。先检查诊断里的 `href`，如果是 `/pair`，就是认证状态问题。

## 本次记录

本次在完整冒烟脚本后又启动新的 Chrome profile 做聚焦电商页检查，第一次被导向 `/pair`。重启隔离服务后，聚焦检查通过。

