# Photoshop 作品与原生拆层

当前状态：Windows CEP 插件、安装器、画布模型登记和本机安装完成。分支 feat/photoshop-works-split，基线 e3311a6f，交付见本分支 feat(photoshop) 提交。
下一步：保存工作后重启 SHIYING，按插件说明登录同一账号。
TODO 与阻塞：界面工具误认 Photoshop 窗口为 Codex 并阻止访问，未验证原生菜单点开面板；本机只具备 27.2 宿主，其他版本待实机验证。
最近验证：签名包、安装目录验签通过，安装退出码 0。后端隔离启动、资源鉴权和历史通过，26 项 Python 回归通过。布局检查仍有历史 SAM、Topaz 两个失效链接。

[CODEX_LONG_TASK_CONTINUE_V3]

## 交付

[插件说明](../tools/plugins/photoshop-works/README.md)。安装包、ZXP、双对象拆层实测 PSD 位于本地资料/Photoshop插件。后端回退原件 D:/Program Files/SHIYIN AI/backup/ps-works-368/original.exe，未中断运行中的画布进程。

本机配置的 SHIYING 模型目录返回 87 个模型，新增 gemini-nano-banana-3-c 和 Gemini 协议，原默认排序保持。用隔离画布后端和自制样图实调 1 次，约 27 秒，返回一张 1024×1024 RGBA PNG，Alpha 0–255，作品接口读到 1 条。没有重复请求计费模型。
已安装 HTML 通过 Chromium 测试桥连接隔离画布真实账号和作品接口，调用 Photoshop 27.2 COM 执行已安装 JSX。生成步骤回放上述真实响应。作品置入成功，透明作品拆为 2 层。当前图片层拆出 3 个原生层，保留隐藏原层，位移读回 20 像素，另存 PSD。测试后已关闭隔离后端。
