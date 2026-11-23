# MiniMax 工作流图片 API

素材库角色合成使用标准 OpenAI 图片接口访问 MiniMax。家族名与具体组合分开：`qwenimg`/`qwen21`、`krea2`表示家族，`workflow:<持久ID>`精确表示模型中心的具体工作流。用户自建组合保存后可刷新目录发现。

- 读取已配置平台的 `GET /v1/models`，以 `display_name`显示名称、以`id`提交模型；通过`type=image`和`metadata.output_modalities`识别图片模型，不按名称猜测自建组合类型。
- `metadata.parameters`为JSON Schema，包含支持的步数、种子、CFG、采样器、调度器、降噪、批量、透明背景、提示词优化及分阶段参数。空值保留工作流默认值；调用级参数不修改 MiniMax 全局设置。
- `metadata.ready`、`supported`、`missing_resources`表示资源及适配状态；参考图数量按`min_request_references`/`max_request_references`约束。Krea为风格参考，Qwen为图片编辑；无风格LoRA的基础Krea组合只提供文生图。
- 时音的`/api/runtime/providers`返回脱敏模型详情，默认发现本机图片工作台；`/api/runtime/image-models/{provider_id}`主动刷新指定已保存OpenAI平台。缓存按平台ID、地址和Key指纹隔离，不把密钥或模型路径发给浏览器。
- `/api/online-image-tasks`接收`generation_parameters`对象；后端先核验目录、模型及参数，再持久化任务。JSON文生图与multipart编辑均透传参数；批量种子逐张递增，越界在入队前拒绝。图片工作流编辑失败不自动重发。

角色合成中选择“图片 API”后，从“图片模型 / 工作流”选择具体组合，再调整画幅、分辨率或自定义像素和生成参数。参考图超过模型能力时禁用生成并给出原因；不为兼容低参考数量的模型静默拼接、丢弃参考或替换模型。

第三方应用若只实现标准模型下拉，仍可使用具体模型ID；自动生成全部参数控件需要该应用读取扩展JSON Schema，或通过OpenAI SDK `extra_body`传参。MiniMax原有8192/8193兼容端口、7860主端口和`/qwen`兼容路径均保留；鉴权、队列和任务/作品归档沿用原链路。

实现、实际验收及本地安装状态见[任务321](../../../开发任务/321-MiniMax全工作流图片API与角色合成适配.md)。MiniMax完整调用示例保存在该项目的`API文档-Qwen2.1图片创作.md`中。
