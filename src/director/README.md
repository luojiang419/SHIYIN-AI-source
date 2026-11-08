# 3D 导演台增强源码

本目录维护 AI 编排、原子草稿、机位锚点、多方案、灯光、自由取景及视频导出增强。保留现有角色、模型库、群演、多机位和时间轴，不引入第二套节点宿主。

2026-11-07：人物渲染与关节交互已改为 [Storyboarder 原生模块](storyboarder/README.md)。点击“关节控制”或角色属性中的“原生关节”，使用上游的紫色骨骼、原生旋转环、IK 末端和肘膝 pole 控制点。直接保存原生骨架数据；按用户要求，不将新关节操作映射到旧姿态滑杆和 `controls`。

2026-11-08：AI 导演已传入原生骨架快照及主要骨骼的世界朝向，静态摆姿直接写原生 `skeleton`，拒绝用旧 `controls/pose` 假装驱动新角色。镜头结果自动切到机位视角，运动结果展开时间轴，并可在“方案”页点击“播放当前方案”。等待状态显示耗时，空结果不创建成功方案。真实模型可能串接多个工具 JSON，严格逐对象解析并按顺序校验；轨道错误反馈包含正确 `targetType/targetId/property/upsert` 格式。

机位锚点截图和方案缩略图使用统一干净渲染，隐藏坐标轴、骨骼辅助控件及规划网格后再读取像素，完成后恢复视口状态。导出的图片不因人物是否选中而出现坐标控件。

原生人物关节现已支持连续动画。在“关节控制”的“人物动作时间轴”选择时间并记录姿势，已有帧时拖动原生关节/IK 会更新当前时间帧；支持自动开始录帧、播放/暂停、循环、0.5×/1×/2×预览速度、调帧时间与平滑/匀速/保持插值。可直接点击“用 AI 编排连续动作”，自动选择当前角色及正确编辑范围。

## 构建和验证

```powershell
npm run director:build
npm run director:test
node --test tests/director-browser.test.mjs
```

使用现有 esbuild，不需要安装 Toonflow/Bun/Vue。构建入口为 [build-director.mjs](../../tools/build-director.mjs)，输出带内容 hash 的 JS/CSS 并更新 `static/director/index.html`。构建后按项目要求检查 `.build/`、`.codex-tmp/` 的 20 GiB 上限。

原编辑器的完整组件源码未找回；固定 SHA256 的 `static/director/assets/index-oQuo7db8.js` 是兼容基座，原文件不改。校验先统一为 LF（Git blob 的 SHA256 为 `47cb2f6ef2d38026b9b9c5fc8ba5a93503957f938dd8dc1d4219d619198da06a`），不受 Windows autocrlf 影响。构建时恢复可读格式、逐处匹配已核对的接口，增加导出和渲染层。基座 hash 或任一适配点变化会立即停止构建，不静默生成错误版本。新增业务均在本目录，不在压缩产物中手改。

## 模块

| 模块 | 职责 |
| --- | --- |
| `core.mjs` | 原生工程校验、稳定 ID 局部操作、范围控制、原子草稿、快照和锚点轨道 |
| `agent.mjs` | 应用层 readDocument/editDocument/finish 工具循环、超时、取消与过期结果检查 |
| `tool-json.mjs` | 有限恢复缺失/尾随逗号，保留字段和值；拒绝表达式、缺值、未闭合结构及歧义格式 |
| `storyboarder/animation.mjs` | 原生动作轨道、四元数插值、录帧/精简姿势、时长裁切、复制/删除兼容与AI描述 |
| `runtime.mjs` | Three 场景灯光、天空、阴影、视口预览和自由取景 |
| `media.mjs` | WebCodecs H.264 与 MP4 封装、时间轴逐帧采样、同尺寸帧交接、取消与资源清理 |
| `host.mjs` | 同源、绑定父窗口的请求/确认协议 |
| `workbench.mjs` / `workbench.css` | 新增工作台与原编辑器状态适配 |

## 使用与数据

从画布的 3D 导演台打开，在右上角点击“AI 导演”。“创作”选择已有 AI 助手和修改范围；“机位”记录/排序/回看构图，可直接生成运镜；“方案”保存和切换完整场景；“灯光”控制环境光、太阳方向、颜色、阴影和天空。

新增数据在 `project.director`，每个方案的 `snapshot` 是移除 director 字段的完整原生场景，避免递归和共享场景污染。保留 12 个方案、24 个锚点；未归档的编辑在切换前保留。预览临时状态不写 localStorage、撤销历史或宿主画布，预览期间禁止编辑，成功后单次提交。模型 Blob 仍使用原编辑器存储，快照保留资产 ID，未改动原资产迁移协议。

原生动作另存在 `project.storyboarderAnimation={version:1,tracks:[{targetId,keyframes:[{time,pose,interpolation}]}]}`，直接采样 Storyboarder 原生骨架，不经过旧 controls/pose 映射。共享原有时间时钟与逐帧视频导出；每角色最多240帧，全场2000帧。AI 用 `nativeAnimation` 原子工具写稀疏动作帧，基础骨架本地自动补齐；只向模型发送精简旋转与原生试转数据，避免超过后端消息上限。

播放时采用已解算骨骼姿势的四元数插值，暂停后恢复上游 IK 控件；预览速度不改变导出时长。走跑等动作暂不包含物理或自动脚底锁定，不宣称动作捕捉。关闭导演台前同步最终工程，保留最后一次录帧。

AI 请求复用 `/api/providers` 和 `/api/canvas-llm`，不在前端保存密钥。以 JSON 消息执行私有工具，不要求供应商原生 function calling。最多 16 轮、10 分钟，单次最多 20 张图/3 个视频；只读历史保留在方案列表，AI 无权改写历史或文件。勾选“按已记录机位规划运镜”后，结果必须按顺序覆盖锚点位置、朝向和 FOV。

工具回复若只是明确缺失/多余的逗号，最多修正 8 处，再经过同一操作白名单与原子校验。不会补值、补引号/括号、执行表达式或改变数值。无法安全恢复的格式只让模型重发失败操作，并显示具体格式进度；范围或能力不符的 `finish` 直接说明原因，不进行无意义的重试。

视频保持 1280×720、30fps、约 6 Mbps，上限 100 MB。使用 WebCodecs 按时间轴逐帧采样并通过 `mp4-muxer@5.2.2` 封装；同尺寸 2D 画布交接 WebGL 帧，不依赖编码器启动时间或设备帧率，支持亚秒级片段。片长量化到 1/30 秒；收到父画布上传确认才结束导出。需要支持 WebCodecs H.264 的浏览器 / WebView2。

## 安装版增量

```powershell
python tools/sync-director-local.py --base-ref 2c727417
python tools/sync-director-local.py --base-ref 2c727417 --apply
```

第一条仅准备并校验合并结果。第二条在所有合并成功后备份原文件、先放新资源再切换入口；不会重启软件或触碰 data、账号、作品和模型，出错自动回退。JS 三方合并、HTML 仅更新相关入口与版本标识，保留安装版其他改动。安装版原编辑器基座若与源码不同则停止，不能覆盖未知修改。

可选真实助手验证（会调用默认已配置模型；只编辑合成内存工程）：`python tools/smoke-director-real.py`。报告和截图存放在 `本地资料/产出/验证输出/director-workbench/`，不提交登录凭据或用户素材。

参考实现遵循 [Toonflow MIT 声明](NOTICE)。详细评估和开发进度见 [任务 301](../../开发任务/301-Toonflow导演台源码对比与集成评估.md)。
