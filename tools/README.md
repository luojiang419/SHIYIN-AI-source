# 工具索引

工具按用途查找；发布和组件脚本保持现有命令入口。

| 类别 | 位置 |
| --- | --- |
| 功能插件 | [plugins](plugins/README.md) |
| 教程开发 | [tutorials](tutorials/README.md) |
| Python 环境引导 | [bootstrap](bootstrap/README.md) |
| 安装与热更新 | `build-installer.ps1`、`build-hot-update.py`、`publish-lan-hot-update.ps1`；遵循根目录 AGENTS.md |
| 模型与组件 | `build/prepare/publish/sync-*-depth-*`、`build-cutout-runtime-package.py` |
| AI片场 | `build-ai-set.mjs`：独立程序化片场构建；`patch-ai-set-backend.py`：保留安装版既有模块的后端增量构建；`npm run ai-set:test` 运行数据与真实WebGL验证，见[源码说明](../src/ai-set/README.md) |
| 回归检查 | `smoke-*`、`verify-*`、项目 `tests/` |
| 平台数据备份与恢复 | `platform/backup-platform.py`、`platform/restore-platform.py`，见[平台部署](../文档/开发指南/构建与发布/平台服务端部署.md) |
| 平台管理智能体 | [SHIYING 平台 MCP](mcp/shiying-platform-mcp/README.md)，管理员本机 stdio 入口 |
| 图片节点真实耗时 | `benchmark-image-node-real.cjs --execute --plan <本机计划.json>`：安装版独立画布、真实按钮、多参考付费生成及逐阶段计时；计划、图片和记录放忽略的本地资料，见[任务325](../开发任务/325-图片生成节点多参考时装耗时验证.md) |
| 图片工作流 API 增量 | `patch-image-workflow-backend.py`、`verify-image-workflow-backend.py`：核对主模块基线并隔离验证工作流目录及提交参数，见[任务321](../开发任务/321-MiniMax全工作流图片API与角色合成适配.md) |
| 创意设计增量 | `patch-commerce-creative-backend.py`：只增补当前安装后端的创意模块；验证后按任务记录同步，不构建全量安装器 |
| Atlas 编辑增量 | `patch-atlas-union-backend.py`：核对旧源码基线后定向更新 Atlas 冻结模块，可用 `--modules` 限定替换模块、`--add-modules` 增补新模块，保留其他安装模块和运行归档前缀；见[任务 303](../开发任务/303-重构视界多区域连贯重构与真实验证.md)、[任务 319](../开发任务/319-重构视界项目版本与历史缓存管理.md) |
| 教程下载增量 | `patch-tutorial-assets-backend.py`：保留原冻结模块，添加教程下载路由及静态媒体响应；见任务317 |
| 本机前端同步 | `sync-installed-web.py`：核对安装版前端与基线提交只差版本串后，把指定文件同步到 `app/web` 并备份原件；见[任务332](../开发任务/332-性能修复第三批与遗留问题.md) |
| 通用冻结后端增量 | `patch-frozen-overlay-backend.py`：按基线提交核对后整模块替换 canvas_core 模块，并自动对比 main.py 生成覆盖层（改动函数替换 `__code__`、新增路由正常注册）；`--add-module` 可加入冻结包中尚不存在的模块；见[任务331](../开发任务/331-全局性能瓶颈分析报告.md)、[任务335](../开发任务/335-画布退出丢失修改修复.md) |
| 上传等待增量 | `patch-upload-latency-backend.py`：核对基线后替换图片方向检查模块，并以覆盖层更新上传接口、缩略图预生成与电商任务列表，已改函数替换 `__code__` 保留原路由；见[任务331](../开发任务/331-全局性能瓶颈分析报告.md) |
| async路由I/O审计 | `audit-async-route-io.py --access-log <日志>`：列出直接同步I/O并按请求频率排序；不展开线程池闭包，见[任务333](../开发任务/333-性能修复后续执行计划.md) |
| 历史内联图片迁移 | `migrate-inline-media.py --data-root <离线数据根目录> --report <报告.json> --vacuum`：先备份与独立副本演练，再分批迁移、核对行数/媒体摘要并压缩；见[任务333](../开发任务/333-性能修复后续执行计划.md)。用户升级后由后端启动维护自动执行同类迁移，见[任务335](../开发任务/335-画布退出丢失修改修复.md) |
| 完整字形WOFF2 | `convert-web-fonts.py`：无损转换全部TTF字形，核对轮廓/hint/字符映射/排版表，更新字体CSS的内容版本键；保留原TTF用于回退 |
| 性能热路径增量 | `patch-perf-hotpath-backend.py`：核对基线后整模块替换AI片场服务与缓存维护，并以覆盖层更新作品列表快照，保留其他冻结模块；见[任务331](../开发任务/331-全局性能瓶颈分析报告.md) |
| API连接方式增量 | `patch-api-network-backend.py`：核对平台配置符号后增补自动/直连/代理路由，保留运行归档前缀；见[任务312](../开发任务/312-API代理直连与自动检测.md) |
| 一键复刻颜色来源增量 | `patch-pose-replicate-color-backend.py`：核对基线后更新复刻提示词、两处结果处理函数并增补受限追色模块，保留其他冻结模块与运行归档前缀；见[任务161](../开发任务/161-一键复刻服装保真与深度实测.md) |
| 一键复刻版型细节增量 | `patch-pose-pattern-backend.py`：核对基线后定向更新结构参考、视觉事实、原件透传及同角度牛仔下装原像素预对齐，保留原面料规则和其他冻结模块；见[任务327](../开发任务/327-一键复刻版型细节与真实生成验证.md) |
| 研究与效果分析 | `analyze-*`、`generate-levis-*`、`pose-replicate-*`、`lookbook-*` |

## 独立工具与实验项目

- [精简安装与按需资源](../开发任务/305-精简安装包与魔搭按需资源.md)：`build-optional-assets.py --publish` 构建/上传并匿名回读图库及worker；`stage-optional-assets.py` 排除图库并校验已发布组件清单；`verify-optional-assets.py` 用空安装验证真下载及离线重开。

- [character-sheet-lab](<character-sheet-lab/README.md>)：角色设计器正式画布接入、13视图编译、安装同步及独立回归演示工具。
- [3D 导演台增强](../src/director/README.md)：`npm run director:build` 构建并校验原生 Storyboarder 源码/模型，`sync-director-local.py` 合并并备份安装版及模型增量，`smoke-director-real.py` 验证真实助手工具循环。原生骨骼/旋转环/IK 浏览器验证见 `tests/director-storyboarder.test.mjs`。

- [角色合成工作台](../src/pose-gallery/README.md)：`prepare-pose-gallery-library.py` 准备个人自用图库，`sync-pose-gallery-local.py` 备份并增量同步本机安装版。
- 图库离线同步：`adopt-pose-gallery-offline.py` 保留现有图库；`patch-pose-gallery-cache-backend.py` 准备后端增量；`verify-pose-gallery-cache-frozen.py` 隔离启动校验冻结产物；`install-pose-gallery-cache-backend.py` 备份并更新安装磁盘；`pose-gallery-cache-lab.py` 用隔离API验证目录与同步。

- [atlas-batch-layers-demo](<atlas-batch-layers-demo/README.md>)
- [atlas-local-edit-demo](<atlas-local-edit-demo/README.md>)
- [batch-outfit-lab](<batch-outfit-lab/README.md>)
- [canvas-menu-lab](<canvas-menu-lab/README.md>)
- [click-segmentation-lab](<click-segmentation-lab/README.md>)
- [color-lab](<color-lab/README.md>)
- [depth-map-tuner](<depth-map-tuner/README.md>)
- [group-order-lab](<group-order-lab/README.md>)
- [relight-lab](<relight-lab/README.md>)
- [video-depth-lab](<video-depth-lab/README.md>)

这些实验项目具有自己的前端、服务、测试或打包配置，保留各自项目边界。

[返回项目总索引](../文档/README.md)
