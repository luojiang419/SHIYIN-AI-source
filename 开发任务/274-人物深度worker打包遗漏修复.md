[CODEX_LONG_TASK_CONTINUE_V3]

# 人物深度 worker 打包遗漏修复

当前状态：全部完成。修复热更新20261021140322已在局域网与魔搭双端激活，完整回读及缺失worker修复实测通过。
下一步：其他用户检查更新、应用并重启客户端，再重新提交原失败任务。本轮未替用户应用更新。
TODO：构建补齐 [x]；本机恢复 [x]；真实推理 [x]；专项回归 [x]；修复Git交付 [x]；候选验收 [x]；双端发布 [x]；发布Git交付 [x]。
最近验证：47项专项回归、本机两次真实推理、候选冻结包缺失worker自动补齐并真实推理通过；双端整包SHA、Range206及目录/计划签名有效，兼容入口与固定模型不变。
branch/commit：`fix/person-depth-worker-packaging`；功能提交34818ba2，发布记录见该分支HEAD；当日同步标记已为2026-10-21，本轮仅本地commit，不push。
阻塞：无。

根因：任务233的定向热修工具会携带人物深度 worker，但 `installer/pyinstaller/canvas-backend.spec` 常规重建只携带深度视频 overlay。任务273常规重建后端后仍保留人物深度校验逻辑，却未带上必需程序；2.0.13基线同样缺少该文件。源码运行直接使用Python worker，无法暴露安装版遗漏。

方案：增加人物深度 worker 的固定哈希校验与构建补齐工具，常规冻结构建和热更新选用已有后端均须通过同一门禁。只复用可信程序，不更换固定模型、运行时或重打全量安装器。本机直接补回应用附属文件，不重启客户端、不自动重跑付费生成。

验收：安装版同一后端进程可完成真实质量档深度推理；构建遗漏可自动补齐，损坏输入被拒绝；覆盖源码与冻结worker的相关回归通过。

## 实现与运行验证

- `tools/prepare-person-depth-worker.py`：按后端固定摘要校验资源，原子补齐EXE同级`worker-overlays`；已校验的缓存可直接复用，缺失/损坏输入拒绝构建。
- `installer/pyinstaller/canvas-backend.spec`：COLLECT完成后补齐必需程序；`tools/build-hot-update.py`和`tools/build-installer.ps1`在候选复制后再次补齐，兼容复用已有后端/跳过编译，保护已发布底包。
- `tests/test_person_depth_worker_packaging.py`：覆盖缺失、损坏、可信缓存、无效资源与环境变量指定资源。加上既有人物深度worker/组件/overlay和发布门禁，共47 passed。
- 本机从任务233保留的可信热修程序恢复应用附属文件；来源、复制目标与后端硬编码均为SHA-256 `2b75ee4c77e759ca0dc3467fabcca81c66696d444d3cefb7e9ea5d67683e70da`，64,904,429字节。固定模型和运行时依赖不变，没有重装组件。
- 真实HTTP质量档推理：首轮148.344秒（冷启动含模型加载），第二轮1.640秒；两轮均为`depth-anything-v2-large+birefnet`、8-bit灰度、929×1400，PNG SHA-256均为`6eae74aa610cd7e4552847c27dbf7e8b1b8b94d0f2834b8e15334120dd97c9d2`。已打开输出核对人物深度正常生成；测试输入为既有多人物姿势样本，不声明重新执行用户付费生成任务。
- 已实际运行常规PyInstaller后端构建，`dist/hot-backend/canvas-backend/worker-overlays/person-depth-worker-512.exe`存在且摘要出现在冻结客户端常量中。没有构建全量安装器或对外发布。
- 构建后缓存检查：`.build`0.601GiB、`.codex-tmp`0.347GiB，均低于20GiB。
- Python编译、安装器PowerShell语法解析、Git diff空白检查通过；安装器仅改候选门禁，未运行全量编译。
- 证据：`.codex-artifacts/person-depth-worker-packaging/`中的`installed-smoke.json`、两张深度图、`build.log`、`build-verification.json`和`cache.json`。

## 构建资源准备

可信worker是应用程序附属资源，存放于`dist/person-depth-worker-overlay/person-depth-worker-512.exe`，不进入源码Git或可清理构建缓存。新环境需从已校验发布产物提取同摘要文件，或设置`CANVAS_PERSON_DEPTH_WORKER_BUILD_SOURCE`为该文件绝对路径。也可用`python tools/prepare-person-depth-worker.py --backend-dir <候选后端目录> --source <可信worker文件>`补齐；摘要不匹配时必须中止，不以旧worker绕过。

## 2026-10-21 用户更新修复发布

用户明确要求发布更新让其他用户修复。沿用正式构建入口，复用已验证的2.0.13宿主和本任务重建后端，构建正常含后端热更新`20261021140322`，最低宿主2.0.7。5380文件、352044099字节，包SHA-256 `e1d340fae5236b2f127278713d998d40409a32c4a79ff6b94ace08ce6e8e8e8e`。

逐文件和ZIP内容/大小/SHA全部通过；前端与当前源码一致，宿主与2.0.13基线一致。与上版20261021125722相比仅增加必需worker，没有移除文件；103个冻结项目模块完全一致，后端其他差异仅重新构建的`base_library.zip`。固定模型没有重新打包。

模拟用户修复验收：隔离数据中保留固定模型和原运行时（只读复用依赖），初始不存在`person-depth-worker-512-vram.exe`；启动候选包内冻结后端，真实HTTP推理后自动生成正确摘要的worker，输出929×1400质量档深度PNG，8.797秒，SHA与本机两次输出一致。账号注册、生成/分析参数规范化、空输入拒绝和真实页面接口检查同时通过，无外部付费模型调用。

局域网发布已完成：实际IP入口整包SHA回读、Range206、目录签名及补齐计划签名通过；2.0.0/2.0.1/2.0.6保留20261013234000/min2.0.0兼容检查点，2.0.7及以后获得本次更新，计划最终目标均为本次序号；已应用本次序号不重复更新。当前全量基准仍2.0.13，固定模型台账SHA保持`b6af134be3a3e5f18f07d05dfc00bb9fcfbc05301858c9cbf80ee79affdb68a8`。

魔搭发布已完成：先上传并匿名完整回读352044099字节安装更新包核对SHA，再激活`public/latest.json`和更新兼容目录计划；最终公开目录及计划双签名、Range206、2.0.13全量入口全部通过。`public/latest.json`指向本次正常热更新，`public/catalog.json`保留旧兼容检查点payload，SHA仍为`b731b7ac3fee489478d0457335ea95ad266e0511a7d7cceeda61c3ecf8d0ddd4`。

发布证据保存在`.codex-artifacts/person-depth-worker-release/`，正式包位于`dist/hot-update/20261021140322/`；未运行全量安装器，未替用户应用更新或重启客户端。
