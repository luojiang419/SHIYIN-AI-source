# 可灵 CLI skill 来源说明

2026-10-13 增补：通过 npm 官方注册表核对 CLI 中国区/海外区 0.2.1；真实 `--help` 与已授权 `who_am_i` 确认新增 `omni_ref_video`。4.0 Flash 全能参考入口声明 image_1 … image_10、video_1 … video_5、素材总数上限15，并使用图片N/视频N引用；同模型的 image_to_video 入口仅支持 first_image。画布需区分两个入口，不得以单首帧入口限制代替模型整体能力。

截至 2026-08-29，可灵公开站点提供了最新的 **Kling 3.0 Prompt Syntax 2.0**、VIDEO 3.0 / 3.0 Omni 使用指南和提示词教学，但未发现可直接下载、版本化的官方 `SKILL.md` 包。当前 `SKILL.md` 是根据这些可灵官方指南整理的本地适配器，**不是冒充官方发布的 skill 文件**：

- 最新语法与 Omni 引用标签：https://kling.ai/blog/kling-3-prompt-syntax-omni-reference-tags-video-physics
- 官方指南：https://kling.ai/quickstart
- 官方提示词指南：https://kling.ai/blog/kling-ai-prompt-guide
- 官方运镜指南：https://kling.ai/blog/kling-ai-camera-control-video-guide

如果后续获得可灵官方 skill 包，只需替换本目录文件；后端会自动读取替换后的完整内容。
