# 画布媒体组兼容与缩略图DOM复用

## 表现与根因

组内换序后图片已显示，却反复出现“资源加载中”；只在renderNode内读取DOM索引并复用图片，松手后仍会重新加载。画布引擎先执行onNodeUnmount并清除索引，再创建新节点，所以渲染时无法通过索引可靠获取旧DOM。

把旧Output直接改成group还会破坏任务查找、进度、轮询恢复和生成结果追加；用URL作为子节点身份会错误合并重复素材，复制组时不重映射归属则会关联回原组。

## 解决方法

- 列表局部刷新先保存旧图片，创建新输入项并绑定交互，再按原始/预览URL签名移回已解码图片。整节点更新使用CanvasEngineBridge.onNodeReplace传入的previous/fresh，避免在已清空索引里寻找旧节点。
- Output保留type/images/_pending任务协议，呈现为平台组和真实媒体子节点；每个媒体记录持久化独立ID，与图片URL区分。
- 同步时区分后端追加/替换与用户改图/移出/删除。保留旧输入块的位置，展开为组内引用，不能简单删除旧输入ID后追加到末尾。
- 复制/导入重映射组与子节点ID，单独复制媒体解除原归属。复制已完成快照，不复制绑定到原任务的_pending。
- 动画仅改变呈现，模型顺序实时更新。使用固定布局格位作为命中目标，避免其他卡片动画中的位置导致反复跳号。

## 验证

2026-10-21：正式画布28项兼容断言、三主题拖动及减少动态效果、图片/视频提交与轮询、本地模拟失败恢复和生成中刷新均通过。相关pytest 21通过。实现见static/js/canvas-platform-groups.js、canvas-group-motion.js、canvas-input-motion.js；测试入口tests/support/platform_group_production_cases.js只允许隔离回归画布运行。详情见开发任务267。
