# 批量节点双输入演示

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
