# Atlas AI 原位替换

当前正式 Studio 已接入 **快速模式 / 精确模式**，默认 2K：上传原设计，AI 识别生成槽位，绑定参考图，继承原位置的白描边、阴影、相框等设计效果。新流程由 AI 直接编辑，不调用人物抠图合成路径。

## 使用新模式

1. 打开 `http://127.0.0.1:8767/`，可用内置模板或“上传原设计”。
2. 点击“AI 识别”，复核并采用槽位；也可手动框选。识别不保证准确，需检查坐标和样式。
3. 在槽位添加参考图，编辑设计要求、动作来源和背景处理。保护区以原图像素 `x,y,w,h` 每行一条配置，画布显示青色虚线。
4. “准备提交包”不调用生成服务，可下载原图、标定图、旧目标定位裁片、参考图、提示词及合同。
5. 选择模式并“生成替换结果”。快速模式通常一次处理所有绑定槽位，几何检查通过后恢复未选区域，未通过时明确显示未保护候选；精确模式按相交编辑区分组生成，仅回填固定支持区。精确模式只给模型同一局部视野的原图/标定图及参考图，输出映射回整页坐标；不混入另一个视野的整页模型输入。完整原图仍保存在提交包中。
6. 预览并下载候选与 QA。可另外点击“AI 检查内容与样式”；这是独立的视觉理解请求，结果可能误判，不能代替人工审阅。
7. “最近任务”恢复已有结果，不重新扣费；“复制任务继续编辑”恢复该次冻结设置与参考图为新文档，不覆盖原文档。保存/提交后的参考绑定在刷新后恢复；未保存的本地编辑和未提交参考不保证恢复。

识别、生成和 AI 审阅均需要 Shiying 服务及额度。读取进程环境或 Windows 用户环境中的 `SHIYING_API_KEY`，不写入仓库。生成复用 `~/.codex/skills/imgx/scripts/generate-images.mjs`，可用 `ATLAS_IMGX_SCRIPT` 指向该脚本；还需 Node.js。默认图像模型 `gemini-3-pro-image-preview`、识别模型 `gemini-2.5-flash`，可分别用 `ATLAS_IMAGE_MODEL`、`ATLAS_ANALYSIS_MODEL` 指定当前服务支持的模型。

固定 2K、每组 1 张，自动付费重试为 0；并行作业上限 2，同一作业内各组按顺序执行。状态未知的请求不会自动重新提交，显式重试前应核对提供商记录，防止重复计费。快速模式最多一次携带 6 个槽位（每槽位定位图+参考图，加原图和标定图，共 14 图），超过预算会提示减少绑定/分组，不截断参考。

新 API 均位于 `/api/ai/`：documents、references、analyses、jobs/prepare、jobs/{id}/run、jobs/{id}/retry、jobs/{id}/review。作业和用户素材保存在 `outputs/ai/`，在本机持久化，不提交 Git。仅支持单 Uvicorn 进程；线程锁与在途作业登记不支持多进程共享。

精确模式保证冻结允许区域外像素不变；不保证生成主体必然正确。几何检查容许最大边长 0.5%（至少 2 px）的上下文微偏移，超过 1.5 px 会提示检查边界，超过容限不回填。检测到定位色长边残留也不采用。细小编号、复杂语义错配可能需要人工或 AI 辅助审阅发现。

以下为兼容保留的原 MVP 本地渲染说明。正式首页使用上述新流程，旧接口和 CLI 继续可用。

已实现单模板、9 个槽位的本地精准替换闭环：在 Studio 绑定真实素材，保存坐标/锚点/适配规则，确定性合成并下载 PNG 与 QA 清单。

## 启动

```powershell
cd G:\app\A+
py -3.12 -m pip install -e ".[dev]"
py -3.12 -m uvicorn atlas.api:app --host 127.0.0.1 --port 8767
```

打开 http://127.0.0.1:8767/ 。页面保留原演示布局。点击槽位后上传，或“批量放入”按文件顺序绑定，再点击“生成最终预览”。坐标、锚点和 cover/contain 会保存；渲染等待保存完成。清单与 PNG 可在预览中分别下载。

后续新生成素材默认 **2K**；已有 4K 素材可直接复用。Studio 本身不调用付费生成服务。

## 渲染约定

- 与画布同尺寸的输入视为候选整帧，只采纳目标 Mask 内像素。
- 其他尺寸：person 槽位提取 Alpha，清除原人物并按锚点放入；scene/product/fabric 槽位按 cover 或 contain 缩放。人物始终保持完整身形与比例。
- feet 对齐底边、center 对齐中心、top_left 对齐左上；waist 使用身高 45% 的几何位置，未做人体关键点识别。
- 批量按 z-index 从小到大合成，同层按槽位编号排序；较高层覆盖较低层。矩形槽位的文字若位于其 Mask 内，也会被替换。
- 候选帧允许变化范围为扩张/羽化后的槽位 Mask；人物为清除 Mask、显式修补 Mask 与新人物 Alpha 的并集。每次导出 `.mask.png`，可独立复核范围。
- 批量 QA 对比原始底图与最终图；清单保留每步输入哈希、模板版本、参数、支持 Mask 和 SHA-256。像素精度不等于自动判断视觉质量，仍应审阅预览。
- 本模板使用纸纹背景补洞；复杂场景不保证自动修补质量。重新识别按钮加载预置标定，MVP 未接自动检测、OCR、生成 API 或队列。

## 模型与离线使用

单人抠图使用 rembg `u2net_human_seg`，首次运行会下载模型到用户 `.u2net` 缓存。模板人物几何变动时还使用 PPHumanSeg；当前机器默认路径在 `atlas/api.py` 中，可通过 `ATLAS_PERSON_MASK_MODEL` 指定已有 ONNX 文件。不修改人物几何时复用模板 Mask。人物原始包袋/鞋子由两种分割的并集覆盖；模板 v3 起附加原鞋边阴影修补 Mask。

模型推理需要上述依赖和模型缓存。纯候选帧、矩形槽位及已抠图回归测试不需要联网或付费调用。

## 验证

```powershell
py -3.12 -m pytest -q
py -3.12 -m compileall -q atlas scripts
```

`fixtures/regression/` 保存已视觉复核的真实人物 Alpha、固定 Scene Graph、Mask、最终图和 QA。回归测试逐字节比对输出，并验证 Mask 外零变化。其余测试覆盖批量结果保留、图层顺序、模板快照、错误输入和锚点。

## CLI

```powershell
py -3.12 -m atlas.cli render --scene templates/collage-03/scene.json --slot SLOT_01 --candidate candidate.png --output outputs/result.png
py -3.12 -m atlas.cli render-cutout --scene fixtures/regression/scene.json --slot SLOT_01 --cutout fixtures/regression/brown-pants-cutout.png --output outputs/regression.png
```

运行产物保存在 `outputs/`，不提交 Git。当前活动任务记录为 `开发任务/002-Atlas双模式AI原位替换.md`；001 文档保留 MVP 验收历史。
