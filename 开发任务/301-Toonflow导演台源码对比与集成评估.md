# 301-Toonflow导演台源码对比与集成评估

- 当前状态：推荐功能适配、验证及本机安装版更新全部完成。
- 下一步：用户刷新软件页面，进入 3D 导演台右上角“AI 导演”使用新功能。
- TODO：无本轮未完成项。
- 最近验证：16 项 Node/真实浏览器测试、56 项既有画布/Blender 回归通过；默认助手真实 6 轮局部编辑通过；ffprobe 验证 H.264 1280×720、30fps、9 帧、0.300000 秒。
- branch：feat/director-ai-workbench；代码 commit a0d96afb；基准 commit 2c727417；交付状态随本文后续文档提交归档。今日 GitHub 同步标记为 2026-11-02，按约定本轮不再 push。
- 阻塞：无。保留其他任务工作区改动。原编辑器完整未压缩源码未找到，使用固定 SHA256 的现有编辑器作为兼容基座，为新增功能建立独立源码与可重复构建入口。

[CODEX_LONG_TASK_CONTINUE_V3]

## 2026-11-02 功能适配阶段

用户进一步要求“现在帮我适配推荐的新功能到本项目”。本阶段范围：视频回传闭环；独立扩展源码与构建；可排序机位锚点和运镜生成；含完整场景快照的多方案；灯光、阴影和天空；复用现有助手接口的 AI 私有工具草稿编辑；文本/图片/视频参考输入；首次引导与自由取景。保留原有对象编辑、模型库、群演、多机位、时间轴及 Blender 链路。

新增 AI 功能使用本地应用层的 readDocument/editDocument/finish JSON 工具循环，通过现有 `/api/canvas-llm` 调用已配置的模型，不强制供应商原生 function calling。限制编辑范围、原子应用批次、验证关联和数值，取消或过期结果不提交；预览成功后形成新方案。场景快照保留资源 ID，避免多方案共用场景污染。

验收：旧工程正常打开；同一工程保存/重开后方案和锚点不丢失；修改相机不改变其他对象/轨道；非法或取消的 AI 编辑不修改工程；灯光在截图/视频一致；经典/全能画布支持参考输入和图像/视频输出；本机安装版实际提供新资源。单元验证覆盖事务、范围、时间轴和历史恢复，实际浏览器覆盖原编辑器与新增面板和媒体回传。

### 已完成实现与验证

- `src/director/`：独立源码、原生工程原子草稿与范围控制、按稳定 ID 编辑、机位锚点及顺序校验、完整场景快照的 12 方案、灯光/阴影/天空、自由取景和首次引导。基座通过固定 SHA256 和逐处接口匹配在构建时接入，不修改原压缩文件。
- AI 复用现有 `/api/providers`、`/api/canvas-llm`。应用层工具协议在首轮提供精确 schema，严格拒绝未知参数，最多 16 轮 / 10 分钟，连续 3 次工具错误停止；取消、校验失败或场景变更不提交。
- 两种画布支持文本/图片/视频参考，保留 image/video 输出类型，MP4 上传完成后确认。安装版合并保留已存在的 `film-character-sheet` 分支和其他功能。
- 视频最终使用 WebCodecs + `mp4-muxer@5.2.2`，按 30fps 显式时间戳逐帧编码，摆脱 MediaRecorder 启动等待与墙钟导致的空文件、片长和帧率漂移。保持 1280×720、约 6 Mbps，支持亚秒片段；上限 300 秒、100 MB，需支持 H.264 WebCodecs 的环境。
- `node --test tests/director-workbench.test.mjs tests/director-browser.test.mjs`：16 项通过。包含真实 WebGL、WASD 自由取景、机位排序/截图、PNG 参考上传、方案切换与重开、灯光/阴影/天空、AI 请求/预览隔离/取消、H.264 编码/回传及浏览器片长核验。
- `python -m pytest tests/test_canvas_special_nodes.py tests/test_blender_director_canvas.py tests/test_blender_bridge.py -q`：56 项通过。
- `python tools/smoke-director-real.py --max-rounds 8`：默认助手 `custom-api-3 / gpt-5.6-terra` 真实 6 轮通过，将指定机位 FOV 改为 62，其他对象和原工程未修改。结果存于 `本地资料/产出/验证输出/director-workbench/真实AI验证.json`；不保存会话凭据。
- ffprobe：实际 MP4 为 h264、1280×720、30/1、9 帧、0.300000 秒；截图与视频位于同一验证输出目录。
- 布局检查仍报告 `避坑指南/README.md` 两条原有失效链接；非本轮内容，保留原样。本轮新增链接另行核验。
- 第一次安装同步已完成并保留回退原件：`D:/Program Files/SHIYIN AI/backup/director-ai-20261102-132640-477a32`；最终逐帧编码版本随后再次定向同步，不重启软件，不改用户 data。
- 最终安装同步完成：`D:/Program Files/SHIYIN AI/backup/director-ai-20261102-133340-c0ac58`。10 个定向文件校验通过；已登录安装版 3000 端口实际返回的 JS/CSS/NOTICE 与文件 SHA256 一致，HTML 为 no-store 且引用按文件 mtime 更新的资源版本；保留安装版独有的角色设定分支及其他修改。
- 安装版实际 HTTP 页面已用独立浏览器会话打开，Three 视口和“创作/机位/方案/灯光”均载入，默认模型为 `gpt-5.6-terra`；未重启当前软件、未编辑真实用户画布。证据见 [安装版界面](../本地资料/产出/验证输出/director-workbench/安装版实际界面.png) 和该目录的 `安装版验证.json`。
- 最终构建资源：`static/director/assets/workbench-CK2YABNE.js`、`workbench-LX5IRERY.css`。正式版本仍为 2.0.14，未发布分发中心热更新或构建安装包。
- 构建结束后缓存检查 `.build` 1.446 GiB、`.codex-tmp` 9.484 GiB，均未超 20 GiB；本轮文档本地链接检查通过。完整布局检查的两条既有失效链接保留。

源码说明与继续开发入口：[导演台增强源码](../src/director/README.md)。验证过的协议、预览和帧时序经验见 [避坑记录](../避坑指南/3D导演台草稿协议与视频帧时序.md)。

REA 静态分析已执行，返回 `ev_82ae881a712714a642f9a8d1638a6ba667298ebde3365e923c47cf44300a8e72`，大型打包文件触及分析 worker 内存上限，语义图不完整；不据此推断完整行为，继续使用 esbuild 可读输出及实际浏览器验证，不修改 REA 配置。

## 初次源码评估范围（适配前）

用户要求拉取 https://github.com/HBAI-Ltd/Toonflow-app，比较当前项目与该项目的 3D 导演台，评估值得集成适配的功能。本轮交付源码证据和建议，不修改应用功能。

上游源码位于 `本地资料/研究素材/Toonflow-app/`，按项目规则忽略，不纳入本仓库提交。对比内置导演台与 Blender 外部导演台，区分 UI 功能、调用链、数据和导出能力。

## 结论

值得适配，推荐保留当前内置导演台，在其上增加 Toonflow 的 AI 编排能力。当前项目的手动布景、模型导入、多机位、群演及时间轴更完整；Toonflow 的突出增量是“自然语言编辑场景和动作、记录机位后生成运镜、保留多个动画方案”。整体替换会丢失已有能力，直接复制 Vue 插件也不能在当前画布运行。

优先补齐当前 MP4 回传画布链路，再恢复内置导演台的可维护源码与构建入口，随后适配机位锚点、多方案和 AI 局部编辑。灯光控制适合作为独立的小模块提前实现。

## 对比基线与证据边界

- 分析日期：2026-11-02（Asia/Shanghai）。
- Toonflow：`master`，`d7366e36ba30943cf308121c28011b45bbf922e0`，提交时间 2026-10-31 20:27:35 +08:00；采用 `git clone --depth 1`，仅拉取当前版本，不含完整历史。
- SHIYIN AI：本轮开始时 HEAD `2232ad22`，正式版本标识 `2.0.14`；对比当前工作区源码，不推断已安装软件与工作区完全一致。
- 本项目内置入口为 `static/js/director-3d.js` → `static/director/index.html` → `static/director/assets/index-oQuo7db8.js`。本仓库 Git 跟踪的导演台内部实现为构建产物，未发现对应完整组件源码、source map 或导演台独立构建命令；宿主桥接源码可直接维护。
- 为阅读构建产物，使用项目现有 esbuild 格式化到 `本地资料/产出/分析报告/Toonflow导演台/current-director-readable.js`；未修改原文件，未做语义重写。下文“可读产物”行号均指这份本地文件，不能直接当成原压缩文件行号。
- 原始 JS SHA256：`c3f541d8b420ec099a8c7e4deb36e6c2067b3584399ae5f7e37f77b84fc7471b`。
- 本轮验证为源码、调用链与结构核对，未安装 Toonflow 依赖、启动其服务、调用付费模型或执行真实视频导出；不据此承诺模型生成质量、运行帧率和浏览器兼容性。

## 功能矩阵

| 能力 | 当前内置 3D 导演台 | Toonflow 3D 导演台 | 判断 |
| --- | --- | --- | --- |
| 核心工作方式 | 手动搭景、摆姿势、调整机位、编辑时间轴 | 文本驱动场景、模型动作和运镜；手动取景辅助 AI | 两者互补 |
| 角色 | 8 类体型，20 个姿态预设，可逐项调身体、头和四肢控制参数 | 一个内置低多边形人偶结构，16 个关节，支持初始姿态、关节动画和按需隐藏部位 | 保留现有人物系统，借鉴关节轨道生成 |
| 布景与模型 | 基础几何体、FBX/OBJ 导入、本地模型库、缩略图、重新导入和缺失提示 | Schema 仅接受基础几何体与内置人偶；未开放 FBX/OBJ/GLB 外部模型输入 | 当前更完整；不能把依赖库潜力当已实现功能 |
| 群演与对象管理 | 群演矩阵、批量变换/姿态、对象搜索、可见/锁定、复制粘贴、撤销重做 | 可由 AI 创建多个人偶，未见同等级群演编组和手动对象树 | 保留当前工作流 |
| 相机 | 多个实体机位、位置/旋转/FOV、跟随目标对象、导演/相机视角 | 自由行走取景、鼠标朝向、WASD/升降、滚轮按焦距档位调镜头 | 借鉴快捷取景，不替换多机位管理 |
| 运镜输入 | 在时间轴手工设置机位与镜头参数 | 将取景记录为可排序锚点，要求 AI 按顺序覆盖位置、朝向、FOV | 高价值增量 |
| 动画编辑 | 对象、群演、姿态、相机位置/旋转/FOV 轨道；自动关键帧、关键帧拖动和区间缩放、速度曲线与多种缓动预设 | AI 生成根物体/关节轨道与 cameraFrames；播放、定位；镜头支持 linear/smooth/cut | 当前手动编辑更细，Toonflow 自动编排更方便 |
| 灯光与环境 | 环境光和方向光在视口代码中固定；可调背景颜色、全景球、地面与网格 | 环境光开关/强度、太阳光方向/高度/颜色/强度、阴影、天空开关 | 可独立适配灯光 UI 与运行时控制 |
| 多方案 | 一个 project.timeline；有撤销历史，未见可命名的动画方案列表 | 共用场景下保存多个 plan，记录原始指令，选择方案预览，失败指令可重新编辑 | 高价值增量，但需补场景版本隔离 |
| AI 局部编辑 | 当前导演台桥接与内部业务中未见生成请求和场景编辑工具闭环 | 私有 readDocument/editDocument 工具编辑隔离草稿，校验并预览后保存新方案 | 最值得适配的核心设计 |
| 文本/图像/视频参考输入 | 经典画布 director3d 未开放输入端口；内页有全景消息协议，宿主未发送这些消息 | 节点声明 STRING/IMAGE/VIDEO 输入，生成时转交模型 | 值得补输入适配；语义参考不等于动作捕捉 |
| 截图 | 当前视角、四方位、十二方位；按机位管理截图并回传画布 | 记录的锚点可按动画时间渲染 PNG，创建图片节点 | 当前批量方位截图应保留 |
| 视频 | 内页已能生成 H.264 MP4，但宿主只弹出提示，不上传或生成视频输出节点 | 录制 MP4、显示导出进度、上传素材并创建 VIDEO 节点 | 当前需优先补接收端，不能误判成缺少视频编码器 |
| 数据保存 | directorProject 随节点保存；模型 Blob 和截图缓存另存浏览器存储 | 大场景/方案在 assets/<nodeId>/model.json；画布保存引用和轻量状态；复制时携带快照 | 可借鉴数据分离与复制迁移 |

### 当前项目的实际优势

当前内置导演台已有 8 类体型和 20 个姿态预设：站立、T 型、行走、跑步、坐姿、蹲下、单/双膝跪、叉腰、倚靠、鞠躬、思考、格斗、踢球、投掷、推进、招手、伸手、抱臂、看手机。它们是可继续调整的姿态预设，不代表按下“行走”就自动获得完整循环步行动画。

时间轴支持对象和群演变换、角色姿态、机位变换和 FOV，已有自动帧、关键帧移动/区间缩放，以及可调贝塞尔控制柄和多种速度曲线。Toonflow 的播放条和机位锚点栏不等同于这套完整编辑时间轴。

本项目还存在独立的“外部导演台”（`blenderDirector`），可自动连接/启动 Blender，同步相机位置、旋转、焦距和当前帧，按帧区间渲染静帧/动画，回传媒体并创建输出。其入口主要是已有 Blender 工程的相机控制与渲染，没有向当前节点暴露通用建模、骨骼编辑或 AI 场景生成。应保留这条专业渲染路径，不把 Blender 软件本身所有能力计入现有节点功能。

## 最值得适配的功能及顺序

| 顺序 | 功能 | 用户收益 | 改动范围/相对成本 |
| --- | --- | --- | --- |
| P0 | 接通内置 MP4 → 上传 → 视频输出节点 | 当前时间轴作品直接成为下游视频参考 | 小；宿主消息接收、上传、媒体保存和输出适配。若同时增加取消/进度，需改内页协议 |
| P0 | 补齐可维护的导演台源码和独立构建 | 后续改动可重建、验证，避免长期修改压缩产物 | 前置工程；需找回原来源或重建等价源文件，范围取决于来源可用性 |
| P1 | 保存并排序机位锚点，按顺序生成运镜 | 用户先确定关键构图，再让 AI 填中间运动 | 中；需要锚点协议、缩略图、相机轨道适配 |
| P1 | 多个可切换动画方案、保留指令、失败重试 | 同一布景比较多个动作/运镜版本 | 中；原生时间轴快照、方案元数据、保存与预览切换 |
| P1 | 环境光与太阳光控制、阴影 | 更直观地预演主光方向、阴影和明暗关系 | 小到中；适配当前 Three 场景及截图/视频同一渲染状态 |
| P2 | AI 只改选中对象、动作或镜头 | 如“保留人物动作，只把镜头改为从右后方绕到正面” | 大；模型工具循环、原子草稿、Schema、预览、超时取消及冲突控制 |
| P2 | 文本/图片/视频参考输入 | 从参考素材指导布景与动作设计 | 中到大；端口、引用解析、供应商能力判断、体积和权限校验 |
| P3 | 首次使用引导、快捷取景 | 降低首次使用成本 | 小到中；独立 UI、焦点管理和 WebView2 Pointer Lock 实测 |

P0 视频闭环的直接证据：`static/js/director-3d.js:58` 对 `storyai:director-video-sent` 仅调用 toast；截图分支却有 uploadBlob/createDirectorOutputNode/onChange。内页可读产物 `37903` 开始的 pH 已完成场景采样、渲染和 MP4 发送。需要保存 Blob 并统一输出媒体类型，单纯放开接收消息不足以完成画布集成。

这一点与 Blender 不同：`static/js/canvas.js:5141` 的 runBlenderDirectorNode 已将 image/video 结果交给 mergeGeneratedOutputs，后端 `main.py:15560` 也会复制并注册渲染文件。

## 推荐适配方案

### 保留当前编辑器，移植编排层

保留当前角色、模型库、群演、多机位和时间轴。引入场景摘要、机位锚点、方案管理、工具草稿和校验等模块，由 AI 生成当前编辑器能够表达的操作或轨道，再交给当前渲染器预览。第一阶段建议只做相机运镜，验证保存/回滚后再扩展人物根运动和姿态轨道。

不建议将 Toonflow 的 `index.vue` 原封不动加入当前静态目录。它依赖 Vue 3、Element Plus、Vue Flow、`@toonflow/nodes-scaffold`、`@toonflow/node-shared`、节点 AI/文件/引用服务及 `threejson`；当前内页是 React/Three 构建产物，宿主为现有 JS 画布、Python 后端和 Tauri。整体移植会引入第二套节点、文件和 AI 服务体系。

独立编译成 iframe 作为试验模式技术上可行，但仍需替换 Toonflow 的宿主服务并实现全部通信桥；这条路径可用于验证 AI 编排，不适合作为默认整台替换方案。

### 数据与接口必须适配的地方

| Toonflow | 当前内置导演台 | 适配要求 |
| --- | --- | --- |
| scene.objectList / threeJsonId | project.objects / id，另有 assets、cameras | 保留稳定 ID、资产引用、群演和机位对象之间的关联 |
| sceneConfig.camera + controls.target | cameras[]、transform、targetMode/targetObjectId | 区分目标点与角色位置；对象跟随镜头不能丢失目标绑定 |
| plan.duration、tracks、cameraFrames | timeline.durationSeconds、按 targetType/targetId/property 组织的 keyframes | 拆分根变换/相机/FOV，处理当前 30 fps 时间量化与同帧冲突 |
| 根/关节 XYZ 欧拉角（弧度） | 根变换为数组；姿态为 pitch/spread/twist/bend 等具名控制值（角度） | 需要轴、符号、单位、零姿态与左右侧映射，不能仅按关节同名替换 |
| 刚性 16 关节人偶 | UE mannequin 蒙皮骨架及各体型适配 | 先使用当前姿态参数作为 AI 输出，或单独引入兼容人偶类型；跨骨架重定向单独验证 |
| linear/smooth/cut 镜头插值 | 原生关键帧速度曲线、旋转采样与对象跟随 | 建立插值语义映射；硬切不能假设普通平滑轨道已支持；已有自定义曲线应保留 |
| scene 与所有 plans 共用 | 当前只有一条活动 timeline | 增加场景版本/快照，避免编辑方案 B 的场景后悄悄改变方案 A |
| model.json 文件引用、复制快照 | directorProject 内嵌及浏览器 Blob 缓存 | 对齐工程保存、复制、导入导出、跨设备资源迁移，不能只保存模型名称/Blob URL |

相机锚点里的 target 是视线方向点，不能把人物移动到该位置。Toonflow 自己也在提示词中明确禁止这种误解。若现有相机使用对象跟随，应在生成时说明是否保留跟随，避免镜头与对象移动叠加。

### AI 编辑闭环值得照搬的设计

`createDirectorDraft` 在内存中克隆选中方案，AI 只能使用本轮私有 readDocument/editDocument；历史只读。按稳定 objectId 与 joint 找到目标，批量 add/replace/remove 全部成功才接受；限制路径、阻止原型访问，检查场景/轨道关联、字段、时间及体积，不接受脚本和外部资源配置。

生成完成后再做完整 Schema 校验、创建运行时并渲染预览，写盘成功后切换方案；如果基础场景已被另一请求更新则拒绝过期结果。这个流程适合移植到本项目，尤其能保护用户手动完成的布景和关键帧。

Toonflow 的通用节点 AI 客户端使用 runAgentLoop，工具循环上限 40 轮，带工具的请求超时 10 分钟；这些属于额外的运行时能力，不能只复制一段 systemPrompt 就获得。当前导演台未见同等闭环；本项目其他 AI 接口已有功能应按实际协议复用，不应直接假定现有 web_search 工具配置就是通用场景编辑工具循环。

建议第一版验收使用“已有两个人物和两个机位，只修改 camera A，保留所有对象与 camera B 的参数”；进一步覆盖失败/取消不改原场景、过期生成不覆盖新编辑、重新打开工程仍能切换方案，最后验证截图和视频输出与预览一致。

## Toonflow 的现有限制

1. 这是三维预演生成：LLM 生成结构化场景和轨道，由 Three.js 本地渲染。没有在该节点中实现高精度人物/场景模型生成或影视级最终渲染。
2. 3D 场景 Schema 只允许基础几何体和 mannequin，场景最多 200 个对象；动画最多 200 条轨道、单轨最多 120 帧、总计最多 2000 个对象动画关键帧，时长 0.2～300 秒；镜头最多 120 帧。限制有利于可靠性，也限制复杂动作与多人长片。
3. 图片/视频参考需要所选供应商和模型支持。服务端按协议编码原媒体；不支持的文件可能降级为说明文本。没有在此导演台找到“任意视频自动精确提取骨骼动作”的实现。
4. 没有在该导演台找到 IK、脚底接触求解、物理碰撞或成熟骨骼动作重定向。AI 输出合法角度不保证动作自然、接触正确或不穿模。
5. 多方案共用同一 scene，修改场景会影响历史方案的基础模型；切换计划不是完整独立项目回滚。
6. 视频仍依赖 MediaRecorder/captureStream，30 fps、约 6 Mbps、实时耗时录制；窗口隐藏会停止、结果超过 100 MB 会停止。createStage 最长边为 960 像素，16:9 时约 960×540；未接入离线逐帧编码。当前项目内页已使用 1280×720、30 fps 的 MP4，因此直接替换视频导出可能降低当前输出规格。
7. 程序启动成功、预览渲染成功、真实模型生成效果好是不同验收项，本轮仅确认源码中存在对应实现。

## 许可证与集成边界

Toonflow 根 LICENSE 为 MIT，Copyright (c) 2026 HBAI-Ltd，允许复制、修改、商业使用和分发，复制实质代码时需保留版权与许可声明。根 README 也明确第三方依赖和素材遵守各自许可。

其人偶由代码构建，没有为这个节点加载外部人偶模型；但不能因此把整个仓库的媒体都当 MIT。当前本项目 UE mannequin 自带独立 Sketchfab 素材许可；保留或替换该模型时继续保留原声明。复用 threejson、Three.js 等依赖也应随实际打包内容保留相应声明。

## 源码证据导航

上游链接固定到本轮提交，后续上游变化不会改变本轮证据：

| 内容 | 入口 |
| --- | --- |
| 节点输入、模型文件、多方案、生成与输出 | [index.vue](https://github.com/HBAI-Ltd/Toonflow-app/blob/d7366e36ba30943cf308121c28011b45bbf922e0/packages/nodes/director3dNode/src/index.vue#L42)；生成主流程 L339；导出 L201 |
| AI 场景/动作编辑提示词 | [agentPrompt.ts](https://github.com/HBAI-Ltd/Toonflow-app/blob/d7366e36ba30943cf308121c28011b45bbf922e0/packages/nodes/director3dNode/src/agentPrompt.ts#L3) |
| 原子草稿、只读历史、路径和字段校验 | [agentTools.ts](https://github.com/HBAI-Ltd/Toonflow-app/blob/d7366e36ba30943cf308121c28011b45bbf922e0/packages/nodes/director3dNode/src/agentTools.ts#L106) |
| 动画 Schema 与关节采样 | [sceneAnimation.ts](https://github.com/HBAI-Ltd/Toonflow-app/blob/d7366e36ba30943cf308121c28011b45bbf922e0/packages/nodes/director3dNode/src/sceneAnimation.ts#L8) |
| 相机轨道与切镜插值 | [motion.ts](https://github.com/HBAI-Ltd/Toonflow-app/blob/d7366e36ba30943cf308121c28011b45bbf922e0/packages/nodes/director3dNode/src/motion.ts#L10) |
| 场景白名单、灯光、输出画幅 | [scene.ts](https://github.com/HBAI-Ltd/Toonflow-app/blob/d7366e36ba30943cf308121c28011b45bbf922e0/packages/nodes/director3dNode/src/scene.ts#L11)；灯光 L89；画幅 L172 |
| MP4 编码、可见性和大小限制 | [renderMedia.ts](https://github.com/HBAI-Ltd/Toonflow-app/blob/d7366e36ba30943cf308121c28011b45bbf922e0/packages/nodes/director3dNode/src/renderMedia.ts#L26) |
| 自由取景、焦距档位、锚点、灯光 UI | [sceneEditor.vue](https://github.com/HBAI-Ltd/Toonflow-app/blob/d7366e36ba30943cf308121c28011b45bbf922e0/packages/nodes/director3dNode/src/sceneEditor.vue#L25)；关键帧列表 L129；取景运行时 L247 |
| 模型工具调用循环 | [nodeAi.ts](https://github.com/HBAI-Ltd/Toonflow-app/blob/d7366e36ba30943cf308121c28011b45bbf922e0/packages/nodeScaffold/src/nodeAi.ts#L431) |
| 多模态参考编码与供应商兼容 | [服务端 ai/index.ts](https://github.com/HBAI-Ltd/Toonflow-app/blob/d7366e36ba30943cf308121c28011b45bbf922e0/apps/server/src/utils/ai/index.ts#L155) |
| 许可 | [LICENSE](https://github.com/HBAI-Ltd/Toonflow-app/blob/d7366e36ba30943cf308121c28011b45bbf922e0/LICENSE) |

本项目可直接阅读的证据：

- [导演台宿主桥](../static/js/director-3d.js)：截图上传、工程同步、视频仅提示。
- [经典画布](../static/js/canvas.js)：L4823 创建节点；L12692 输入资格不含 director3d；L14891 创建截图输出；L17382 输出类型限制为图片；L5141 Blender 渲染回传。
- [Blender 后端](../main.py#L15488) 与 [插件](../tools/plugins/blender-addon/shiyin_blender_bridge/__init__.py)：相机及静帧/动画渲染白名单。
- [内页入口](../static/director/index.html) 与 [本地可读产物](../本地资料/产出/分析报告/Toonflow导演台/current-director-readable.js)：姿态预设 L7135；体型 L25401；动画采样 L25753；工程保存/本地资产 L25876；宿主协议 L26670；曲线编辑 L27089；时间轴 L27218；FBX/OBJ 渲染 L37309；多方位截图 L37889；MP4 发送 L37903；固定灯光 L38006。

## 源码评估阶段的交付与验证（适配前）

- 已拉取上游源码，确认 commit、节点依赖、MIT 许可和工作区无修改。
- 已核对本项目内页、宿主、画布和 Blender 后端/插件的关键调用链。
- 已对原始内页做非压缩格式输出，保留 SHA256 用于证据复现。
- 本轮仅新增评估文档与索引；应用程序未修改，无需同步本地安装目录或发布热更新。
- 本报告 6 个本地文件链接检查、上游 commit/工作区核对、格式化 JS 的 `node --check` 和 `git diff --check` 通过。
- 已实际运行 `python tools/verify-repository-layout.py`，未通过：`避坑指南/README.md` 指向的 `SAM可选音频库误探测导致已下载仍失败.md`、`Topaz新版默认QSV探测崩溃与颗粒尺寸下限.md` 不存在。该索引不是本轮修改，保留原样；本轮报告和任务索引新增链接有效。
- 本轮提交仅包含本文及任务索引中的本任务入口，保留工作区其他任务的工具、测试、298 文档及索引改动；未推送。真实 AI 生成、Toonflow 构建与交互未执行。
