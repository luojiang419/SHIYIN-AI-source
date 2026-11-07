# Storyboarder 原生关节交互

来源固定到 `luojiang419/storyboarder@776c93efaecb7ce8387d19ae714d478dedd1bd80`。完整 JavaScript 源码与人物模型已拉取到本机 `本地资料/upstream/storyboarder-git`，不改上游仓库。

`upstream/` 保存 29 份上游原文件，构建按 LF 规范核对 SHA256，禁止直接修改关节交互和求解源码。其中实际使用的链路是 `SGIkHelper` → `Ragdoll`/`IkObject` → `IkSwitcher`/上游 `three-ik.js`/`PoleConstraint`，骨骼显示及选择使用 `BonesHelper`，旋转使用 `ObjectRotationControl` 与其自带 `TransformControls`。未使用当前导演台的 Drei 关节控件、角度映射或自写 IK。

## 模块边界

- `engine.mjs`：按上游 `Character.js` 构建 LOD + armature，绑定原生关节模块的状态回调与现有画布保存/撤销；加载六套 GLB 及上游 `bone.glb`。
- `original.cjs`：运行时加载未经修改的上游模块。
- `three-compat.cjs`：兼容旧版 Three 构造器调用、BufferGeometry 别名、Matrix4/Quaternion API，以及旧 instancing API。渲染共用现有视口，关节控件、命中测试、骨轴、IK 约束和求解逻辑来自原文件。
- `panel.mjs`：模型选择、主题开关及原生操作说明，不再提供旧关节滑杆。
- `rig.mjs`：模型清单与中文骨骼名称，不包含旧姿态到新骨架的映射。
- `upstream/manifest.json`：上游源码摘要；`static/director/models/storyboarder/manifest.json`：模型摘要。缺少模型、摘要不符或上游原文件被改动时构建停止。

## 数据与行为

`characterRig.storyboarderModel` 指定原生模型；`characterRig.storyboarder` 保存原生 `skeleton[name].rotation/position`、人物位置/旋转及 `poleTargets`。旋转为弧度，直接来自上游回调。旧工程 ID、场景、机位、资产、时间轴和旧 `controls` 原字段保留；旧姿态参数不转换到新模型。新关节为 Storyboarder 的静态摆姿，不伪装为旧姿态轨道动画。

紫色骨骼可点击选择并拖动三轴环；头、手、脚、骨盆有原生 IK 控制点，肘膝有 pole 控制点。末端悬停后使用控件；`Ctrl+R`/`Ctrl+T` 切换末端旋转/移动，`Ctrl+E` 锁定末端旋转。关节保存支持撤销、方案快照与重新打开；截图和视频隐藏辅助控件。锁定、导出和 AI 预览时不能修改人物。

默认三维背景、地面及网格跟随明暗/纯白主题；手动背景颜色或全景图优先，可用“背景跟随主题”开关恢复。

## 构建与验证

```powershell
npm run director:build
npm run director:test
node --test tests/director-storyboarder.test.mjs tests/director-browser.test.mjs
python tools/sync-director-local.py --base-ref f08a6d99 --apply
```

上游模型与 EULA 保留在本地源码及 NOTICE 中。本次没有发布模型或安装包；对外分发需另行核对上游授权，见 [NOTICE](NOTICE) 与 [原随附 EULA](UPSTREAM-LICENSE.txt)。

[返回导演台源码说明](../README.md) · [任务进度](../../../开发任务/315-3D导演台Storyboarder引擎与关节控制.md)
