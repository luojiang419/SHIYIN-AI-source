# 054-浏览器视觉验证一次性令牌与 Profile

## 问题

使用 `tools/browser-smoke-server.ps1` 启动临时桌面服务后，`browser-smoke-token` 属于一次性 bootstrap 令牌。若第一次 Chrome profile 已经消费过该令牌，后续再用新的 profile 打开同一个 bootstrap URL，页面会进入 `/pair` 配对页，导致等待 `window.EcommerceStudio`、控件 DOM 或样式计算一直超时。

## 现象

- 页面诊断显示：
  - `href` 为 `http://127.0.0.1:<port>/pair`
  - `title` 为 `Canvas 设备配对`
  - `hasStudio` 为 `false`
- 完整浏览器烟测或自定义 CDP 验证可能卡在等待电商页能力数据、控件节点或 `EcommerceStudio`。

## 规避方式

- 每次使用全新 Chrome profile 做验证时，也启动全新的 smoke server，让 bootstrap token 只消费一次。
- 浏览器验证建议拆成三步执行：
  1. 启动 `tools/browser-smoke-server.ps1 -Port <port>` 并确认 `/api/health`。
  2. 启动 Chrome 访问 bootstrap URL，等待跳出 `/api/auth/bootstrap` 且不在 `/pair` 后，再导航到目标页面。
  3. 验证完成后运行 `tools/browser-smoke-server.ps1 -Stop`。
- 若只是验证 CSS 几何，不要等待完整能力数据；页面初始化并出现目标 DOM 后即可读取 computed style 和 `getBoundingClientRect()`。

## 本次处理

- 重新启动新的临时 smoke server。
- 使用一次新的 Chrome profile 消费 bootstrap token。
- 等登录跳转完成后再导航到 `/static/ecommerce.html`。
- 成功验证对比拖杆箭头中心偏差 `x=0px / y=0px`，添加参考图按钮最终为 `display:flex; align-items:center; justify-content:center`。
