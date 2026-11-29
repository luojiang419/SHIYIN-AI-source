# 未登录画布 UI 回归需使用临时模拟接口

## 现象

直接访问正式后端的 `/static/canvas.html?id=<测试ID>` 时，认证中间件会把未登录浏览器重定向到 `/login`。改用普通静态文件服务器后，如果 `/api/canvases/<id>` 返回 404，前端又会按无效画布处理并跳回 `canvas-list.html`，无法验证画布内的右键菜单等交互。

## 原因

- 正式服务要求有效登录态。
- 画布编辑器启动时必须成功加载一个有效画布。
- 单纯托管静态文件没有画布 API，页面初始化会主动离开编辑器。

## 解决方式

UI 回归测试不要创建临时账号或污染真实数据库。启动一个仅用于本地验证的临时 HTTP 服务：

1. 正常提供仓库内 `/static/*` 文件。
2. 为 `/api/config` 返回空配置。
3. 为 `/api/canvases/<测试ID>` 返回最小 classic 画布对象。
4. 为 `/api/canvases/<测试ID>/touch` 与 `/api/canvas-assets/check` 返回最小成功 JSON。
5. 验证完成后关闭浏览器测试页和临时服务，并删除临时服务脚本。

## 验证要点

- 地址仍停留在 `canvas.html?id=<测试ID>`，未跳转到登录页或画布列表。
- `#board` 可见，`#createMenu` 中节点按钮数量符合源码。
- 使用实际右键事件验证菜单的 computed style 与 `getBoundingClientRect()`，不要只检查静态源码。
- 临时服务不得写入正式数据库、注册账号或保留测试画布。

