# Grsai 平台卡片无 logo 时名称为空

## 现象

API 设置页中 Grsai 卡片可以点击，右侧编辑器显示 `Grsai API`，但左侧平台列表显示空白块。

## 原因

固定平台横幅卡片没有 logo 图片，名称依赖 `.provider-logo-fallback` 文字回退；该类默认 `display:none`，没有为无 logo 平台开启可见回退。

## 解决

- Grsai 回退名称增加 `provider-logo-fallback-visible` 类。
- CSS 仅对该显式类设置 `display:block`。
- 为渲染字符串和 CSS 可见性添加契约测试。

## 后续避免

新增没有图片资源的固定平台时，必须同时提供可见的文字回退或真实 logo 资源，不能只复用默认隐藏的 `.provider-logo-fallback`。
