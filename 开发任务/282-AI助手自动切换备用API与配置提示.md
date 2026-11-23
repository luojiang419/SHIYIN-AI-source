# AI助手自动切换备用API与配置提示

当前状态：正常含后端热更新`20261026192531`已在局域网与魔搭双端发布、激活并完成下载核验。
下一步：用户在软件中检查更新、应用并重启后测试AI助手故障切换。
TODO：无。
最近验证：功能回归128项、发布专项34项通过；候选前端9项浏览器交互、实际冻结后端隔离HTTP故障切换通过；5389项文件/ZIP大小及SHA、102个冻结业务模块源码一致性、双端整包回读/Range206/签名/旧版兼容入口通过。
branch/commit：`feat/assistant-api-failover`；功能提交`959fff3e`；本次发布记录提交见Git。今日同步标记已有2026-10-26，本次不push GitHub。
阻塞：无。

[CODEX_LONG_TASK_CONTINUE_V3]

目标：优先使用选定助手，配置缺失、认证失败、限流、网络故障或空回复时按已有API配置顺序尝试备用；全部失败时提示更新API Key或添加AI助手配置。保留原始需求、参考素材、取消语义及原有生成任务原词回退行为。

验收：选定成功不调用备用；故障后备用成功返回真实模型；所有失败提示可操作且不泄露密钥；取消不重试；安装版资源生效。只修改本任务应用文件，替换前保留安装原件；本机交付阶段不发布分发更新，后续按用户追加授权执行双端热更新发布，不构建全量安装包。

## 追加双端发布（2026-10-26）

用户追加明确授权发布局域网和魔搭，前述“未发布”描述为先前本机交付阶段。正常含后端热更新`20261026192531`，最低宿主2.0.7；全量安装基准继续2.0.13。

- 后端按当前完整源码重新构建，宿主复用已发布2.0.13。初次构建在清理旧`dist/hot-backend`目录时长时间无进度，停止该构建进程后改用独立`dist/assistant-failover-backend`目录构建成功；未操作用户运行进程和数据。
- 正式产物`dist/hot-update/20261026192531`，5389项文件，352078809字节，SHA256 `732f2e9bc7adba3bab2b4a30b6452323d8d8f93986f7b08778ff504cbc1714ce`。
- 清单、ZIP全部文件大小与SHA逐项通过；前端源码审计一致，102个冻结业务模块与源码一致，人物深度worker固定摘要通过；无用户数据、密钥、可选模型权重或未提交creative-video技能进入发布包。
- 相比20261022094500增加5个已提交前端资源、修改30项文件、无移除；包含最近已完成且尚未发布的生成等待动画、文本编辑与输出组等修复。候选前端9项真实浏览器检查通过、pageerror为0；候选冻结后端使用独立smoke数据，真实本地HTTP首选401→备用成功、全部不可用503和5个正式脚本HTTP内容校验通过，未调用外部付费生成。测试进程已停止。
- 新执行发布门禁、旧版本兼容与助手故障切换共34项pytest通过；前次功能回归128项通过。
- 局域网已导入激活。实际IP整包回读、SHA、Range206、目录和计划签名通过；2.0.0/2.0.1/2.0.6仍收到20261013234000兼容检查点，2.0.7/2.0.12/2.0.13收到本次更新；已应用本序号不重复更新。全量入口逐字段不变，fixed-models.json SHA仍`b6af134be3a3e5f18f07d05dfc00bb9fcfbc05301858c9cbf80ee79affdb68a8`。
- 魔搭`jiangjiang419/shiyingai-updates`上传并匿名完整回读352078809字节包核对SHA后，已激活`public/latest.json`与catalog升级计划。最终latest清单与本地manifest完全一致，目录及计划签名、新包/旧兼容包Range206、2.0.13全量下载和README入口通过；旧catalog兼容payload SHA仍`b731b7ac3fee489478d0457335ea95ad266e0511a7d7cceeda61c3ecf8d0ddd4`。证据与完整日志位于`.codex-artifacts/assistant-failover-release/`。
- 构建后常规缓存清理已完成；缓存上限复查`.build`0.730GiB、`.codex-tmp`2.898GiB，均低于20GiB。未构建全量安装包，未替用户应用热更新或重启软件。

## 实现

- `main.py`：统一解析选定助手与已启用的备用模型；配置缺失、401/402/429、网络故障、无效JSON及空回复时顺延，401/402跳过该配置的其他模型，保留取消和413/422校验。备用沿用完整系统提示词、历史和素材，兼容Chat Completions、Responses与Codex CLI。调用结果记录实际provider/model，默认配置不回写。
- 失败尝试的半截文本不写入成功结果；全部失败返回脱敏的`assistant_unavailable`结构。画布异步提示词任务保留结构化错误供轮询识别。原有可选助手失败后使用原始提示词的生成行为保留。
- `static/js/assistant-recovery.js`：两个画布和主窗口共用配置弹窗，复用现有受权限保护的卡片保存接口，仅更新目标API Key；支持直接打开AI助手分类新增编辑器。并发、重复轮询去重，密码输入不落本地存储，关闭恢复焦点。
- 两个画布提示实际切换的备用模型；无限画布避免再叠加相同原生报错框。API设置增加URL分类/新增入口，更新相关缓存参数。
- `tools/patch-assistant-failover-backend.py`：局部更新安装冻结后端，只变更`main`模块内本任务两个函数并叠加共享助手函数，保留安装版原有单次传输实现；验证其他PYZ模块和归档成员完全不变。

## 验证与本机交付

- `python -m pytest tests/test_assistant_api_failover.py tests/test_video_prompt_tasks.py tests/test_image_prompt_optimization.py tests/test_image_node_prompt_optimization_setting.py tests/test_lookbook_camera_transport.py tests/test_responses_transport.py tests/test_responses_protocol.py tests/test_assistant_generation_fallback.py -q`：128 passed。
- `node tests/support/assistant_recovery_ui_check.cjs`：源码及设置`ASSISTANT_WEB_ROOT`为安装目录后均通过。检查弹窗、读取原始响应、密码输入、局部更新密钥、保存反馈、新配置AI助手分类入口、轮询去重、Escape和焦点恢复；截图已目视检查。
- `tests/support/assistant_failover_frozen_check.py`只允许隔离smoke实例；实际执行安装目录的新EXE，以独立测试数据通过健康检查、首选401→备用成功、全部失败503、无密钥泄漏和5个安装脚本HTTP哈希检查，未调用外部计费接口。
- Python编译、相关JavaScript语法和`git diff --check`通过；缓存检查`.build`约0.730 GiB，`.codex-tmp`约2.906 GiB，未超20 GiB。
- 已更新`D:\Program Files\SHIYIN AI`内9个前端文件及后端EXE。前端采用安装现状定点补丁，不覆盖安装版已有其他修改；冻结后端其余模块不变，用户data、账号、作品、配置和固定模型均未同步或替换。
- 回退原件：`D:\Program Files\SHIYIN AI\backup\assistant-failover-20261026-143322`。安装后端SHA256：`c9c9293f5b1865cbb6114c06f4e13066c3fb0e89742f5bf3568682507fcf3cf9`。
- 原工作后端PID51300仍健康运行，未关闭编辑窗口或中断当前任务；新后端文件已放到启动路径，需重启软件才会加载。隔离smoke进程已停止，测试用运行时junction已移除。未构建全量安装包、未发布分发中心更新。
- 证据：`.codex-tmp/assistant-failover/install.json`、`browser.json`、`frozen-smoke.json`和两张截图。测试数据仅位于该任务缓存目录。
