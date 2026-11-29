# 无限画布媒体回收不得使用空白占位与 content-visibility

## 问题表现

无限画布中的图片或视频节点无征兆变空。点击空节点后媒体恢复，但其他节点又可能转为空白。

## 触发条件

- 媒体驻留预算会回收未选中或不在视口窗口内的图片。
- 点击节点后，选中状态会把该节点标记为 pinned 并触发恢复。
- 大量媒体节点位于带 `transform` 的世界坐标容器中，同时对媒体子树使用 `content-visibility:auto`。

## 根本原因

旧驻留方案把 `<img>` 替换成无内容 `<span>`，因此回收状态本身就是用户可见的空节点。点击恢复一个节点时，驻留预算仍会继续回收其他未 pinned 节点，形成“空白转移”。

同时，Chromium/WebView2 对 transform 世界内的 `content-visibility:auto` 子树存在 paint skipping 风险；交互引发局部重绘后，媒体数据和 `src` 仍在，但可视像素可能消失。

压力测试还确认两条独立阻塞链：队列媒体如果同时保留原生 `loading="lazy"`，Chromium 会在大比例 transform 下延迟 `currentSrc` 和 `load`；Service Worker 如果在 `cacheResponse()` 中同步等待全库 `trimCache()`，缓存超过上限后即使后端已返回，图片响应也会被缓存裁剪阻塞并触发 20 秒 watchdog。

## 无效尝试

- 只增加媒体队列重试、超时和视口未就绪保护。
- 平移期间临时把 `content-visibility` 改成 `visible`，结束后再恢复 `auto`。
- 用空白渐变 `<span>` 替换远区图片，期待进入视口后恢复。
- 只用 7 个媒体节点验证离屏占位和恢复，不覆盖驻留预算。
- 自有媒体队列和浏览器原生 `loading="lazy"` 同时启用。
- 在把图片响应返回页面前同步等待 CacheStorage/IndexedDB 全库裁剪。

## 正确解决方案

1. 图片回收时保留同一个 `<img>`，把本地媒体切换为 96px 低清预览，禁止清空 `src` 或替换成无内容元素。
2. 重新进入窗口后先保留低清像素，再由媒体队列升级到 512px 预览。
3. 无法得到更小源或低清源与当前源相同时，不标记为已回收，避免预算统计虚假下降。
4. transform 世界内的媒体子树完全禁止 `content-visibility` 和 `contain-intrinsic-size`。
5. 队列并发、空间索引、视口窗口和视频释放逻辑可以继续保留。
6. 队列媒体使用无初始 `src` + `loading="eager"`，网络并发只由自有队列控制。
7. Service Worker 只等待当前响应写入，缓存裁剪必须后台串行执行；客户端显式激活 waiting worker。
8. 连续视口变化期间延迟驻留扫描和低清升级；取消/重试恢复既有 96px `src`。
9. 远区 DOM 使用空间索引明确维护的 `visibility:hidden`，禁止恢复浏览器启发式 `content-visibility`。

## 验证方法

- 真实页面加载超过驻留上限的媒体节点。
- 缩放或平移触发远区降级，断言所有 `<img>` 仍有非空 `src`，不存在 `data-media-resident-placeholder="1"`。
- 断言可见媒体不使用 96px 低清源且 `naturalWidth/naturalHeight` 非 0。
- 点击可见节点后重新统计全场，空 `src` 和空占位仍为 0。
- 返回全景后所有媒体恢复 `loaded`，低清残留为 0。
- 检查 computed `contentVisibility` 均为 `visible`，控制台无新增 warning/error。
- 使用超过 500 个唯一预览 URL 验证 Service Worker 裁剪期间没有 20 秒 timeout。
- 通过 CDP 确认 GPU renderer，并分别记录普通画布平移和极端小地图寻址，禁止混用两种结果。

## 如何避免

- 测试不得把“图片元素被删除”或“`src` 被清空”当作成功条件。
- CSS 契约必须禁止 `content-visibility\s*:`，不能只检查平移时是否临时覆盖。
- 小规模页面回归不能替代超过驻留预算的真实状态切换测试。

## 影响模块

- `static/js/canvas-media-queue.js`
- `static/js/canvas.js`
- `static/js/smart-canvas.js`
- `static/css/canvas.css`
- `static/css/smart-canvas.css`
