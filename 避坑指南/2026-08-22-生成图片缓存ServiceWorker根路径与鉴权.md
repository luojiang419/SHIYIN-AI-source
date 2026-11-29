# 生成图片缓存 Service Worker 根路径与鉴权

## 问题

第一次实现时将 Service Worker 路由加入了后端，但未加入 `PUBLIC_HTTP_PATHS`。由于浏览器注册 Service Worker 时可能没有账号会话，测试访问 `/media-cache-sw.js` 返回 401，导致缓存层无法安装。

## 解决

- 将脚本放在 `static/media-cache-sw.js`，但通过后端根路由 `/media-cache-sw.js` 提供。
- 设置 `Service-Worker-Allowed: /`，让它可以接管 `/output/`、`/assets/output/` 等生成图片路径。
- 将 `/media-cache-sw.js` 加入公开路径白名单；脚本本身不暴露用户数据，只提供缓存逻辑。
- 生成图片响应仍由现有账号鉴权保护，Service Worker 只缓存当前浏览器已成功获取的同源 `image/*` 响应。

## 验证

`tests/test_generated_image_browser_cache.py` 验证状态码 200、响应头作用域和缓存过滤规则。
