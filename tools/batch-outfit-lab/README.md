# 批量节点双输入演示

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
