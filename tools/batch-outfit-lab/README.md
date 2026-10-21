# 批量节点双输入演示

运行 `powershell -ExecutionPolicy Bypass -File tools/batch-outfit-lab/start.ps1`，打开 <http://127.0.0.1:3031/>。

这是供设计确认的真实画布扩展。沿用正式 `static/canvas.html`、画布引擎、连线、编组、拖动、撤销及序列化。新功能仅由独立演示响应加载；正式静态模块与账号数据不变。服务只监听127.0.0.1，不导入 `main.py`、账号库或API密钥，不调用外部生图接口。

## 可确认的交互

- A端口连接目标图片组，B端口连接共享参考组或多张单图；B素材不增加任务数。
- 单品角色可改为上衣、下装、鞋靴、其他参考，重复服装角色阻止执行。
- 点击每项“查看 / 例外”，单独排除素材、选择局部构图、添加本项补充要求。
- 第5张默认排除鞋靴，最终只包含目标、上衣、裙装；附件编号与自动模板同时变化。
- 最终请求结构使用画布已有尺寸解析器，生成 `size`、`quality`、`reference_images` 和无额外润色的本项提示词。共享参考从连接实时读取，不依赖此前@快照。
- 模拟执行保存本轮任务快照；完成顺序故意不同于输入顺序，结果固定按目标排列；可模拟第3项失败并只重试该项。运行中刷新继续原run，成功项不会重新生成。
- 截图缩略图只用于目标定位，结果区域明确标记模拟，无生成成片。模型保真并不在本轮演示的验收范围内。
- `legacy-batch` 画布保留旧批量节点，5人物加3衣物仍是8项逐图处理；不会把旧节点自动转换成新语义。

数据保存在 `output/batch-outfit-lab-data/`；测试证据保存在 `output/batch-outfit-lab-verification/`，均不提交。演示源代码及截图裁出的8张小尺寸输入资产在本目录。

## 验证

```powershell
node --test tools/batch-outfit-lab/planner.test.cjs
node tools/batch-outfit-lab/verify.cjs
```

浏览器验收依赖Playwright；优先使用项目依赖，缺失时使用Codex捆绑运行时。浏览器可通过 `PLAYWRIGHT_CHROMIUM_EXECUTABLE` 指定，未指定时复用本机已安装的Playwright Chromium。

本演示额外@引用尚未开放，含引用标记的补充文字会阻止执行，避免禁用素材被重新追加。多套搭配、自动识别可见部位、真实供应商任务与付费重试恢复，留待用户确认后接入正式功能。
