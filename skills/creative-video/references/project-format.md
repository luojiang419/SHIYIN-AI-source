# 项目格式与命令

将计划写成 UTF-8 JSON；相对资源路径以计划文件所在目录为基准。所有命令通过技能绝对路径的 `scripts/run.py` 运行，作品放在技能目录之外。

```json
{
  "title": "自然中的灵感",
  "style": "sand",
  "sand_transition": "overlap",
  "transition_seconds": 1.6,
  "width": 1280,
  "height": 720,
  "fps": 24,
  "voice": "zh-CN-XiaoxiaoNeural",
  "rate": "+0%",
  "voice_enabled": true,
  "shots": [
    {
      "id": "shot-001",
      "prompt": "辽阔原野中的一片叶子，清楚轮廓与层次，构图平衡，无文字",
      "narration": "灵感来自自然，创意由此诞生。",
      "duration": 6,
      "references": []
    }
  ]
}
```

- `style`：`whiteboard` 或 `sand`。宽高用偶数；16:9 建议 1280×720 或 1920×1080，竖版可用 720×1280。
- `sand_transition` 默认 `overlap`：旧幕粒子缓慢散出，下一幕实际积沙和手势同时渐入，无空台停顿。`transition_seconds` 默认 1.6；短镜头会限制交叠长度，防止覆盖整幕。名义镜头时长与语音起点不因交叠而缩短，新幕动作提前启动后单调平滑接回本幕时钟。用户明确需要先清空的独立分幕时可选 `clear`。
- `image`：可选已有图片路径，初始化时复制并保留原件；不需要生成的镜头使用此字段。`references` 支持路径数组，或 `{"path":"产品.png","role":"product","instruction":"保留领口与版型"}` 对象数组。角色可选 identity/product/scene/style/source/reference；角色与说明随图片交给软件，不把风格参考默认用于替换产品。
- `duration`：镜头最短时长；配音更长时自动延长。可选 `target_duration` 固定全片时长；无法容纳真实配音时返回可恢复错误。
- `audio`：可选完整旁白路径，复用原音；`music`：可选 BGM 路径；`music_volume` 默认 0.12。不会调用外部音乐生成器。
- `narration`：配音与字幕的确认文本；微软返回的句边界用于字幕时序，缺少边界时按该镜头真实语音时段出字幕。
- `voice_enabled=false`：关闭新配音。SRT 仍可保留旁白文字；有导入音频时直接使用。
- 本地渲染器独立提取图片轮廓与连续笔迹，不需要图片模型输出图层。镜头内的自动绘制顺序不是人类绘画顺序的严格复现；精细叙事宜拆镜头。

命令顺序：

```text
python scripts/run.py doctor --start-app
python scripts/run.py init --plan <计划.json> --project <作品目录>
python scripts/run.py images --project <作品目录>
python scripts/run.py approve --project <作品目录>
python scripts/run.py voice --project <作品目录>
python scripts/run.py preview --project <作品目录>
python scripts/run.py render --project <作品目录>
```

`status --project` 读取项目；`images --shot shot-001 --regenerate` 只重绘指定镜头；`render --no-subtitles` 只保留独立字幕；`--no-hands` 可隐藏手部。渲染片段由图片内容、风格和编码参数生成缓存键；重试合成不会再次出图或配音。

第一次执行可能需要安装 Python 依赖与系统 FFmpeg。启动器将依赖装入用户目录独立 venv；已有环境满足依赖时直接使用当前解释器。FFmpeg/FFprobe 需要在 PATH，或位于 `SHIYIN_AI_HOME/app/runtime/bin`。

交付：`outputs/creative-video.mp4`、`subtitles.srt`、`cover.jpg`、`contact-sheet.jpg`、`delivery.json`；图片、音频和项目计划保存在作品目录，技能升级不会覆盖。
