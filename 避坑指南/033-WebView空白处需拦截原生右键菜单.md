# 033-WebView空白处需拦截原生右键菜单

## 问题

在软件空白区域右键时，会弹出 WebView/浏览器原生菜单，包含返回、刷新、另存为、打印、发送到设备等入口。桌面软件里出现这类菜单会破坏沉浸感，也可能暴露不需要的浏览器操作。

## 原因

Tauri/WebView 页面默认继承浏览器的 `contextmenu` 行为。只要页面没有拦截 `contextmenu` 事件，右键空白处就会显示原生菜单。

## 处理

在所有页面都会加载的 `static/js/theme.js` 中统一监听 `contextmenu`：

```js
document.addEventListener('contextmenu', suppressNativeContextMenu, { capture:true });
```

普通界面区域调用 `event.preventDefault()`，文本输入框、文本域、可编辑区域以及显式标记 `data-native-context-menu` 的元素放行。

## 后续避免

新增页面时必须继续加载公共 `theme.js`，否则 iframe 内仍可能出现原生右键菜单。若某个区域确实需要浏览器原生右键菜单，给目标元素或父级加 `data-native-context-menu`，不要移除全局拦截。
