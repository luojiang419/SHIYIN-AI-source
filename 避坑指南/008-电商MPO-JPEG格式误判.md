# 电商 MPO/JPEG 格式误判

## 现象

浏览器能够正常预览 `.jpg`，提交“一键换衣”时后端却提示 `garment 不是有效的 PNG、JPEG 或 WebP 图片`。

## 原因

部分相机 JPEG 是 MPO（Multi-Picture Object）容器。它仍以 JPEG 编码主图，Pillow 可以正常 `verify()`，但 `Image.format` 返回 `MPO` 而不是 `JPEG`。如果白名单只含 `PNG/JPEG/WEBP`，就会误拒绝有效图片。

另一个相似场景是上传接口只信任扩展名和浏览器 MIME，损坏或伪装的图片会先保存，直到电商任务阶段才暴露问题。

## 处理

- 电商输入格式映射将 `MPO` 视为 `image/jpeg`。
- 仍要求扩展名属于 `.png/.jpg/.jpeg/.webp`，并执行 Pillow 尺寸读取和 `verify()`；损坏图片不放宽。
- 回归测试使用 Pillow 动态生成双帧 MPO，确保它能作为 garment 通过并被规范化为 `image/jpeg`。

## 避免复发

校验“JPEG”时不要只比较 `Image.format == "JPEG"`。应区分“有效 JPEG 编码族”和“不受支持的图片格式”，同时保留真实像素解码校验。
