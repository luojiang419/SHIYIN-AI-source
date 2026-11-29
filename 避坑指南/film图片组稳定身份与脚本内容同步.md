# film 画布图片组稳定身份与脚本内容同步

## 问题表现
重复把图片组同步为脚本时，用户改写的镜头描述被清空；相同图片出现在另一个组时可能出现 cut_results.id 唯一键冲突。

## 触发条件
复用 StoryboardController.createOrReplaceBoardFromExternalImages 和 ShootingScriptController.createForStoryboard，把画布组转为脚本。

## 根本原因
external-cut ID 只以图片 stableId 为键，跨组重用原 ID 会撞主键；syncFromStoryboard 会将画板 caption 无条件写回脚本 content。

## 正确解决方案
外部图片 stableId 加上稳定组来源哈希；同步前按镜头 ID 保存已有 content，更新帧与顺序后恢复用户描述。原画板完全一致时复用现有脚本而不再次覆盖字段。来源键随工程包保存，不能每次刷新重新生成。

## 验证方法
film test/features/bridge/bridge_workflow_test.dart 使用临时真实 SQLite 与控制器验证重发、跨组、资产绑定和手改保留。SHIYIN tests/test_film_workflow.py 验证图幂等和 HTTP/工程包往返。

## 如何避免
调用现有导入/同步 API 前检查其数据库 ID 空间与字段覆盖策略，不能只看方法名称推断幂等和合并行为。

## 影响模块
film 画板/拍摄脚本/桥接，SHIYIN 图片组影视工作流。
