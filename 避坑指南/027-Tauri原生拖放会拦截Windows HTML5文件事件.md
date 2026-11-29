# 027 - Tauri 原生拖放会拦截 Windows HTML5 文件事件

## 现象

浏览器测试中参考素材面板的 `dragenter`、`dragover`、`drop` 和上传链路全部通过，但从 Windows 资源管理器向桌面软件拖入图片时，面板没有高亮也没有收到文件。

## 根因

Tauri 2 的 Webview 默认启用原生拖放处理器。在 Windows 上，Wry 会让原生处理器接管并消费 WebView2 文件拖放，再转换成 Tauri `DragDropEvent`。

如果应用没有处理 Tauri 原生 `DragDropEvent`，同时前端依赖 HTML5 `DataTransfer.files`，文件事件就会在桌面壳层丢失。页面内部通过 JavaScript 合成的 `DragEvent` 不经过操作系统和 Tauri，因此会产生“浏览器冒烟通过、桌面真实拖放失败”的假阳性。

## 正确做法

当前项目的上传、MIME 回退和面板命中逻辑都在前端，应在创建 Windows WebView 窗口时调用：

```rust
.disable_drag_drop_handler()
```

这样 WebView2 才会把资源管理器文件作为标准 HTML5 拖放事件交给页面。

## 后续约束

1. 只要前端使用 `DataTransfer.files/items` 接收本地文件，桌面窗口构建链必须保留 `disable_drag_drop_handler()`。
2. 增加源码测试锁定该配置，避免桌面壳重构时被误删。
3. 页面合成 `DragEvent` 只能验证前端接收和上传逻辑，不能证明 Windows 到 WebView2 的真实入口可用。
4. 发布前至少进行一次打包桌面程序的资源管理器人工拖放验收；若将来改用 Tauri 原生 `DragDropEvent`，必须同时实现坐标命中、iframe 路由和路径上传桥接，不能让两套方案各做一半。
