# film 导出不能依赖打开网页

## 问题表现
导出后打开文档目录；画布准备资产首次连接失败后不再自动恢复；工程虽然有节点，脚本却要等页面打开后才建立。

## 根本原因
使用 explorer.exe 打开编辑器 URL 且忽略结果；发送端只检查 ok；节点初始化依赖前端 sync；film 只绑定 3211，绑定失败不重试；前端 workflowAttempt 抑制失败后的再次同步。

## 正确解决方案
导出和脚本初始化都在两端后端完成，先持久化工程，再回调 film 同步脚本，保存三步快照后返回明确回执。服务离线不删除工程，重导按 bridge_id 补齐。两入口不自动打开网页或目录。film 限定本机 3211–3219 避让，SHIYIN 按源项目发现；前端只重试 sync/snapshot，不能自动重放生成。

## 验证方法
SHIYIN tests/support/film_workflow_http_check.py 验证无页面初始化、失败保留与恢复。film test/features/bridge/bridge_shiyin_live_test.dart 在 FILM_SHIYIN_TEST_PORT 指定的隔离后端上执行真实双向 HTTP；不得指向日常数据目录。源代码通过后仍须区分 Release 构建与用户已安装客户端。

## 影响模块
film 桥接服务/两个导出入口，SHIYIN bridge_sync/film_workflow/main 接口及 canvas-film-workflow 前端。
