# 发布流程 PowerShell 数组包裹问题

## 现象

GitHub Release 已存在且正文包含 `source-sha:<commit>` 标记，但 Actions 的“Resolve next release version and idempotency”步骤没有跳过，继续安装 Inno Setup 和准备重复构建。

## 根因

PowerShell 使用 `$releases = @(Invoke-RestMethod ...)` 接收本身就是数组的 GitHub API 返回值时，会形成多层数组。后续 `Where-Object` 检查到的是数组对象而不是每个 Release，`draft`、`body` 和 `tag_name` 的匹配结果失真。

## 修复

改为直接赋值 `$releases = Invoke-RestMethod ...`，仅在空值时补充空数组，使管道按 Release 元素执行筛选；同时为明确的维护提交提供 `[skip release]` 保护，避免仅修改发布流程时触发打包。

## 预防

涉及 PowerShell API 返回数组时，不要对已知数组响应再使用 `@(...)` 包裹；修改发布工作流后必须验证：已存在源码标记时 Node、依赖安装、Inno Setup、编译和发布步骤均为 skipped。
