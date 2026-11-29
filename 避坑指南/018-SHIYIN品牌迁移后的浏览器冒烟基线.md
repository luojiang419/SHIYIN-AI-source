# SHIYIN 品牌迁移后的浏览器冒烟基线

## 问题一：旧 smoke 仍注入并断言 GRSAI

### 现象

产品已移除 GRSAI 内置平台后，浏览器 smoke 显示“没有可用的图片编辑模型”，并在脚本断言“唯一平台必须是 Grsai”处失败。

### 原因

`tools/browser-smoke-server.ps1` 仍只注入 `GRSAI_API_KEY`，`tools/smoke-ecommerce-browser.py` 也写死了 `grsai`、`gpt-image-2-vip` 和旧模型数量。产品逻辑正确，测试夹具未随品牌/平台迁移更新。

### 解决

- 隔离服务改为临时注入 `API_PROVIDER_SHIYING_KEY`。
- smoke 断言改为唯一可选平台 `shiying`、模型 `gemini-3-pro-image-preview`。
- 新增品牌标题、参考图裁切、版本切换、删除至一个参考框和刷新持久化断言。

### 后续规避

移除或替换内置平台时，必须同时搜索 smoke 服务的环境变量和浏览器断言，不能只更新产品代码与单元测试。

## 问题二：桌面 bootstrap 令牌只能使用一次

### 现象

同一隔离服务连续运行第二次浏览器 smoke 时，页面停在 `/api/auth/bootstrap`，等待主界面超时。

### 原因

桌面启动令牌是一次性令牌，第一次成功鉴权后再次使用会返回“桌面启动令牌无效或已使用”。这不是页面加载或裁切逻辑故障。

### 解决

- 每次完整浏览器 smoke 前重新启动 `tools/browser-smoke-server.ps1`，生成新的隔离会话。
- 超时错误附带当前 URL、标题、文档状态和页面正文摘要。
- Chrome DevTools 仅连接 URL 属于当前本地服务端口的 page target，避免误连新标签页。

### 后续规避

需要复跑时先执行 `browser-smoke-server.ps1 -Stop` 再启动；不要在已消费令牌的服务进程上反复调用 bootstrap。
