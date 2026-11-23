# MiniMax 工作台共享 Key 与本地算力接入

- 当前状态：适配实现、协议联调和界面验证完成，随本文提交。
- 下一步：配置工作台主服务地址与共享 Key，即可实测 GPU 生成；本次未发布热更新。
- TODO：无实现待办；真实 GPU 生成未执行。
- 最近验证：扩展回归 101 项通过；随后新增来源校验用例后，适配专项 8 项通过。跨项目真实路由联调与浏览器模型拉取/分类/保存均通过；实机 7860 的节点信息、模型列表与配置接口均返回 200。
- branch：`fix/minimax-local-compute-api`；起点 commit：`6f24d5b2`；交付提交包含本文。
- 验证限制：真实 GPU 生成未执行；完整生成链路联调使用真实 API/鉴权与隔离密钥库，仅替换算力输出，不调用 GPU。实机 7860 已完成只读接口检查。

## 接口证据与验收

来源：`G:/app/minimax/app/image_studio.py`、`qwen_api.py`、`qwen_keys.py`、`h3_key_auth.py`，以及 `tests/test_h3_shared_keys.py`。不修改该项目或读取用户明文密钥。

- Bearer Key 形如 `sk-shiying-…`，图片和 H3 共用；H3 旧客户端仍可免 Key，显式错误 Key 必须报错。
- `/v1/models` 和 `/qwen/v1/models` 返回模型 `type`、`metadata.output_modalities` 和 `metadata.protocol`。Qwen 使用 OpenAI Images；`minimax-h3` 使用原生 `/api/generate`、`/api/jobs/{job_id}`、`/api/jobs/{job_id}/download`。
- 图片的 URL 结果需要同 Key 下载；优先使用 `b64_json`，避免浏览器丢失认证。
- 主端口根地址与 `/v1` 接入均应支持同一配置选择图片或视频；`/qwen/v1` 图片兼容入口不得被误用于 H3 任务。
- 保持原有 MiniMax H3 内置平台与其他平台的行为兼容，不写入密钥或真实用户配置。

## 完成内容

- `main.py`：模型分类优先使用服务端类型与输出模态，正确识别 `minimax-h3`；混合平台按所选模型路由至原生 H3，保留其他视频模型路由。
- H3 请求自动去除 `/v1`、`/qwen/v1` 等图片入口后缀，提交和查询使用当前平台 Key；结果从受保护的任务下载接口带同一 Key 保存。本地旧调用可继续不传 Key，下载失败不会把受保护远程地址误当成本地成功。
- Qwen 文生图和图生图请求 `b64_json`；兼容旧 URL 返回时由后端带 Key 下载，并校验来源，浏览器无需访问上游受保护 URL。
- 经典画布、智能画布识别自定义平台中的 H3 模型，启用 H3 参数和音视频参考；状态检查使用所选平台地址与 Key，不再依赖内置平台状态。
- 两个画布页面已更新脚本缓存参数，未递增正式版本。

## 验证与复现

- `python -m pytest tests/test_minimax_workbench_api.py tests/test_minimax_h3_video.py tests/test_minimax_h3_canvas_frontend.py tests/test_minimax_h3_smart_canvas_frontend.py tests/test_canvas_video_task_recovery.py tests/test_api_base_url.py tests/test_minimax_h3_provider_migration.py tests/test_canvas_film_nodes.py -q --tb=no`：101 passed。随后补充跨来源 Key 拦截用例，单独运行适配专项：8 passed。
- `python tests/support/minimax_workbench_source_check.py G:/app/minimax`：真实 `/v1/models`、`/v1` 和 `/qwen/v1` 文生图/图生图、H3 提交/轮询/带认证下载通过；错误 Key 返回 401。所有数据库、密钥、任务和输出均为临时测试数据，未访问用户密钥库，未启动 GPU。
- `node tests/support/minimax_workbench_ui_check.cjs`：共享 Key 输入、模型拉取、图片/视频分类、聊天列表为空及保存双模型配置通过；无页面脚本异常。截图和报告保存在 `.codex-tmp/minimax-workbench-ui/`。
- 实机 `http://127.0.0.1:7860`：`/api/node-info` 返回 `minimax-compute-node`，`/v1/models` 返回 `qwen-image-2.1-UC-Q6_K.gguf`（image）和 `minimax-h3`（video），当前解析器分类正确；`/api/config` 返回 82 个分辨率预设。以上均为只读请求，未创建真实生成任务。
- Python 编译、JavaScript 语法和 `git diff --check` 通过。

## 接入方式

在 API 设置中使用“OpenAI 直连”，地址填写工作台**主服务**的 `IP:端口/v1`（本机通常为 `127.0.0.1:7860/v1`）。输入工作台创建的共享 Key，裸 `sk-shiying-…` 和 `Bearer sk-shiying-…` 均可。拉取并选择 Qwen 图片模型和 `minimax-h3` 视频模型后保存，即可由同一配置调用两类算力。8193 为图片兼容端口，视频需改用工作台主端口；不自动猜测远端主端口。

[CODEX_LONG_TASK_CONTINUE_V3]
