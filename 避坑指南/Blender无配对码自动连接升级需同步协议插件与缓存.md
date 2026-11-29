# Blender 无配对码自动连接升级需同步协议、插件与缓存

## 问题现象

- 节点重新出现 6 位配对码。
- 主程序与 Blender 插件协议不一致，表现为无法连接或反复鉴权。
- CSS 源码看似使用深灰变量，但界面仍显示蓝色色块。
- 新主程序安装后，Blender 仍加载旧插件。

## 根因

1. 只修改节点 UI，没有同步后端路由、Bridge 协议和 Blender 插件。
2. 移除配对码时错误地连同鉴权一起移除，或把长期共享密钥暴露给浏览器。
3. `var(--card-solid)` 在节点作用域内被旧主题重定义为 `#171d29`，变量名正确但计算颜色仍为蓝黑色。
4. 修改统一主题 CSS 后未更新所有引用页和主壳 iframe 的缓存号。
5. Blender 已运行时旧插件占用端口；此时再启动第二个 Blender 不能解决插件版本问题。

## 正确做法

- 主程序 Bridge 和 Blender 插件必须同时使用 `shiyin-blender/2`。
- 共享密钥只保存在当前 Windows 用户的本地应用数据目录；浏览器只调用 `/api/blender/connect`，不接触密钥。
- 会话失效由后端自动重新鉴权和重试，不把运行态字段写入画布序列化数据。
- 节点内部中性深灰直接使用统一主题的 `--studio-panel` 计算色，并通过真实浏览器检查 `getComputedStyle`。
- 修改 `studio-unified.css` 后，同步更新 `canvas.html`、`canvas-list.html`、`smart-canvas.html` 以及 `index.html` 中画布 iframe 的缓存号。
- 安装器必须携带最新 Blender 插件和 Windows 安装脚本；检测到 Blender 已运行但插件未监听时提示更新/启用插件，不启动第二个 Blender。

## 最小验证清单

1. 节点文本不包含“配对码”，包含“启动 / 连接 Blender”。
2. 相机设置默认没有 `open` 属性。
3. 节点、连接区、相机设置区的实际计算背景色一致。
4. 插件协议为 `/2` 且存在 `authenticate`，代码不含 `pairing_code`。
5. 安装包暂存目录包含插件和 `Install-SHIYINBlenderAddon.ps1`。
6. 运行 Blender 专项、统一主题专项、Windows 安装脚本测试和全量测试。

