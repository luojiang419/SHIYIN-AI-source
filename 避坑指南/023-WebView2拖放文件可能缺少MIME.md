# 023 - WebView2 拖放文件可能缺少 MIME

## 现象

网页文件选择器可以上传图片，但从 Windows 资源管理器直接拖入 WebView2 时没有反应；`drop` 事件可能已经触发，却被前端类型校验过滤。

## 根因

WebView2/Explorer 组合下，`DataTransfer` 中合法本地文件的 `File.type` 可能是空字符串；另外部分环境只在 `DataTransfer.items` 中提供可用文件对象。只判断 `image/png` 等 MIME，或只读取 `dataTransfer.files`，都会产生假阴性。

## 正确做法

1. MIME 存在时按白名单判断。
2. MIME 为空时才回退到图片、视频和音频扩展名判断。
3. 合并读取 `dataTransfer.files`、`items.getAsFile()` 与目录 entry，并去重。
4. 同时监听 `dragenter` 和 `dragover`，两处都调用 `preventDefault()`。
5. 自动化必须包含一个 `type: ''` 的真实 File 拖放样本，至少覆盖一个视频文件。

不要对非空但错误的 MIME 直接按扩展名放行，否则会削弱上传边界。
