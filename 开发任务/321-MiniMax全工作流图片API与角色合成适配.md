[CODEX_LONG_TASK_CONTINUE_V3]

# MiniMax 全工作流图片 API 与角色合成适配

当前状态：实现及真实生成验收已完成；按用户2026-11-12追加授权，正在编译时音2.0.22完整热更新并发布局域网和魔搭，同时编译MiniMax0.4.169升级包发布魔搭。
发布TODO：[ ] 两端源码及依赖基线核对；[ ] 时音完整编译/包内验证；[ ] MiniMax编译/实际解包验证；[ ] 三个发布目标上传及完整回读；[ ] 旧入口与固定资源保护；[ ] 本机安装交付；[ ] 发布状态及Git记录。
用户追加：必须保证MiniMax工作台原有功能正常，已扩展验收至图片/视频、默认与手动工作流、任务恢复/取消、作品管理、设置和服务接入；继续沿用两项目现有任务文档，不新增平行任务。
下一步：时音进入素材库角色合成，选择图片API与具体工作流即可使用；MiniMax直接使用当前服务。缺资源的可选模型需在模型中心补齐后使用。
TODO：[x] API 目录与选择；[x] 参数校验与快照；[x] 当前项目动态目录及控件；[x] 自动回归；[x] 真实生成；[x] MiniMax工作台兼容验收；[x] 本机安装文件同步；[x] Git交付（本轮本地提交，未推送）。
最近验证：磁盘故障前目录可发现12个图片工作流，10个就绪、2个MOSS缺资源；MiniMax相关113项、时音新增及MiniMax适配11项通过；原角色合成22场景和安装资源参数控件/刷新恢复/390px回归通过。冻结候选可发现12工作流、读取新请求结构，并在入队前拒绝错误ID。实际安装服务JS/CSS均HTTP200且与安装磁盘、源码哈希一致；缓存7.213/10.956GiB，均低于20GiB。
branch/commit：时音 `feat/minimax-image-workflow-selection`，基础实现`78a5526f`；MiniMax最终累计分支`feat/workflow-api-workbench-compat`位于`G:/app/minimax/.tmp/api288-integrated`，以已发布0.4.168源码`2cb73e7d`为基线。早期`feat/external-image-workflow-api / aaeb34d7`保留作为过程记录；主目录原有其他改动仍保留，不混入最终累计提交。
阻塞：无代码或真实图片生成阻塞。用户已确认F盘正常连接，后续文件探针快速成功，启动挂起已恢复。早先自动审批拒绝停止并重启在用时音；最终只读检查确认该软件已退出后，使用正常启动入口打开新版，实际新后端PID40048、3000端口，OpenAPI已含新工作流接口，`restart_required=false`。没有终止用户旧进程或绕过拒绝。

## 目标与约束

- 修复 `model=krea2` 绕过工作流中心而读取空旧权重配置的问题。家族名称与具体工作流分开，外部 OpenAI 图片 API 可直接用稳定 ID 选择工作流。
- `/v1/models` 公开全部图片工作流、就绪状态、参考图限制和参数定义，保留旧路径、鉴权与已有视频目录；不向外暴露本地权重路径、密钥。
- JSON 文生图、JSON 参考图与 multipart 编辑使用相同的模型解析、参数校验及持久任务链路。调用级参数不修改工作流全局配置。
- 时音从已配置的 MiniMax 平台动态发现目录，角色合成显示具体工作流及可用参数；不静默切换用户明确选择的模型，不自动重发生成。
- 不构建全量安装包、不发布局域网或魔搭更新。只同步本机相关应用文件，保留数据、作品、配置及固定模型。

## 验收

1. 所有支持的图片工作流可发现；未就绪工作流有明确状态，错误输入在入队前拒绝。
2. 显式模型 ID 精确选择，旧家族别名可找到匹配工作流；JSON/multipart 均支持工作流与采样参数。
3. 参数实际写入执行图及任务快照，刷新可查询，现有生成接口兼容。
4. 角色合成下拉显示具体工作流并按参考能力校验，至少真实生成并展示结果、保存作品。
5. 本机安装文件与实际服务内容核对，完成必要回归和两库本地提交。

## 当前实现与安装

- MiniMax `app/image_model_api.py` 公开工作流稳定ID、能力和参数Schema；`app/image_studio.py`统一JSON、multipart、异步任务的选择、采样设置、参数快照与结果；`app/workflow_runtime.py`修正登记扩展环境仍引用旧核心依赖的问题。
- 时音 `canvas_core/image_workflow_provider.py` 按平台地址和Key指纹缓存脱敏目录，不修改配置文件；`main.py`增加模型发现、精确选择、参数校验及JSON/multipart透传、批量种子递增。工作流编辑接口失败不自动降级重发。
- `src/pose-gallery/model-parameters.js`和工作台按Schema显示各阶段参数、资源状态与参考限制，支持自定义尺寸、步数、种子、CFG、采样器、调度器、批量、透明及提示词优化。
- 安装后端仅替换11个已与源码基线逐符号核对的入口，新增2个辅助入口和1个模块；其他冻结模块、EXE原前缀和依赖原样保留。候选SHA256 `88a0acde7cb3500a3aec5f33401b7838cec85ecf868bb1a5b7eb7cfb64076bfe`。
- 后端备份 `D:/Program Files/SHIYIN AI/data/hotfix-backups/20261111-225446-pose-gallery-offline/`；前端备份 `D:/Program Files/SHIYIN AI/backup/pose-gallery-20261111-225447/`、`pose-gallery-20261111-225953/`，仅HTML/工作台JS/CSS发生实际变化。缓存号20261111.1。未构建全量包、未发布。
- 证据统一在 `本地资料/产出/验证输出/MiniMax工作流API-20261111/`。真实生图使用独立账号与任务库，避免改动当前用户配方和未保存内容；生成成功后需明确区分验证库和当前安装用户作品库。
- 既有`test_nonlocal_endpoint_still_requires_api_key`断言失败，`api_headers`基线当前允许平台无Key，相关函数本轮未修改；目录布局检查仍为两个历史失效避坑链接。

## 真实尝试及恢复

- 第一次 MiniMax 任务 `6335fbbc30cd4723855cb1f0e8719a5f` 精确选中 V9.1 组合，进入扩展后端前因旧兼容层缺少`comfy_aimdo.storage`失败；已修复登记兼容层跟随当前核心依赖，并备份原登记。
- 修复后第二次任务 `100f10ae71e243a28da6a11b17f11b7b` 的快照确认具体V9.1、steps=8、cfg=1，启动超时失败；未生成图片，没有冒充出图成功。后端日志及py-spy区分了输入错误与F盘I/O挂起。
- 两次任务均手动提交，每次只提交一次；失败后没有自动降级或重发。`live-attempts.json`保留失败记录；`controls-report.json`与`model-controls.png`是模拟推理的界面验收，不能作为真实成图证据。
- 恢复命令：确保磁盘与服务正常后，执行`node tests/support/pose_gallery_workflow_check.cjs --live`；若已提交且仍运行，只查询原任务，不重复提交。成功后用`--live --resume`复核刷新和作品。
- 8978为本轮独立验收服务，账号/任务库位于`.codex-tmp/image-workflow-smoke/data`；该位置仅为验收数据，不是用户业务库。任务未最终验收前保留。未关闭当前用户软件、未删除MiniMax输入输出、未改活动全量基准。
- 前端最终补充刷新恢复与自定义尺寸后，最近备份为`D:/Program Files/SHIYIN AI/backup/pose-gallery-20261111-231415/`。当前后端仍为PID41224，独立验收PID41760，MiniMax API PID62648，扩展启动进程PID53372；这些为记录时状态，恢复时先核对当前进程和端口。

## 最终真实验收与工作台兼容（2026-11-12）

- Krea V9.1外部完整链路：时音持久任务`online_img_decd81621fe84b73970c07427a2ceb71`，选中`workflow:custom-417ade674c95473f99828529541b10f9`，单次POST成功并展示、保存作品。图像中成年女性、蓝色完整上衣、白色长裤及简洁背景可见。
- Qwen三图合成完整链路：人物、服装、姿势各1张，时音任务`online_img_92d9d09027994cddbb99b0782311844e`；MiniMax任务`106beb02f64f4d06aac8789d5ebd2e14`，`workflow:qwen-default`，steps=8/seed=42/cfg=1，512×512，输出`/assets/output/SHIYIN-000002-20261112.png`。界面实际展示，作品API可查；另起浏览器使用`--live --resume`找回同一成功任务，POST=0、刷新与390px验证通过。
- 以上时音真实验收使用独立8978账号与数据目录，不宣称进入当前安装用户账号；安装版UI及后台文件与验收内容相同，旧安装进程需重开。
- MiniMax工作台实际验收：主服务7860、主推理8188健康及完整节点目录HTTP200，H3/SageAttention/路径桥均就绪。实际进入视频、克隆、作品、设置及图片页面，设置页19个工作流可见，JS/CSS加载失败0、页面脚本错误0。
- 从工作台图片页本身选择Qwen默认工作流，设置8步/seed42/512×512，实际点击生成，任务`ac97d33e22904bac9665b5f546154b16`成功；图片`7bd34e65b2284a51ae9126436e65f826`可下载、作品页可见，“继续编辑”恢复原提示词和8步设置，实际POST=1。本轮没有额外生成新视频或执行所有可选插件推理；视频/克隆由节点健康、接口与浏览器回归覆盖。
- 发现部分桌面前端源码落后于已部署Web，按发布状态中`source_commit=2cb73e7d`恢复12个源码/同步入口；保留`G:/app/minimax/backup/v058-workbench-api-compatibility/`原件。最终Git从该累计源码基线建立独立检出，只有本轮API/兼容/测试差异，主目录不执行整库覆盖和回滚。
- 补充浏览器默认步数与桌面端一致的整数≥4校验；工作流下拉首次请求先发现实际端口。发布检查识别新解析模块的参考图模式与高级参数校验，原有15组累计功能保护均通过；桌面/Web资源同步检查通过。
- 测试隔离修复：增加pytest收集阶段的独立图片/视频任务库，避免导入`app.server`修改实际生成记录；旧测试更新实际`service_endpoint`、参考编辑器、资源快照及账号作用域契约。早期真实推理虽完成但外部收到重启错误的尝试已保留，不当作成功的完整链路。
- 最终证据：`minimax-workbench-live.json`、`live-workflow_qwen-default.json`、`live-attempts.json`、`minimax-release-contract.json`及截图。`model-controls.png`始终只是模拟推理的控件验收；真实图片与该截图分开记录。
- 缓存检查：`.build`7.213GiB、`.codex-tmp`10.964GiB，均小于20GiB，无需清空。没有删除MiniMax任何输入输出或真实业务数据，没有构建全量安装包或发布分发更新。
- 最终累计回归：后端273项（28.23秒）、浏览器101项（254.71秒）全部通过，日志`G:/app/minimax/outputs/workbench-288-integrated-{backend,browser}.log`。覆盖图片/视频接口、Key共享与隔离、工作流/配方、任务与作品、恢复/取消/删除、设置、布局、动态端口、克隆及服务控制。15组累计功能门禁与参考路由检查通过。
- 最终实际安装版生成：在`http://127.0.0.1:3000`使用安装版当前桌面账号提交一次三参考图Qwen任务`online_img_7c516ad75d044e4fa9458de3fd99af98`，结果`/assets/output/SHIYIN-001727-20261112.png`。任务成功、页面展示、当前账号作品API可查。随后以`--installed --live --resume`只读取原任务，POST=0，刷新恢复与390px验收通过，证据`installed-generation.json`。首次冷启动作品列表读取曾超过默认30秒，等待后重查通过，没有重发生图请求。
