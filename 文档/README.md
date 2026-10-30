# 项目文档索引

本页是项目资料的统一入口。新增内容按用途归类；实际功能、发布约定和任务状态以当前源码、根目录 AGENTS.md 及对应任务记录为准。历史方案用于理解设计，不代表当前全部生效。

| 要做的事情 | 从这里开始 |
| --- | --- |
| 新加入项目、安装与运行 | [使用说明](使用说明/README.md) |
| 查功能设计、API 接入、画布和电商方案 | [开发指南分类索引](开发指南/README.md) |
| 开发 Chrome、Photoshop、Blender 插件 | [插件开发入口](../tools/plugins/README.md) |
| 开发教程、接入录像、构建培训材料 | [教程开发指南](开发指南/教程开发.md) · [教程工具](../tools/tutorials/README.md) |
| 接续正在开发的功能 | [开发任务索引](../开发任务/README.md)，先读对应任务再核对代码 |
| 排查历史疑难问题 | [避坑指南索引](../避坑指南/README.md) |
| 找独立实验工具和验证入口 | [工具索引](../tools/README.md) |
| 查软件内置提示词与制作技能 | [技能目录](../skills/README.md) |
| 查版本发布说明 | [当前发布说明](../release-notes/current.md)；发布命令以 [AGENTS.md](../AGENTS.md) 为准 |
| 查历史报告、界面演示 | [归档报告](归档报告/README.md) · [设计与演示](设计与演示/README.md) |
| 找本机案例、研究素材、测试截图、生成结果 | [本地资料索引](../本地资料/README.md)，仅本机可用 |
| 按旧路径找文件 | [迁移对照](目录迁移对照.md) · [机器可读映射](目录迁移映射.json) |
| 查根目录文件用途与归类 | [根目录布局](根目录布局.md) · [开发配置](../config/README.md) · [打包配置](../installer/pyinstaller/README.md) |

## 项目边界

- 主应用：`main.py`、`canvas_core/`、`static/`、`src/`、`src-tauri/`；桌面占位页在 `desktop-placeholder/`。
- 独立模块：[Atlas](../atlas-reconstruct-vision/README.md)、`person_depth_worker/`、`distribution/`；独立项目的任务、测试和 outputs 保持自身边界。
- 构建与分发：`installer/`、`tools/`、`CLI/`、`release-notes/`；依赖、运行时、固定模型和用户 data 保留既有位置。
- `.agents/skills/` 是开发代理技能发现入口；`skills/` 是应用内置技能，职责不同，分别保留。
- 本地资料整体忽略，不自动提交素材、账号、私钥和 API 凭据；Git 原先已经跟踪的归档文件继续保留其版本记录。

## 后续归档规则

1. 使用说明放 `文档/使用说明/`；长期设计放 `文档/开发指南/<主题>/`，优先更新现有方案，保留确有参考价值的不同版本。
2. 跨模块任务继续使用唯一的 `开发任务/数字序号-功能名称.md`；不要另起进度目录，旧快照只供查阅。
3. 插件源码放 `tools/plugins/<插件名>/`；教程工具及共享 CSS/JS 放 `tools/tutorials/`；教程页面和媒体仍在 `static/tutorial/`。
4. 本机演示案例放 `本地资料/教程案例/`，研究材料放 `本地资料/研究素材/`，验证输出、创作输出、分析报告和生成图片放 `本地资料/产出/` 的对应子目录。
5. 添加、删除或移动文档时更新对应分类 README；修改路径时检查调用方、安装脚本、测试和相对链接。运行 `python tools/verify-repository-layout.py` 检查结构及索引。
