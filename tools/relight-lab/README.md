# 重新打光 · 隔离无限画布演示

演示已确认，功能已正式接入无限画布源码。编辑器源码仍在 `frontend/`，`npm run relight:build` 生成并更新受版本管理的 `static/relight-editor/`；正式节点模块位于 `static/js/canvas-relight-node.js`。隔离服务直接复用这些正式资源，仅额外显示隔离数据提示。本轮不发布热更新或安装包。

```powershell
powershell -ExecutionPolicy Bypass -File tools/relight-lab/start.ps1
```

打开 <http://127.0.0.1:3026/demo>。启动需要 Node.js 与已有项目 Python 环境；首次运行安装约定版本的 npm 依赖。服务器只监听 `127.0.0.1`。

## 操作

1. 已放入原图与重新打光节点。点“打开打光编辑器”，拖动 ☀；滚轮控制光源前后距离。
2. 可调整颜色、强度、环境亮度、立体感、高光、阴影及遮蔽；切换原图/深度/法线，或按住对比。
3. 点“保存到节点”保存原图分辨率 PNG，灯光操作标记不会进入图片。取消保留上次保存结果。返回画布后点“导出打光结果”，在右侧的“重新打光 · 导出结果”专属节点组中追加图片，统一缩略图大小并按网格整理；同一打光节点此前未分组的导出图片会一并归组。打光节点输出端口自动连接到专属组的输入端口，同一组只保留一条连线。不同打光节点使用各自的组，可撤销/重做。
4. 选中图片，悬浮菜单可选择“重新打光”；“更多”可配置是否放进常用菜单。图片生成的输出图片菜单同样提供入口。
5. 可通过图片节点的“替换”上传自己的图片。更换输入会使旧打光结果失效。结果可连图片生成或 Output 下游。
6. 图片生成界面保持现有画布结构，演示未启用付费生成接口。

## 数据与模型

- 页面/引擎：读取正式 `static/canvas.html`、`static/js/canvas.js` 和打光模块，不再打锚点补丁。
- 演示画布/上传/输出：`本地资料/产出/验证输出/relight-lab-data/{canvases,media,depth-cache}`，可重启恢复，正式 `data` 不作为写入目标。
- 模型：复用 `data/system/models/depth/model_fp16.onnx` 及其 external data，使用现有 `DepthInference`（Depth Anything V2 Small，CPU）。只读校验和推理，不下载、不安装、不改权重或 manifest。
- 选择全场景深度是为了保留背景打光；没有使用会抠除背景的人物分割深度。已存在的高精度人物组件不作更改。
- 每张图片首次计算深度，之后按输入 SHA-256 缓存在演示目录。拖动使用 WebGPU，无重复模型推理或网络请求。
- 如已有模型位于其他目录：`python tools/relight-lab/server.py --model-dir <模型目录>`。
- 不加载正式应用 `main.py`，不初始化正式数据库、不读取账号/API密钥、不接入生成任务。

## 源码来源与适配

- virtual-light：<https://github.com/biaobiao2233/virtual-light>
- 拉取 commit：`1eca48fa35028b1223f45cdb3ef3d25ee025e88e`。
- 保留上游深度到法线、遮蔽、阴影与点光源 shader；把 DepthART 输出换成现有模型深度，视频外部纹理换成静态图片纹理，去掉渲染进图片的灯泡。
- 保留 MIT 及上游 TypeGPU 的第三方声明于 `frontend/vendor/`。`sample.jpg` 来自同一上游的示例图片。
- TypeGPU 官方 [skill](https://github.com/software-mansion-labs/skills/blob/main/skills/typegpu/SKILL.md) 按上游 AGENTS.md 要求阅读，仅用作开发指引，没有安装或更改全局技能。
- 该方案是单张图片的 2.5D 估算，无法保证准确移除强烈的原有阴影、复原镜面反射或不可见几何。

## 验证入口

```powershell
npm run build --prefix tools/relight-lab/frontend
python tools/relight-lab/verify.py
```

API 验证只创建带 `verify-` 前缀的隔离测试画布与上传文件，报告写入 `本地资料/产出/验证输出/relight-lab-verification/`。真实浏览器交互记录见任务264文档。

浏览器完成方图/竖图保存、Output连线及取消编辑检查后，可执行 `python tools/relight-lab/verify_outputs.py` 核对真实输出像素、原图分辨率、下游引用与已保存参数。

## 正式后端验收

`python tools/relight-lab/verify_production.py --serve` 使用独立数据目录及便携根目录启动正式后端（默认3027），校验真实鉴权、模型推理、缓存、上传、静态资源与工程持久化，保留运行供界面验收。隔离测试账号 `RelightFixture`，密码 `fixture-only`，仅存在于该验收目录。

正式 `/api/depth/estimate` 复用原有 Small ONNX 模型、CPU推理和输入大小限制。进程内缓存最多16张/32MiB，30分钟过期，不保存原图、不增加磁盘缓存；退出服务即释放。缺模型时显示组件准备入口，调用 `/api/depth/install` 后显示现有模型管理器进度。已有权重不会重复下载。正式安装/更新分发包含静态编辑器与MIT声明，不包含额外模型权重。

首次启动隔离正式后端时必须同时设置 `CANVAS_DATA_DIR` 与 `CANVAS_PORTABLE_ROOT`，且测试manifest标记无需旧数据迁移，防止旧版迁移扫描仓库 `本地资料/产出/验证输出/`。本脚本已内置该隔离设置。
