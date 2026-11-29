# Topaz 超宽输出需避开 H.264 NVENC 宽度上限

## 现象

Topaz 已完成逐帧增强，但 FFmpeg 末尾出现：

```text
No accelerated colorspace conversion found from yuv420p to rgb48le
Width 7680 exceeds 4096
No capable devices found
```

## 判断

- `No accelerated colorspace conversion` 是 swscale 的性能警告，不是本次失败根因。
- 真正致命错误是当前显卡 H.264 NVENC 编码器不接受大于 4096 的宽度。
- 不能因为 GPU 支持 H.264 NVENC 就假定它支持 8K H.264；必须按本机能力与目标分辨率选择编码器。

## 处理

- 默认使用自动编码策略。
- 最终最大边不超过 4096：H.264 NVENC。
- 最终最大边超过 4096：H.265/HEVC NVENC。
- 用户强制 H.264 超限时，在耗时模型处理前直接拒绝并给出可操作提示。
- 错误展示过滤重复颜色转换警告，保留编码器限制和设备能力信息。

## 验证

在 Topaz 自带 FFmpeg 上执行 7680×4320 单帧 `hevc_nvenc` 编码探针，返回码 0。
