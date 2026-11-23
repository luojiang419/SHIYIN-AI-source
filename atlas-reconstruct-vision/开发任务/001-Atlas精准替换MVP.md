[CODEX_LONG_TASK_CONTINUE_V3]

# Atlas 精准替换 MVP

- 当前状态：本轮 MVP 已完成，正式 Studio 上传、保存、手动框选、批量渲染、预览与下载闭环实际通过。原人物包袋/鞋边残留、固定腿间几何裁切、保存竞态与批量 QA 已修复。
- 下一步：MVP 可直接使用；用户提出的新 AI 原位替换方向见 `002-Atlas双模式AI原位替换.md`，该文件为下一阶段唯一活动文档。
- TODO：首轮验收项目均完成，无待修阻塞。
- 最近验证：2026-09-22，`py -3.12 -m pytest -q` **17 passed**；compileall 通过；`pip install -e . --no-deps` 成功；浏览器无 error/warn；PNG 和 QA 链接均触发真实下载事件。
- branch/commit：`feature/atlas-precision-mvp`；实现提交 `41c80b1`，后续文档提交只补记此哈希。无 remote，未推送；本仓库作者配置沿用来源项目 SHIYIN-AI 已配置的身份。
- 阻塞：无。
- 用户偏好：后续新生成默认 **2K**，节约费用和时间；本轮仅复用已有 4K，不重新付费生成。

## 目标和范围

将资料包演示升级为单模板精准替换系统，以 770×884 牛仔裤拼贴图为模板。Scene Graph 管理槽位坐标、锚点、Mask、z-index 和适配规则；生成模型仅提供素材，排版与合成由本地引擎确定性执行。

首轮不包含自动元素检测、OCR、队列、数据库或付费生成 API 集成。页面“重新识别”读取预置标定。保留原演示布局，主画布上传显示是排版草览，最终结果以“生成最终预览”返回的 PNG 为准。

## 已完成与验收证据

- [x] 9 个槽位 Schema、像素坐标与越界校验，Mask 尺寸及资源检查。
- [x] 同尺寸候选帧、人物 Alpha、矩形商品/场景三种确定性合成路径。
- [x] 坐标/锚点/cover-contain 持久化、不可变 Mask 版本、重复保存不递增版本。
- [x] 前端串行保存、渲染前等待保存，渲染期间冻结槽位编辑；去掉演示假预览混入最终输出。
- [x] 批量按 z-index 排序，保留每步结果，整批 QA 对比原图而非仅报告最后一步。
- [x] 原人物 PPHumanSeg/rembg 轮廓并集合并包袋和鞋尖，显式修补 Mask 清除旧鞋边阴影。
- [x] 局部纸色与多尺度纹理补洞，受清除 Mask 约束的接触阴影；去除固定腿间多边形，改为颜色连通区域清理。
- [x] 浏览器实际上传真实 4K 素材，双文件映射、双槽位渲染成功；单人物最终输出成功。
- [x] UI 将 SLOT_07 宽改为 155，保存刷新仍保留，随后恢复 153；拖拽创建 SLOT_10 `[262,742,139,116]` 并核对后端持久化，验证后还原正式 9 槽位。
- [x] 预览 PNG、QA 清单分别实际下载；修复小屏幕预览底部被裁掉的问题。
- [x] 真实 Alpha 与最终图加入固定回归夹具，逐字节输出比对通过；合计 17 项测试通过。
- [x] Git 初始化 feature branch，忽略运行产物、旧探索图、缓存和密钥文件。

正式模板当前为 v7：v2 为首次规则持久化；v3 改进人物清除及修补 Mask；v4～v7 为编辑/新增/恢复的真实 UI 验证历史。当前正式版几何仍是原始 9 槽位。

## 最终产物

- 可版本化回归图：`fixtures/regression/slot01-final.png`
- 固定输入：`fixtures/regression/brown-pants-cutout.png`
- 固定模板与独立 Mask：`fixtures/regression/scene.json`、`fixtures/regression/masks/`
- 固定 QA：`fixtures/regression/slot01-final.manifest.json`
- 正式 UI 生成结果：`outputs/atlas-78dd82a4cab2.png` 及同名 `.manifest.json`；双槽位验证：`outputs/atlas-7d49778261f0.png`。
- 单人物正式 UI 输出与回归图逐字节一致；770×884，changed_pixels=86998，changed_outside_mask=0。
- SHA-256：`b668e1c2cb6089cb54b531f623e24c99482eaaa510ecf25a8d4bda20fcc08b20`。
- 最终视觉已检查主体比例、脚底位置、包袋、旧鞋残留、裤腿边缘、背景连续性与未替换文字。

## 关键文件

- `atlas/schemas.py`、`atlas/scene.py`：合同与资源校验。
- `atlas/masking.py`、`atlas/renderer.py`：分割、几何、合成、支持 Mask 和 QA。
- `atlas/api.py`：模板读写、版本、单/批量渲染和产物服务。
- `studio/index.html`、`studio/integration.js`：原布局与真实 API 接入。
- `tests/`：API、几何、确定性、合成范围、真实素材回归。
- `README.md`：运行步骤、模型依赖和边界。

## 使用边界

- 人物 paper_texture 适用于当前纸纹模板，复杂场景需另做背景重建。
- 人物 fit 固定保持完整身形；腰线锚点是身高 45% 的几何约定，未声称人体关键点检测。
- 矩形槽位替换会替换 Mask 内文字；非目标保护按支持 Mask 定义，人物支持范围包含新 Alpha 及显式修补区域。
- rembg 首次需模型下载，PPHumanSeg 路径可通过 `ATLAS_PERSON_MASK_MODEL` 配置。
- 当前产物与素材保存在本机，未配置远程备份。

## 来源和恢复

原资料：`G:\app\SHIYIN-AI\A+\atlas-architecture-package`，副本保存在本项目 `atlas-architecture-package/`。原参考宽为 769，规范化仅复制最右边一列补为 770。

真实素材：`D:\Program Files\SHIYIN AI\data\exports\batch-outfit\Atlas-精准替换-SLOT01-棕色阔腿裤\Atlas-精准替换-SLOT01-棕色阔腿裤-caffec41a0-01.jpg`，3712×4608，先前以 Shiying / gemini-3-pro-image-preview 生成。

```powershell
cd G:\app\A+
py -3.12 -m uvicorn atlas.api:app --host 127.0.0.1 --port 8767
py -3.12 -m pytest -q
```

早期 `outputs/shiying-slot01-brown-pants*.png` 是探索结果，不作为验收基线。保留既有 `studio/validation.html` 仅供历史调试，正式入口是 `/`。
