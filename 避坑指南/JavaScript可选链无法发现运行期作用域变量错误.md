# JavaScript 可选链无法发现运行期作用域变量错误

## 问题现象

为画布节点增加资源清理时，清理语句被误插入全量 `render()` 循环，并引用了只在 `refreshNodes()` 中声明的 `current`。`node --check` 与基于文本的契约测试均通过，但真实页面创建 720 节点时出现 `ReferenceError: current is not defined`，节点被渲染保护逻辑跳过。

## 根因

`window.CanvasSpecialNodes?.disposePanoramasIn?.(current)` 在语法上完全合法；可选链只保护对象或方法为空，不会保护参数表达式中的未声明变量。只有执行到该分支时才会抛出运行期错误。

## 正确处理

- 全量 `render()` 在移除旧 DOM 前，对已知根容器统一调用 `disposePanoramasIn(nodesEl)`。
- 局部 `refreshNodes()` 仅在取得 `current` 节点元素之后，再调用 `disposePanoramasIn(current)`。
- 涉及 DOM 生命周期和事件分支的修改，除语法检查与契约测试外，必须用真实页面至少完成一次节点创建、重绘和控制台错误检查。

## 后续规避

新增运行期作用域相关代码后，不能只依赖 `node --check`；应搜索变量声明位置，并执行能够实际进入新增分支的交互测试。
