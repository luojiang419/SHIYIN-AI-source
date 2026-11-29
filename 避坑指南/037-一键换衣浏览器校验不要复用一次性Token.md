# 037-一键换衣浏览器校验不要复用一次性Token

## 问题现象

一键换衣页面做 headless 浏览器校验时，第一次 Chrome Profile 已经消费了 `browser-smoke-token`。如果不重启 `tools/browser-smoke-server.ps1`，再用新的 Chrome Profile 打开同一个 bootstrap URL，会跳转到 `/pair` 配对页，导致等待 `window.EcommerceStudio` 超时。

## 触发条件

- 使用 `tools/browser-smoke-server.ps1` 启动桌面模式烟测服务。
- 第一次浏览器校验已经访问 `/api/auth/bootstrap?token=browser-smoke-token`。
- 第二次校验换了新的 Chrome Profile，但复用同一个 token。

## 正确处理

重跑浏览器校验前先重启烟测服务，拿到新的可消费 token：

```powershell
powershell -ExecutionPolicy Bypass -File tools\browser-smoke-server.ps1 -Stop
powershell -ExecutionPolicy Bypass -File tools\browser-smoke-server.ps1 -Port 3128
```

然后再启动新的 headless Chrome。不要在新 Profile 中复用旧 bootstrap URL。

## 本轮处理结果

重启烟测服务后，定制一键换衣堆叠候选校验通过：

- 两张模特与两张上装均形成堆叠候选。
- 滚轮与键盘左右键切换生效。
- LookBoard 与当前候选同步。

## 关联记录

同类问题见 `避坑指南/035-浏览器验证桌面Token只可消费一次.md`。
