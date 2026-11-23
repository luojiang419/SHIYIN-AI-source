# 批量节点双输入演示

## 分类功能已接入正式项目（2026-11-02）

用户确认的两种输入布局、九类输入、统一动作/背景、服装全组合、精致开关和软件主题已接入正式经典画布。新建“批量换装”默认 `batchOutfit.schema=categories-v2`，标题切换“简洁模式 / 端口模式”；旧双输入shared-outfit与历史逐图节点保持原语义。安装版已选择性同步前端，刷新并新建节点即可使用；3037仍是独立演示。

分类输入模块在 `static/js/canvas-batch-outfit-categories.js`，与旧输入共用原计划器、任务保存/续查/失败重试和输出链路。动作和背景各一张，服装各类每次取一件，共享参考全部使用；最多100项组合、14张单项参考，每类最多20张手动图。手动图与连线候选可选用和移除，未选类别保留原衣物。逐项详情可设置该套搭配的排除项、景别和补充要求，也可只生成这一项。执行中的请求被冻结，切换布局不清空输入。

```powershell
node --test tools/batch-outfit-lab/planner.test.cjs tools/batch-outfit-lab/categories.test.cjs
python tools/batch-outfit-lab/production_server.py --port 3043 --delay 1
$env:OUTFIT_PRODUCTION_ORIGIN='http://127.0.0.1:3043'
node tools/batch-outfit-lab/production-verify.cjs
node tools/batch-outfit-lab/categories-verify.cjs
python -m pytest tests/test_canvas_batch_generator.py tests/test_canvas_outfit_task_idempotency.py -q
```

可用 `OUTFIT_PRODUCTION_VERIFY_DIR`、`OUTFIT_CATEGORIES_VERIFY_DIR` 分别指定旧/新协议证据目录。两种正式画布验收均加载实际源码，只在服务端模拟供应商响应；本轮24项计划器、53项画布操作、9项相关Python回归通过，安装版实际静态服务另完成9项页面检查，新增计费生成0。完整交付与回退见 [任务275](../../开发任务/275-批量节点双输入与逐项例外演示.md)。

## 统一节点输入布局（2026-11-01 更新）

当前确认入口：<http://127.0.0.1:3037/>。旧3035入口刷新后自动转入；新服务从旧演示复制现有素材、选择和运行记录，保存到 `D:/APP/shiying-TOOLS/本地资料/产出/验证输出/batch-outfit-unified-confirmation-data/`。启动脚本默认端口已更新为3037。

- 主题直接复用软件 `studio-unified.css` 与 `theme.js`；通过只读主题接口跟随安装版的深色、浅色、纯白或系统模式，每5秒及重新聚焦时刷新。没有独立金色/褐色配色，不写入软件主题偏好；安装版不可达时由软件主题模块跟随系统。
- 两种模式统一称为“简洁模式 / 端口模式”，分段切换位于节点标题右上角，复用一键复刻的正式切换样式。
- 批量换装的简洁模式采用分类上传格子；端口模式仅显示紧凑的名称与状态行，左侧素材组仍可拖线、点击连接和打开素材编辑。切换不丢素材、连线或设置。
- 顶部“批量换装 / 一键复刻”可对照两类节点。一键复刻使用正式 `CanvasSpecialNodes` 渲染与上传逻辑；此预览不提取深度、不安装模型、不提交生成，实际一键复刻仍在安装版画布执行。
- 一键复刻正式源码也已统一：经典与智能画布均有标题右侧切换，默认简洁模式；五类输入顺序一致。端口按实际输入行位置对齐，缩放后保持几何关系，既有连线和手动素材继续使用。
- 一键复刻的本机安装前端已选择性合入并同步，不覆盖已有安装版版本标识、其他本机修改、用户data或模型；批量换装新分类逻辑仍属于独立演示，尚未接入正式批量节点。

本轮验证：31项演示浏览器操作、13项Python检查通过；一键复刻浏览器检查覆盖两种布局互斥、切换保存、0.65/1.25倍端口对齐，以及既有深度参数、平台选择、生成输入和菜单；原有并发、持久化、失败和提示词快照检查通过。安装版4项JS/CSS实际服务字节SHA匹配、2个页面相关资源缓存标识通过，后端健康版本2.0.14。本轮付费生成0。

## 分类组合、动作与背景：可操作演示（2026-11-01）

新入口独立于原3031/3032演示与正式安装版，地址 <http://127.0.0.1:3035/>。源码在 [interactive](interactive/index.html)，使用本机安装版当前已登录账号的 `shiying` 配置；不复制API密钥，也不修改安装程序文件。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/batch-outfit-lab/interactive/start.ps1
```

可用 `-DataDir` 指定独立数据位置，`-SampleDir` 指向含 `inputs/target.jpg`、`pose.jpg`、`top.jpg`、`bottom.jpg` 的本机素材目录。默认沿用本任务2026-11-01的真实素材与上一轮真实成图；没有这些素材时可以直接上传。数据和生成结果保存在 `本地资料/产出/验证输出/batch-outfit-interactive-confirmation-data/`，不提交Git。

- “上传格子”和“端口连线”共用同一组素材与选择。格子支持多选上传与拖入、缩略图放大、单项移除；端口模式可拖动或依次点击同名输出/输入圆点连接，停用端口保留候选素材。
- 九类输入为目标人物、动作、背景、上装、下装、鞋靴、外套、配饰、共享参考。动作和背景各限一张，由全任务共用；服装每类取一件并跨类全组合；共享参考全部附加，不增加任务数。未选动作/背景时保留原姿态/背景。
- 显示所有组合及最终有序附件、图号与提示词。平台取安装版配置，模型和参数可选，补充要求不额外润色。
- “模拟执行全部”不调用模型，结果明确无生成图片。“真实生成当前项/全部”会使用现有API并计费，执行中冻结本轮参数并阻止重叠真实提交；结果可放大和打开原图。
- 上传文件、选择、连线与运行记录落盘。请求在网络提交前保存确定性ID，同一运行请求复用原记录；刷新续查、未知结果不自动补发。演示进程重启会续查已提交ID，未提交项标为待确认；安装后端重启导致404时不承诺云端自动恢复。
- 当前是独立操作演示，并未将九端口/上传格子接入正式画布。此前实际成图单列展示，不冒充当前任务生成。2026-11-01该版通过13项Python检查、22项浏览器操作检查；这轮验收没有新增付费生成。

验证命令：

```powershell
python -m unittest discover -s tools/batch-outfit-lab/interactive -p 'test_*.py' -v
node tools/batch-outfit-lab/interactive/verify.cjs
```

浏览器验证使用3041隔离服务；真实按钮在浏览器网络层截获，后端链路用本机假上游验证冻结、附件顺序、去重与不补发。它们不等于本轮进行了新的供应商生成。离线或安装版未登录时仍可操作与模拟，但真实按钮禁用。

## 原双输入演示

运行 `powershell -ExecutionPolicy Bypass -File tools/batch-outfit-lab/start.ps1`，打开 <http://127.0.0.1:3031/>。

3031 是前期交互演示，沿用正式画布与独立模拟执行。用户确认后，双输入功能已经接入 `static/js/canvas-batch-outfit*.js`、正式 `canvas.js` 与图片任务接口。演示和正式节点共用计划器。服务只监听127.0.0.1，不导入 `main.py`、账号库或API密钥，不调用外部生图接口。

## 正式源码的隔离协议验收

运行 `python tools/batch-outfit-lab/production_server.py --port 3032`，打开 <http://127.0.0.1:3032/static/canvas.html?id=outfit-production>。

这个入口直接加载正式节点模块，未注入演示节点或渲染桥替换。仅HTTP任务服务模拟供应商回包，页面标明不计费。可验证真实 `/api/canvas-image-tasks` 请求协议、刷新续查、失败重试和结果排序；输出图片是测试占位，不能作为换装成片。它不等于安装版已经升级。

```powershell
node tools/batch-outfit-lab/production-verify.cjs
python -m pytest tests/test_canvas_outfit_task_idempotency.py tests/test_canvas_batch_generator.py -q
```

正式节点为 `batchGenerator + batchMode=shared-outfit`。历史未标记的批量节点继续逐图处理。确定性任务ID在提交前写入画布；同一服务会话内重复提交相同ID会复用任务；未知结果仅查询不重发。正式后端重启或任务过期后如返回404，会显示待确认并阻止自动补发，不承诺跨后端重启自动恢复云端任务。

协议验收数据与证据分别放在 `本地资料/产出/验证输出/batch-outfit-production-data/`、`本地资料/产出/验证输出/batch-outfit-production-verification/`，均不提交。

## 可确认的交互

- A端口连接目标图片组，B端口连接共享参考组或多张单图；B素材不增加任务数。
- 单品角色可改为上衣、下装、鞋靴、其他参考，重复服装角色阻止执行。
- 点击每项“查看 / 例外”，单独排除素材、选择局部构图、添加本项补充要求。
- 第5张默认排除鞋靴，最终只包含目标、上衣、裙装；附件编号与自动模板同时变化。
- 最终请求结构使用画布已有尺寸解析器，生成 `size`、`quality`、`reference_images` 和无额外润色的本项提示词。共享参考从连接实时读取，不依赖此前@快照。
- 模拟执行保存本轮任务快照；完成顺序故意不同于输入顺序，结果固定按目标排列；可模拟第3项失败并只重试该项。运行中刷新继续原run，成功项不会重新生成。
- 截图缩略图只用于目标定位，结果区域明确标记模拟，无生成成片。模型保真并不在本轮演示的验收范围内。
- `legacy-batch` 画布保留旧批量节点，5人物加3衣物仍是8项逐图处理；不会把旧节点自动转换成新语义。

数据保存在 `本地资料/产出/验证输出/batch-outfit-lab-data/`；测试证据保存在 `本地资料/产出/验证输出/batch-outfit-lab-verification/`，均不提交。演示源代码及截图裁出的8张小尺寸输入资产在本目录。

## 验证

```powershell
node --test tools/batch-outfit-lab/planner.test.cjs
node tools/batch-outfit-lab/verify.cjs
```

浏览器验收依赖Playwright；优先使用项目依赖，缺失时使用Codex捆绑运行时。浏览器可通过 `PLAYWRIGHT_CHROMIUM_EXECUTABLE` 指定，未指定时复用本机已安装的Playwright Chromium。

本演示额外@引用尚未开放，含引用标记的补充文字会阻止执行，避免禁用素材被重新追加。多套搭配、自动识别可见部位、真实供应商任务与付费重试恢复，留待用户确认后接入正式功能。
