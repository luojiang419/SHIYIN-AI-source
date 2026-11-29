# DWPose 安装包冒烟必须使用真人原图而非骨架输出

## 现象

执行 `tools/smoke-dwpose-packaged.py` 时后端能够启动且接口可访问，但脚本报错“真实人物图未检测到人物”。

## 根因

`.build/dwpose-source-real.png` 文件名看似真人源图，实际内容却是已经渲染完成的彩色姿势骨架。DWPose 检测器接收骨架结果图时无法重新检测真人，因而返回 0 人。这不是冻结后端、模型或安装包故障。

## 正确做法

1. 运行冒烟前先目视确认输入图片确实包含清晰真人。
2. 优先使用能看到头部、躯干和手臂的人物图片；本次使用：
   `.build/vendor-dwpose/ControlNet-v1-1-nightly/test_imgs/human.png`。
3. 分别验证预置模型与首次模型下载两条路径：

```powershell
python tools\smoke-dwpose-packaged.py --stage dist\installer-stage --input .build\vendor-dwpose\ControlNet-v1-1-nightly\test_imgs\human.png --port 3120 --output .build\dwpose-v1.0.169-existing.png
python tools\smoke-dwpose-packaged.py --stage dist\installer-stage --input .build\vendor-dwpose\ControlNet-v1-1-nightly\test_imgs\human.png --port 3121 --download-models --output .build\dwpose-v1.0.169-download.png
```

## 验证标准

- `status` 为 `ok`。
- `people` 大于等于 1。
- 输出图片不是全黑图，能看到彩色人体关键点和骨架连线。
- 首次下载路径同时返回有效的 `model_source` 和非零 `model_seconds`。

## 本次结果

- 预置模型：检测 1 人。
- 首次下载：通过腾讯国内镜像获取模型，检测 1 人。

