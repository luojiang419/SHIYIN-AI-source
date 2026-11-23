# 角色设定设计器演示

正式功能已接入“无限画布 → 影视制作 → 资产筹备 → 角色设计器”。节点点击“设计角色”打开共用创意设计骨架的全屏页，沿用软件主题、已有图片API、标准输出组和作品管理。本目录保留独立演示与验证工具，正式应用运行不依赖演示端口。

```powershell
git clone https://github.com/ukr8b3g-cmyk/H3-Character-Sheet-Designer.git 本地资料/研究素材/H3-Character-Sheet-Designer
python tools/character-sheet-lab/server.py
```

如源码已存在，不重复克隆。默认安装版位置为 `D:\Program Files\SHIYIN AI`，可通过 `--installed` 调整；上游位置可通过 `--source` 指定。Python 使用本项目开发环境，需已安装 FastAPI、uvicorn、Pillow 与主后端依赖。无需加载 ComfyUI、torch、H3 权重。

演示只读安装版 `canvas.db` 中 `shiying` 的 API 配置，凭据经当前用户 DPAPI 解密后仅传入隔离后端进程，前端不接触凭据。复用 `main.execute_ai_image_batch`，使用已配置模型，生成会实际调用付费 API。输出、脱敏请求与结果清单保存到 `本地资料/产出/验证输出/角色设定设计器演示-20261102/`；隔离运行缓存位于 `.codex-tmp/character-sheet-lab/`。

支持：最多四张人物/部位图、13 视图选择、预设、布局开关、部位要求与角色分工、真实图片任务、结果下载、模板裁切、提示词与 JSON 导出、已完成案例查看。当前连线只用于展示接入位置。布局裁切不做语义检测，生成后需检查边界。

上游 v1.3 编译模块直接从拉取的源代码加载，保留原始项目及 LICENSE、NOTICE；演示新增独立适配层，未复制或使用其许可范围外的角色贴图、SVG artwork、截图和模型。上游 commit `abdd8c5`。本轮静态设定表验证使用安装版 `gemini-3-pro-image-preview`，与上游原生 H3 Ref2VA 的视觉效果和运行性能应分别评价。

详细分析、方案与验收见[任务 298](../../开发任务/298-角色设定设计器源码分析与集成演示.md)。

## 正式画布交互验证

正式节点的 UI 位于 `static/js/canvas-character-sheet.js`，确定性静态图片适配位于 `static/js/character-sheet-core.js`，样式直接使用软件主题变量。节点仅保留结果与“设计角色”入口，详细操作在全屏页中进行；生成复用标准图片异步任务，输出进入正常输出组。

`canvas_server.py` 为隔离验证工具，加载正式 `static/canvas.html`，不访问用户画布。需要 `--artifacts` 指定验证产出目录，`--sample-file` 指定测试参考图。默认禁止生成，明确加 `--live` 后才调用安装版配置 API，默认限制 2 次真实生成；`--web-root` 可切换到安装版 `app/web` 验证实际资源。该工具不作为产品运行依赖。

`sync_installed.py --report <本地报告路径>` 只准备同步计划；加 `--apply` 后备份并更新本机 Web 文件。脚本以改造前 `e921f725` 为三方合并基线；安装版已集成旧版本时必须通过 `--base-ref` 指定其对应版本（本轮为 `3ce3a6dc`），保留安装版其他修改和运行时 HTML 参数。同步包含用途分类菜单和专用样式的缓存标识，不构建安装器或发布热更新。
