# Lookbook本地Qwen路由与真实画布生成修复

当前状态：实现与真实生成验证已完成。
下一步：按需发布包含backend的热更新；本轮未构建或发布。
TODO：无开发遗留项。
最近验证：77项定向pytest通过；Key相关编辑断言补强后本地Qwen10项复测通过；真实带Key预检成功；源码画布生成成功并回填Output，质检88分；已安装客户端对照任务同样成功返回图片；git diff --check通过。
branch/commit：`fix/lookbook-local-qwen-generation` / 本文与实现一并提交（具体提交以Git HEAD为准）；未push。
阻塞：无。跨日后2026-10-15已检查当前分支无既有upstream，不自动创建远程分支，本轮仅本地提交。

[CODEX_LONG_TASK_CONTINUE_V3]

验收标准：配置Key和免密loopback本地Qwen均进入Lookbook路由；远程免密平台仍不可调用；服务离线或鉴权失败在故事生成前给出明确错误；从画布Lookbook节点提交真实Qwen生成，任务成功且图片显示在输出节点。

实际故障证据：用户已配置Key，保存地址为`http://127.0.0.1:8192`。原三次任务于2026-10-14 23:18–23:29失败，报`/images/edits`的`All connection attempts failed`；当前服务进程启动时间为23:41:45。当前同一Key查询`/v1/models`返回200，源码及已安装客户端真实生图均成功。因此故障属于本地服务连接不可用，不是未配置Key；初步发现的免密筛选问题是另外一项缺陷。

主要修改：

- `main.py`：本地Qwen默认端口8192，保留用户已有地址；统一本地Qwen判定，保留带Key鉴权及本机请求绕过代理；修复电商/Lookbook免密路由筛选。
- 在电商/Lookbook任务排队前用实际保存地址及Key检查`/v1/models`，5秒超时；连接失败提示具体地址与启动/端口检查，401/403单独提示Key验证失败。其他平台不额外探测。离线不进入故事和图片生成。
- `tests/test_local_qwen_image_provider.py`：覆盖带Key与无Key路由、远端无Key与禁用平台、保存端口及/v1重复处理、代理绕过、预检连接/鉴权/HTTP错误及排队前拒绝。

真实验收：

- 新建独立画布“Qwen2.1 Lookbook 实际生成验证”，ID `35abc87c41b54814aca50134ebc319ce`，没有修改用户原画布。
- 浏览器实际创建Lookbook和图片节点，上传原失败任务的人物参考并拖线到人物端口，选择`local-qwen-image` / `qwen-image-2.1-UC-Q6_K.gguf`，实际点击生成。单张1:1、1K，联网研究关闭，保留质检。
- 源码端口3043任务`ecommerce_4ca1bdeb7e9f494dbcf96fe510e90273`成功，图片`SHIYIN-000107-20261014.png`已出现在Output，真实生图约120秒、质检88分通过。
- 已安装端口3000使用同一参考和已生成规划提交对照任务`ecommerce_ba2fd455c7ca45b393256d885d35d852`成功，图片`SHIYIN-000108-20261014.png`保留。该次质检未达标，但生图调用成功，图片没有丢失。
- 修复后预检代码使用实际保存Key与8192服务再次调用成功。无需更改或重填用户Key。
- 截图与结果摘要保存在`.codex-tmp/lookbook-qwen-real/`；生成图片与测试画布保存在已安装软件当前登录账号的数据目录。
- 实测结束后关闭临时3043源码服务，恢复3000安装后端的运行标记。已在3000重新打开测试画布，确认人物参考、连接线、Qwen参数、Output图片及88分质检结果保存后仍显示；截图`installed-canvas-success.jpg`，浏览器保留该画布。

验证限制：额外电商测试筛选首次包含前端契约类，该类依赖仓库已删除的`static/gpt-chat.html`而setup失败；随后限定相关后端测试8项全部通过。未修复无关旧测试依赖。后台硬件诊断线程有原有编码错误，不影响本次生成。

缓存检查：`.build`14.17GiB、`.codex-tmp`11.40GiB，均低于20GiB，无需清理。用户已有未跟踪`tools/smoke-desktop-bootstrap.ps1`及`错误logs/`保持原样、不提交。
