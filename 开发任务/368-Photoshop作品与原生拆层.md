# Photoshop 作品与原生拆层

当前状态：1.0.1 已签名并覆盖安装，修复作品首屏等待与卡片压缩。分支 feat/photoshop-works-split，基线 e3311a6f，交付见本分支 feat(photoshop) 提交。
下一步：重开 Photoshop 插件面板加载新资源，仍有缓存时保存工作后重启 Photoshop。
TODO 与阻塞：用户截图确认原生面板已打开，1.0.1 通过已安装面板文件和隔离后端验证，未直接操作当前 PS 会话；本机只具备 27.2 宿主，其他版本待实机验证。
最近验证：签名包、安装目录验签通过，安装退出码 0。后端隔离启动、资源鉴权和历史通过，26 项 Python 回归通过。布局检查仍有历史 SAM、Topaz 两个失效链接。

[CODEX_LONG_TASK_CONTINUE_V3]

## 交付

[插件说明](../tools/plugins/photoshop-works/README.md)。安装包、ZXP、双对象拆层实测 PSD 位于本地资料/Photoshop插件。后端回退原件 D:/Program Files/SHIYIN AI/backup/ps-works-368/original.exe，未中断运行中的画布进程。

本机配置的 SHIYING 模型目录返回 87 个模型，新增 gemini-nano-banana-3-c 和 Gemini 协议，原默认排序保持。用隔离画布后端和自制样图实调 1 次，约 27 秒，返回一张 1024×1024 RGBA PNG，Alpha 0–255，作品接口读到 1 条。没有重复请求计费模型。
已安装 HTML 通过 Chromium 测试桥连接隔离画布真实账号和作品接口，调用 Photoshop 27.2 COM 执行已安装 JSX。生成步骤回放上述真实响应。作品置入成功，透明作品拆为 2 层。当前图片层拆出 3 个原生层，保留隐藏原层，位移读回 20 像素，另存 PSD。测试后已关闭隔离后端。

## 1.0.1 素材浏览

本机日志中完整作品请求耗时 42558 毫秒。先请求 indexed-page，后台核对完整列表；前三批可从 96 条结果继续显示，缩略图按视口加载并限制 3 并发，刷新复用节点。卡片固定 130 像素，作品区独立滚动。
安装包验签、安装目录验签和文件比对通过。tests/photoshop-works-panel.cjs 验证 275、355、440、600 像素宽度，延迟同步、选择、滚动和加载更多通过。已安装 HTML 经 Chromium 测试桥连接隔离安装版后端，100 张样图预建索引，登录至首图 1217 毫秒（登录 1007 毫秒），首批 24 张，加载更多后 48 张。未调用收费模型。1.0.0 原件保留在安装目录 backup/ps-works-368/panel-1.0.0。
