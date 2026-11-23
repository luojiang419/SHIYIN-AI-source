# 图片工具接入

## 默认：本机 SHIYIN AI

用户打开并登录软件、配置至少一个可用图片平台即可；语言模型本身无需生图能力。运行 `doctor --start-app` 探测，必要时指定 `--shiyin-root <安装目录>` 或环境变量 `SHIYIN_AI_HOME`。

适配器仅连接 loopback，使用同一系统用户正在运行的软件进程。启动令牌只用于本机已有 bootstrap 交换 Cookie，Cookie 只保存在内存；不从数据文件导出图片 API Key，不请求管理员配置接口。调用 `/api/runtime/providers` 读取无密钥模型目录、`/api/canvas-image-tasks` 提交及查询任务；空 provider/model 交由软件按配置与个人偏好选择。

软件未登录、默认平台不可用、余额不足或参考图模型不支持时，展示真实错误并保留项目；不能用其他账号、其他平台余额或无关服务绕过。旧安装版接口不兼容时提示更新软件，或使用明确配置的直接模式。

## 可选：用户自行配置的直接接口

未安装 SHIYIN 时，可使用 OpenAI 兼容的文生图接口。用户在自己的环境设置 `CREATIVE_VIDEO_IMAGE_API_KEY`，通过 `--api-base https://供应商地址/v1 --model 图片模型名 --backend direct` 调用。不要将 Key 写入计划、技能或上传魔搭。

此模式首版只支持 `/images/generations` 文生图及 `b64_json`/HTTPS 图片结果，默认请求 1024×1024；其他画幅需在该服务支持后扩展。参考图编辑或指定画幅请优先使用软件适配器。不能拿聊天模型名称充当图片模型。不同供应商兼容程度不同，未联调的服务不宣称可用。
