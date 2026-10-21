[CODEX_LONG_TASK_CONTINUE_V3]

# 人物深度 worker 打包遗漏修复

当前状态：本机已恢复，常规后端构建及热更新/安装器候选补齐门禁完成；不重启用户客户端即可使用。
下一步：用户重新提交原失败任务。其他设备需要后续发布包含本修复的热更新；本轮未发布。
TODO：构建补齐 [x]；本机恢复 [x]；真实推理 [x]；专项回归 [x]；Git交付 [x]。
最近验证：47项专项回归通过；真实安装版同一后端PID210224连续两次HTTP200，929×1400质量档PNG摘要一致；常规PyInstaller构建成功，包内worker摘要与冻结后端常量一致。
branch/commit：`fix/person-depth-worker-packaging`，提交见该分支HEAD；当日同步标记已为2026-10-21，本轮仅本地commit，不push。
阻塞：无。

根因：任务233的定向热修工具会携带人物深度 worker，但 `canvas-backend.spec` 常规重建只携带深度视频 overlay。任务273常规重建后端后仍保留人物深度校验逻辑，却未带上必需程序；2.0.13基线同样缺少该文件。源码运行直接使用Python worker，无法暴露安装版遗漏。

方案：增加人物深度 worker 的固定哈希校验与构建补齐工具，常规冻结构建和热更新选用已有后端均须通过同一门禁。只复用可信程序，不更换固定模型、运行时或重打全量安装器。本机直接补回应用附属文件，不重启客户端、不自动重跑付费生成。

验收：安装版同一后端进程可完成真实质量档深度推理；构建遗漏可自动补齐，损坏输入被拒绝；覆盖源码与冻结worker的相关回归通过。

## 实现与运行验证

- `tools/prepare-person-depth-worker.py`：按后端固定摘要校验资源，原子补齐EXE同级`worker-overlays`；已校验的缓存可直接复用，缺失/损坏输入拒绝构建。
- `canvas-backend.spec`：COLLECT完成后补齐必需程序；`tools/build-hot-update.py`和`tools/build-installer.ps1`在候选复制后再次补齐，兼容复用已有后端/跳过编译，保护已发布底包。
- `tests/test_person_depth_worker_packaging.py`：覆盖缺失、损坏、可信缓存、无效资源与环境变量指定资源。加上既有人物深度worker/组件/overlay和发布门禁，共47 passed。
- 本机从任务233保留的可信热修程序恢复应用附属文件；来源、复制目标与后端硬编码均为SHA-256 `2b75ee4c77e759ca0dc3467fabcca81c66696d444d3cefb7e9ea5d67683e70da`，64,904,429字节。固定模型和运行时依赖不变，没有重装组件。
- 真实HTTP质量档推理：首轮148.344秒（冷启动含模型加载），第二轮1.640秒；两轮均为`depth-anything-v2-large+birefnet`、8-bit灰度、929×1400，PNG SHA-256均为`6eae74aa610cd7e4552847c27dbf7e8b1b8b94d0f2834b8e15334120dd97c9d2`。已打开输出核对人物深度正常生成；测试输入为既有多人物姿势样本，不声明重新执行用户付费生成任务。
- 已实际运行常规PyInstaller后端构建，`dist/hot-backend/canvas-backend/worker-overlays/person-depth-worker-512.exe`存在且摘要出现在冻结客户端常量中。没有构建全量安装器或对外发布。
- 构建后缓存检查：`.build`0.601GiB、`.codex-tmp`0.347GiB，均低于20GiB。
- Python编译、安装器PowerShell语法解析、Git diff空白检查通过；安装器仅改候选门禁，未运行全量编译。
- 证据：`.codex-artifacts/person-depth-worker-packaging/`中的`installed-smoke.json`、两张深度图、`build.log`、`build-verification.json`和`cache.json`。

## 构建资源准备

可信worker是应用程序附属资源，存放于`dist/person-depth-worker-overlay/person-depth-worker-512.exe`，不进入源码Git或可清理构建缓存。新环境需从已校验发布产物提取同摘要文件，或设置`CANVAS_PERSON_DEPTH_WORKER_BUILD_SOURCE`为该文件绝对路径。也可用`python tools/prepare-person-depth-worker.py --backend-dir <候选后端目录> --source <可信worker文件>`补齐；摘要不匹配时必须中止，不以旧worker绕过。
