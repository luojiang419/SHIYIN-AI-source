# 035 - 浏览器验证桌面 Token 只可消费一次

## 问题

用 `tools/browser-smoke-server.ps1` 启动隔离浏览器验证服务后，访问：

```text
/api/auth/bootstrap?token=browser-smoke-token
```

会消费一次桌面配对 token 并写入 HttpOnly 会话 cookie。若同一个 smoke 服务下再次用新的 Chrome profile 访问同一个 bootstrap token，页面会被引导到 `/pair`，导致验证脚本读不到目标页面 DOM。

## 本轮表现

第二版一键换衣视觉验证脚本重复新开 profile 并再次访问 bootstrap，结果最终页面是：

```text
http://127.0.0.1:3118/pair
```

因此 `#ecommercePage`、`.ec-tryon-studio` 等节点全部为空，验证结果无效。

## 解决方法

两种方式都可以：

1. 重启 `browser-smoke-server.ps1`，拿新的服务状态和 token。
2. 同一个 Chrome profile / 同一个浏览器会话只访问一次 bootstrap，之后复用已写入的 cookie 跑多个视口。

本轮最终采用第 2 种方式：

```text
先访问 /api/auth/bootstrap?token=browser-smoke-token
同一浏览器会话内依次验证 desktop 和 narrow
```

最终验证结果：

```text
desktop: className=ec-page is-try-on, errors=[]
narrow: className=ec-page is-try-on, errors=[]
```

## 后续注意

- 看到验证结果停在 `/pair` 时，先检查是否重复消费了桌面 token。
- 不要把 `/pair` 下的 DOM 空结果误判成页面布局失败。
- 浏览器视觉脚本建议记录最终 `location.href`，避免路由带偏后还继续断言。
- 停止 smoke 服务后若立即清理 `.build/browser-smoke-*`，日志文件可能还会被进程短暂占用；等待 1-2 秒后重试清理即可。
