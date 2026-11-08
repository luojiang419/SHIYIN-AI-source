# Storyboarder 原生关节交互

来源固定到 `luojiang419/storyboarder@776c93efaecb7ce8387d19ae714d478dedd1bd80`。完整 JavaScript 源码与人物模型已拉取到本机 `本地资料/upstream/storyboarder-git`，不改上游仓库。

`upstream/` 保存 29 份上游原文件，构建按 LF 规范核对 SHA256，禁止直接修改关节交互和求解源码。其中实际使用的链路是 `SGIkHelper` → `Ragdoll`/`IkObject` → `IkSwitcher`/上游 `three-ik.js`/`PoleConstraint`，骨骼显示及选择使用 `BonesHelper`，旋转使用 `ObjectRotationControl` 与其自带 `TransformControls`。未使用当前导演台的 Drei 关节控件、角度映射或自写 IK。

## 模块边界

- `engine.mjs`：按上游 `Character.js` 构建 LOD + armature，绑定原生关节模块的状态回调与现有画布保存/撤销；加载六套 GLB 及上游 `bone.glb`。
- `original.cjs`：运行时加载未经修改的上游模块。
- `three-compat.cjs`：兼容旧版 Three 构造器调用、BufferGeometry 别名、Matrix4/Quaternion API，以及旧 instancing API。渲染共用现有视口，关节控件、命中测试、骨轴、IK 约束和求解逻辑来自原文件。
- `panel.mjs`：模型选择、主题开关、动作录帧/播放/变速/循环、关键帧时间/插值管理及AI动作入口。
- `animation.mjs`：原生骨架动作的纯数据层，最短四元数插值、精简帧、原子录帧与时长/复制兼容。与上游原生关节操作分离，不改上游文件。
- `rig.mjs`：模型清单与中文骨骼名称，不包含旧姿态到新骨架的映射。
- `upstream/manifest.json`：上游源码摘要；`static/director/models/storyboarder/manifest.json`：模型摘要。缺少模型、摘要不符或上游原文件被改动时构建停止。

## 数据与行为

`characterRig.storyboarderModel` 指定原生模型；`characterRig.storyboarder` 保存基础 `skeleton[name].rotation/position`、人物位置/旋转及 `poleTargets`，旋转为弧度。`project.storyboarderAnimation.tracks` 按 `targetId` 保存原生动作帧，帧为 `{time,pose:{skeleton:{骨骼名:{rotation:{x,y,z}}}},interpolation:"smooth|linear|step"}`；姿势字段叠加在基础骨架，未写骨骼保持基础姿势。旧对象、资产、机位及普通轨道保持原结构，不将原生骨架映射为旧 `controls`。

手工录帧示例：0秒摆好姿势→“记录当前姿势”→到1秒拖动原生关节或IK→到2秒再次调整。已有动作时修改会自动更新当前帧；首次在非零时间开启录帧会保留0秒原姿势。帧按30fps量化，同时间覆盖。帧时间可调整，重复时间/越界被拒绝，可撤销；支持清除单帧或该角色动画。

动作面板与原时间轴共享时钟；插值在原 `Ca` 采样缓存内完成，所以拖动、播放和 WebCodecs 导出使用同一姿态。旋转采用最短路径四元数Slerp，位置线性插值；平滑为 smoothstep，保持为前帧保持。播放/导出时卸下辅助IK，避免编辑求解器覆盖采样；暂停后恢复原控件。预览变速与循环不改变视频导出时长。缩短时长保留裁切点采样，删除人物清除其动作，复制人物重新绑定动作目标ID。

AI 通过 `section:nativeAnimation,id:角色ID,op:upsert,value:关键帧数组` 编辑动作。基础骨架在本地自动补齐，模型只输出参与动画的旋转；`readDocument(section:nativePose,id)` 可读取精简的原生旋转和试转参考。真实试转描述用于帮助选择抬手轴；明确要求举手时，接受前检查实际手/肩位置，不能只凭生成的本地角度声称举手成功。该测量不写工程。

每角色最多240帧，全场2000帧，时长上限沿用300秒。未新增物理、步态或自动脚底接地；手工IK在关键姿势处求解，帧间以解出的骨骼姿势插值。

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
