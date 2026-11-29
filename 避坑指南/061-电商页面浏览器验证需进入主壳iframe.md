# 061-电商页面浏览器验证需进入主壳 iframe

## 背景

验证电商页参考类型控件时，第一次交互脚本等待：

```js
location.pathname.includes('/static/ecommerce.html') || !!document.getElementById('ecommercePage')
```

结果超时。原因是桌面主壳加载的是顶层页面，电商专用页实际运行在 `#frame-ecommerce` iframe 内，不是顶层 `location.pathname`。

## 正确做法

浏览器验证应先等待主壳 iframe：

```js
document.readyState === 'complete' && !!document.getElementById('frame-ecommerce')
```

再进入 iframe 查询电商页面元素：

```js
const frame = document.getElementById('frame-ecommerce');
const doc = frame.contentDocument;
const win = frame.contentWindow;
doc.querySelector('[data-reference-type-button]');
```

如果需要派发鼠标或键盘事件，事件构造器也尽量使用 iframe 的 `contentWindow`：

```js
label.dispatchEvent(new win.MouseEvent('dblclick', {
  bubbles:true,
  cancelable:true,
  view:win,
}));
```

## 本次结论

按 iframe 方式重跑后，验证通过：

- 旧 `data-reference-type-name` / `data-tryon-reference-type-name` 数量为 0。
- 每个参考类型行只有 1 个下拉按钮。
- 双击类型文字后，原按钮位置出现 `.ec-reference-type-inline-input`。
- 输入提交后，按钮文字和当前选中 option 文本同步更新。

