# 安装包构建：PowerShell 路径与目录复制

## 问题

Windows PowerShell 执行 `tools/build-installer.ps1` 时，skill 源路径变量在路径拼接表达式中出现空值，导致 `Test-Path -LiteralPath $promptSkillSourcePath` 参数绑定失败。修复后又发现 `Copy-Item` 将目录内容直接落到 `app/skills`，而暂存资源校验要求存在 `app/skills/video-prompt-polish/...` 层级。

## 解决方案

- 源目录使用 `$projectRoot + '\\skills\\video-prompt-polish'`，避免依赖异常的路径变量拼接结果。
- 目标目录显式指定为 `Join-Path (Join-Path $stageRoot 'app\\skills') 'video-prompt-polish'`，保持安装包内 skill 根目录层级。
- 修改后先用 `-SkipBackend -SkipDesktop` 快速验证暂存与 Inno，再执行带运行时 smoke 的构建。

## 后续规避

Windows PowerShell 下不要假设复杂的 `Join-Path`/变量组合一定返回字符串；对目录复制要明确区分“复制目录本身”和“复制目录内容”，并以暂存校验脚本的预期层级为准。

## 2026-09-07：新增模型技能后首个子目录被展开

1.0.417 构建中，逐个复制模型目录到同一个父目录，首个 `hailuo` 的 SKILL.md / SOURCE.md 被放在 video-prompt-polish 根目录，其他目录正常。原检查只覆盖 H3，因此不能发现海螺缺失。

正确方式：每次显式构建含源目录名的目标路径，例如 `Join-Path $profileRoot $_.Name`，再 Copy-Item；不依赖父目录当前是否为空的复制语义。构建脚本同时检查全部七组模型 SKILL.md 的存在性与非空。

验证方法：将安装暂存中七组 SKILL.md 与源码逐个比对字节，确认不存在被展开的首个目录；仅修复资源复制时复用后端和桌面编译结果，重新执行暂存、smoke 与 Inno Setup。
