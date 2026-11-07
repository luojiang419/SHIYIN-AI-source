# 3D 导演台 Storyboarder 引擎与关节控制

[CODEX_LONG_TASK_CONTINUE_V3]

- 当前状态：功能与本机安装版更新完成。使用固定提交 `776c93efaecb7ce8387d19ae714d478dedd1bd80` 的原生关节模块、六套人物和骨骼模型；混合控件及旧参数映射已移除。
- 下一步：用户保存当前画布后刷新页面，再重新打开 3D 导演台，点击“关节控制”或角色属性的“原生关节”测试；刷新用于加载新版宿主主题同步脚本。
- TODO：无待实现项；本地提交后不自动推送本任务。
- 最近验证：构建、16 项数据/事务测试、2 项真实 WebGL 浏览器集成测试通过；安装版 9 个实际资源回读 200 且摘要一致，安装版原生骨骼显示成功、无浏览器错误。缓存 .build 7.21 GiB、.codex-tmp 9.15 GiB。
- branch：`feat/director-storyboarder-engine`，起点 `f08a6d99`。
- Git：2026-11-07 已按每日规则推送原分支 `release/baseline-2.0.19`，本任务后续只本地提交。
- 阻塞：无功能阻塞。全库布局检查有两处原有断链，见下方记录。

## 目标与验收

从 <https://github.com/luojiang419/storyboarder> 拉取源码，用其三维引擎与模型替换无限画布 3D 导演台的三维实现，提供可操作的模型关节调整，背景跟随应用主题。

验收覆盖：新角色真实加载、关节控制与姿态持久化/撤销、旧工程不丢对象或时间轴、AI/机位/截图及视频链路保持可用、明暗主题的界面和三维背景一致；通过浏览器真实 WebGL 检查并同步 `D:/Program Files/SHIYIN AI/app/web`，备份被替换文件。

## 范围与已有事实

- 用户追加：人物显示必须完整；关节调整必须完全使用 Storyboarder 的方式，不使用旧导演台控件或参数映射。后者覆盖原先的混合实现，禁止把早期混合方案交付。
- `src/director/storyboarder/upstream/` 保留上游 29 份 JS 原文件及 SHA 清单：SGIkHelper、BonesHelper、ObjectRotationControl、TransformControls、Ragdoll、IkSwitcher、PoleConstraint 等。兼容层仅处理 Three 图形 API 版本差异，交互/骨轴/约束/求解源文件不改。
- 新动作保存上游结构 `skeleton/rotation/position/poleTargets`，不转成旧 `controls`；旧工程字段保留。旧姿态参数不映射到新骨架。
- 目标仓库为私有源码工作区，`本地资料/upstream/storyboarder-git` 已稀疏检出全部 src/js 和人物模型；工作区无修改。源码 EULA 保留，未对外发布素材或构建安装器。

- 原构建 `tools/build-director.mjs` 从固定 SHA256 的 `static/director/assets/index-oQuo7db8.js` 恢复接口；新增业务在 `src/director/`。
- 已有独立模块：原子工程与 AI 工具、灯光、方案、机位锚点、逐帧 MP4 导出和宿主保存确认；替换时检查其接口。
- 工作区另有分发服务与避坑索引改动，属于其他任务，不提交或覆盖。
- 不构建全量安装器，不发布分发中心，不修改固定深度模型或用户 data。

## 交付与验证

- 直接复用上游原生紫色骨骼、旋转环、头/手/脚/骨盆 IK 及 pole 控制点；旧姿势标签转为打开原生关节入口。图形 API 兼容层不替换上游交互、骨轴或求解逻辑。
- 人物缺失问题已修正并重新核验。六套模型切换时逐骨骼检查世界矩阵、逐蒙皮顶点检查有效坐标，实际截图完整。
- `npm run director:build`：成功；原基座、29 份上游源码和 7 个 GLB 均有摘要门禁。
- `npm run director:test`：16/16 通过，包含原生骨架弧度数据、非法姿态原子拒绝。
- `node --test tests/director-storyboarder.test.mjs tests/director-browser.test.mjs`：2/2 通过。真实鼠标点击骨骼、拖动原生旋转环、拖动手部原生 IK、单次撤销整个 IK 操作、六模型切换、锁定拒绝编辑、三主题与自定义背景优先、保存及重新打开均通过；原有机位/方案/AI 草稿/取消/截图/0.3 秒 MP4 回传回归通过。AI 使用合成接口测试，本轮未付费调用真实模型。
- 安装位置与运行进程已核实：`D:/Program Files/SHIYIN AI`，桌面进程及 3000 端口后端正常。增量同步 18 个文件，其中 3 个保持原摘要；其他安装版修改通过三方合并保留。
- 安装版备份：`D:/Program Files/SHIYIN AI/backup/director-ai-20261107-140121-018172`；源码回退备份：`backup/v214/director-storyboarder-before`。
- 安装版实际 HTTP 回读：2 个工作台 JS/CSS + 7 个 GLB 均 200，内容摘要与源码一致。已在安装版后端页面启动真实 WebGL，原生助手骨骼 52 个、无异常。未重启用户软件，重新打开导演台即可加载。
- 截图和非敏感报告：`本地资料/产出/验证输出/director-storyboarder/`，其中 `安装版原生关节.png`、`原生旋转与IK完成.png`、`原生交互验证.json`、`安装版资源核验.json` 可复查。
- `python tools/verify-repository-layout.py` 已运行，仍有先于本任务存在的两处断链：`避坑指南/README.md` 指向 `SAM可选音频库误探测导致已下载仍失败.md` 和 `Topaz新版默认QSV探测崩溃与颗粒尺寸下限.md`。该索引有其他任务未提交改动，未修改。
- 失败下载目录的递归清理被自动审批以 `blocked by policy` 拒绝，未执行清理；保留失败下载临时资料。两类构建缓存均低于 20 GiB，不影响功能与安装版交付。

## 兼容范围

按用户要求，新关节完全使用原生 `skeleton` 结构和操作，未映射旧 `controls`。旧场景、对象、机位、资产与轨道原字段保留；旧姿态参数不驱动新模型。新摆姿为 Storyboarder 的静态动作，可配合现有对象/镜头运镜与视频导出，不将其误称为新增原生关节关键帧动画系统。

[返回任务索引](README.md)
