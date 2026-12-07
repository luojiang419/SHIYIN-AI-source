# LinkFox 图转视频 V3 恢复

[CODEX_LONG_TASK_CONTINUE_V3]

- 当前状态：修复、真实生成和本机安装交付已完成。
- 下一步：用户可在已重启的 2.0.34 安装版继续使用 LinkFox Fast。
- TODO：无。
- 最近验证：Fast 真实任务 `2129823978075848704` 成功并完整解码；本机安装后端与数据库健康检查通过。
- 分支与提交：`fix/linkfox-v3-submit`，实现提交 `e50fa401`，当日 GitHub 同步检查已完成，本任务本地提交。
- 阻塞：无。

## 原因与修复

安装版近期三条 Fast 任务均在提交时收到 HTTP 200 非 JSON 响应，未取得上游任务 ID。使用本机配置查询旧技能网关的历史任务得到 HTTP 403。有无显式 JSON 请求头时，响应分别为 JSON 和 XML。查询官网 V3 套餐返回业务码 200。

官网 Skill 1.0.1 与图转视频 V3 使用 Bearer 鉴权、公开模型码和统一任务查询。默认网关下的 Seedance 2.0、Fast、Mini、可灵 Omni、可灵 2.6 和 HappyHorse 走 V3 提交，使用 V3 上传图片并按任务 ID 查询。异步轮询间隔至少 10 秒。旧任务继续按记录中的网关查询。海螺 2.3 与 Wan 2.6 暂走原网关，实时 V3 模型目录未给出这两个旧模型的对应公开模型。

- [官网 Skill](https://wiki.linkfox.com/docs/linkfox-ai/skill)
- [图转视频 V3](https://wiki.linkfox.com/docs/linkfox-ai/image-to-video-v3)

## 真实生成与本机交付

- 画布异步任务入口使用一张合成蓝盒图提交 Fast 最小档位，5 秒、480p、16:9、无声。单次提交返回任务 `2129823978075848704`，平台状态 `3`，消耗 105 点，约 245 秒后视频已保存。
- 成片存于 `本地资料/测试记录/LinkFox-V3-20261207/seedance-2.0-fast-5s-480p.mp4`。H.264，864×496，121 帧，5.041667 秒，无音轨，`ffmpeg` 完整解码通过。
- 接口定向测试 91 项通过。完整定向测试有一项已知 CSS 断言失败，基线样式包含密钥弹窗使用的 `rgba()`。布局检查报告「避坑指南」两条已有失效链接，任务索引链接有效。
- 只构建和替换本机后端 EXE。冻结包应用模块比对仅 `main` 和 `canvas_core.linkfox_video` 有变，使用安装版原依赖的隔离实例启动通过。正式安装已重启，端口 `7777`，后端 PID `44028`，应用与数据库健康均正常。原件备份于 `D:\Program Files\SHIYIN AI\backup\linkfox-v3-20261207-142821\canvas-backend.exe`。
- `.build` 和 `.codex-tmp` 分别约 8.905 GiB 与 16.700 GiB，均在缓存上限内。
