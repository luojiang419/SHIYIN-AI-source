# 智能画布选中态不可触发全景 WebGL 重建

## 现象

智能画布中，720° 取景器导入或连接全景图，并从输出端连接任意下游节点后，点击画布空白区域会出现一帧黑屏；启用人偶覆盖层后更明显。

## 根因

空白点击本来只需要取消节点选中，但旧实现调用了全量 `render()`。智能画布全量重绘会释放被替换的全景 WebGL 纹理、缓冲、程序和上下文，再创建新画布并异步加载全景纹理。释放与新纹理就绪之间会暴露黑色 WebGL 背景；人偶的透明 Canvas 覆盖层同时重建，使闪烁更容易被看见。

## 正确做法

- 仅选中、取消选中或切换连线高亮时，调用 `syncSelectionUi()` 和 `updateComposer()` 做局部界面同步。
- 只有节点结构、节点正文或需要重新绑定控件的状态真正变化时，才调用全量 `render()`。
- 全量替换全景节点前仍要调用 `disposePanoramasIn()`，避免 WebGL 上下文泄漏；不能为了消除闪烁删除资源释放逻辑。
- 为选中态处理增加合同测试，明确断言空白点击处理函数不得包含 `render()`。

## 验证

- `python -m pytest tests/test_canvas_special_nodes.py -q`
- `node --check static/js/smart-canvas.js`
- `python -m pytest -q`
- `cargo check --manifest-path src-tauri/Cargo.toml`

修复版本：1.0.156。
