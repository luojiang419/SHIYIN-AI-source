# 反向 Loopback 接收器需要原始 ZIP 与 CORS

## 问题

浏览器从 SHIYIN-AI 页面跨源访问本机 filmstoryboard 时会触发 CORS 预检。如果接收端只支持 multipart，或没有处理 `OPTIONS`，自动发送会在浏览器中失败。

## 解决

- 接收协议固定为 `Content-Type: application/zip`，请求体直接传完整 ZIP 字节。
- 接收器统一返回 `Access-Control-Allow-Origin: *`、允许 `GET,POST,OPTIONS` 和 `Content-Type`。
- 前端自动发送失败必须回退下载，不能让桥接包在网络异常时丢失。

## 后续注意

当前接收器随 StoryboardPage 启停；若要覆盖全应用页面，应上移到应用级生命周期，并继续保持端口占用和 Provider 初始化容错。
