# 角色参考与合成工作台

入口在素材库“角色合成”标签。原生界面继承素材库主题，使用上游参考图库、现有素材、作品、上传与原创姿势示意组合人物、服装、姿势和补充参考。

- 合成配方中的人物、服装、姿势格可直接点击上传对应图片；已有图片时点击替换，取消保留原图，独立“移除”按钮仅清空该格。支持 PNG/JPEG/WebP，单张不超过50MB；左侧分类按钮继续用于图库选图。

- 上游：<https://github.com/anhao/ai-pose-gallery-zh>，基础图库固定版本 `36ff730bea10788f4a991b410cb42bc36a776da2`；扩展功能与新增服装来源适配至 `ec7a81e11fd599406ad60796be70ac693e5b6340`（2026-11-18）。
- `upstream-recipe.ts` 改编上游 `src/services/aiGenerator.ts` 的风格、配方编译和拼图；`types.ts` 为上游类型。许可见 `LICENSE`。按用户明确要求，将上游图片、深度图和三类中文目录安装到本机供个人非商业使用；图片和原始图库数据在Git中忽略，不提交至源码仓库。
- `workbench.js` 为本软件原生集成。`poses.js` 是独立绘制的原创二维关节动作示意。
- 结果区固定于可用窗口内：完成后只显示图片、平台/模型、操作和分页缩略图；生成时使用全能模式的居中模糊蒙层与计时，SVG复用 `canvas-generation-wait.js/css`，轮询不重启动画。
- `viewer.js` 与 `static/css/pose-gallery-viewer.css` 提供顶层全屏预览，支持滚轮/按钮缩放、拖动平移、左右键循环、Esc退出和三次贝塞尔过渡；嵌入主界面时覆盖整个同源主窗口。切图重置视图，重新打开保持当前图片，并尊重减少动态效果偏好。
- 构建：`npm run pose-gallery:build`，产物 `static/vendor/js/pose-gallery-workbench.js` 随普通web资源分发。
- 模型目录 `/api/runtime/providers`；不指定平台时由后端解析当前图片默认配置，生图复用持久任务 `/api/online-image-tasks`，已有历史机制自动入作品库。
- 配方/任务按账号隔离存储，任务恢复只查询不重发。请求提交前保存发送中状态；无法确定是否提交成功时显示待核对提示，不自动收费重试。
- 本机素材准备：`python tools/prepare-pose-gallery-library.py`；需要已经拉取上游源码。增量复制11,572个文件（约1.10GiB），包含1,499人物、1,407服装和1,439姿势目录。静态目录为 `static/assets/pose-gallery/library/`，保留许可与SHA-256清单。
- 本机部署：`python tools/sync-pose-gallery-local.py`；先验证源文件，保留安装原件，仅修补素材库入口和更新本功能资源，不覆盖安装版其他已有差异。
- 仅更新界面时执行 `python tools/sync-pose-gallery-local.py --web-only`，保留已安装图库。手动浏览器验证：`node tests/support/pose_gallery_ui_check.cjs` 与 `node tests/support/pose_gallery_preview_check.cjs`；均不调用付费生成。后者检查固定结果区、SVG生命周期、缩放/平移/循环切图和iframe顶层预览。

任务与验收记录：[任务300](../../开发任务/300-AI角色参考与合成工作台集成.md)。

## 上游增量离线图库

- 后端 `canvas_core/pose_gallery_cache.py` 将目录及图片保留到 `data/reference-gallery/ai-pose-gallery/`；已安装基线优先本地硬链接，跨盘时复制，不重复联网下载已有图片。
- 打开工作台时后台自动检查（成功后6小时内不重复自动检查），人物、服装、姿势上传按钮左侧均可手动“同步上游图库”。手动操作每次检查固定上游当前版本，按 Git blob 指纹只补新增、变更、缺失或损坏文件。
- 同步卡片显示真实阶段、百分比、速度与SVG动效；轮询只更新进度，不重建SVG和结果区；完成后更新目录，新增或更新内容优先。
- 目录与文件来自本机API `/api/pose-gallery/catalog/{kind}`、`/api/pose-gallery/files/{path}`；同步为 `/api/pose-gallery/sync` 的 GET/POST。均沿用正常登录权限。新本地API参考在调用图片模型前编码为标准 data URL。
- `tools/adopt-pose-gallery-offline.py` 可在不联网、不覆盖已有缓存的情况下保存旧安装图库；`tools/patch-pose-gallery-cache-backend.py` 仅添加同步模块及注册，核验其余冻结模块不变。
- 正式页面与角色设计器共同沿用 `studio-unified.css` 主题；本模块在根区域映射软件主题变量，表单、按钮、焦点与滚动条随主题实时变化。
- “刷新”与“刷新素材与 API”均重读本地图库，首次账号加载失败后也可重试初始化。同步进度、三类目录与模型接口独立降级；暂时连接失败不锁死同步按钮，点击后先重连再同步，保留其他已加载参考。后端首次更新仍需重开软件加载新接口。
- 图库与模型/本机素材并行加载，作品列表挂起不阻止参考图显示；附加来源GET有8秒超时。手动“同步上游图库”会切到上游来源并清除筛选，以显示本次同步结果。
- 新安装器不再携带图库；首次打开自动从魔搭固定快照按分类补齐，每类完成即可显示，下载校验、断点重试、离线复用均在持久目录完成。发布与构建见[精简安装与按需资源](../../文档/开发指南/构建与发布/精简安装与按需资源.md)。

## 2026-11 上游更新适配

- `canvas_core/pose_gallery_sources.py` 固定校验三份新增目录：Shisei 中国历代57套、ギア动漫1320套、CharaDB二次元440套。基础1407套服装保持原快照，总计3224套。`/api/pose-gallery/extended/catalog/{source}` 提供目录，`extended/files/{source}/{id}/{view}/{size}` 按需下载原始图片，保存在 `data/reference-gallery/ai-pose-gallery/extended/<commit>/`，下载过的目录和图片断网可用。核心包不夹带图库，数据与图片不提交Git。
- `extended-library.js` 适配来源、中文搜索、Shisei多视角及来源说明。每个配方格可独立随机，整套随机按服装记录选取，不把视角作为额外服装增加随机权重。图片失败显示重试，扩展来源失败不影响基础图库和上传。
- `reference-snapshots.js` 在生成前把实际提交图片保存至IndexedDB，事务提交成功后才发起生成；配方localStorage只保存快照键。结果和每条历史记录绑定各自参考；“对比提交参考”固定显示结果，并可切换提交时的参考原图。之后修改配方不会改变历史对比。旧历史没有快照时保留浏览与下载，不伪造参考。
- `canvas_core/pose_gallery_pixai.py` 通过现有API配置、账号持久任务和作品保存接入PixAI。API设置中新增自定义平台，协议保留OpenAI，请求地址填写 `https://api.pixai.art`，密钥保存在服务端；图片模型填写 `2024383379556065549`（Tsubaki.3）或 `2050048243034896798`（Flash）。工作台按脱敏的 `image_service=pixai` 识别，不把密钥或请求地址加入任务快照。
- PixAI需人物、服装、姿势各一张，支持预设画幅、1K/2K、可选种子；T3还可选ultra及负向提示词，Flash仅使用默认档位且不发送负向提示词。创建任务只发送一次，发送前持久化提交状态，恢复只查询已保存的云端任务。网络/下载失败保留记录；提交响应丢失时，先在PixAI核对并输入云端编号恢复。恢复记录按账号隔离，CDN下载不携带API密钥。
- 软件既有持久任务替代上游浏览器直连ComfyUI与IndexedDB任务体系，保留当前MiniMax具体工作流目录、账号隔离及刷新查询。原生OpenAI请求未发送 `input_fidelity`，已有自定义模型入口可填写新模型，无需硬塞上游模型列表。
- 增量回归：`python -m pytest tests/test_pose_gallery_upstream.py tests/test_pose_gallery_cache.py -q`；浏览器 `node tests/support/pose_gallery_upstream_check.cjs [web目录] [证据目录]`。结合既有UI、预览与工作流回归检查。PixAI请求使用模拟服务验证，不代表真实账号计费生成已验收。
