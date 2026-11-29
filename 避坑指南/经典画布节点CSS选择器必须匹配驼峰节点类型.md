# 经典画布节点 CSS 选择器必须匹配驼峰节点类型

## 现象

一键复刻节点的 DOM 类名由节点类型直接拼接，实际为 `.poseReplicate-node`；仅编写 `.pose-replicate-node` 时，端口纵向位置和节点尺寸样式不会命中。

## 原因

经典画布使用 `node.type` 生成类名，类型采用 `poseReplicate` 驼峰命名；智能画布的 `specialType` 则采用 `pose-replicate` 短横线命名，两套画布的最终类名不同。

## 正确做法

共享样式同时覆盖 `.poseReplicate-node` 和 `.smart-pose-replicate-node`，并保留短横线兼容选择器。自动化测试必须显式断言经典画布驼峰选择器存在，页面验收再读取端口的计算后位置。
