# Playwright 任务接口通配符遗漏子路径

## 问题表现
分镜浏览器回归提交成功，但任务一直等待。POST 被 mock，GET 轮询没有进入 route 回调。

## 触发条件与根本原因
当前 Playwright 运行环境下，`**/api/canvas-image-tasks**` 未覆盖 `/api/canvas-image-tasks/<id>` 子路径；漏出的 GET 到达隔离 fixture，取得不含 status 的通用 JSON，页面继续轮询。

## 无效尝试
延长等待不会修复匹配。保存请求实际已返回 200，不是画布保存阻塞。

## 正确解决方案
使用明确的正则匹配根接口、单任务路径及可选查询串：`/\/api\/canvas-image-tasks(?:\/[^/?]+)?(?:\?.*)?$/`。同时验证请求和轮询都进入 mock。

## 验证方法
运行 tests/support/film_storyboard_ui_check.cjs，双画布生成、失败重试、保存刷新恢复全部完成，页面错误为 0。

## 如何避免
不要假定尾部相连的 ** 能匹配所有子路径；任务 API mock 要覆盖根 POST 和带 ID 的 GET。

## 影响模块
分镜浏览器测试；产品生成实现无需修改。
