# FFmpeg 进度协议的 N/A 不是任务失败

## 现象

Topaz FFmpeg 已正常处理视频，但节点很快报错：

```text
invalid literal for int() with base 10: 'N/A'
```

同时输出目录可能出现完整但未正式交付的 `.topaz-part-*.mp4`。

## 根因

FFmpeg `-progress pipe:1` 在初始化编码器或尚无时间戳时，会合法输出：

```text
out_time=N/A
out_time_ms=N/A
out_time_us=N/A
speed=N/A
```

这些值代表“当前未知”，不代表编码失败。直接执行 `int('N/A')` 或 `float('N/A')` 会让应用层提前退出，而 FFmpeg 子进程可能仍在运行并继续写文件。

## 正确处理

- 所有外部媒体元数据必须通过有限数值解析器，拒绝 `N/A`、`NaN`、无穷大和非法字符串。
- `out_time_us` 无效时尝试 `out_time_ms`；仍无效则本次进度按 0 处理，不中止任务。
- `frame`、`fps` 无效时显示 0，等待后续进度更新。
- `progress=end` 应直接视为 100%。
- FFprobe 流级时长为 `N/A` 时回退容器级时长。
- 应用异常或取消时，必须先 `terminate + wait`，超时后 `kill + wait`，最后才能删除临时输出。

## 真实验证

对 1056×608、4.458333 秒的实际输入运行 Topaz prob-4 2×：初期连续出现 `out_time_us=N/A`，修复后共处理 13 个进度块，FFmpeg 返回 0，成功输出 2112×1216、4.458333 秒视频。
