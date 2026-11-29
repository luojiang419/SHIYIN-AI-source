# Windows PowerShell 5.1 无 BOM 脚本中文路径乱码

## 现象

使用 UTF-8 无 BOM 保存的 `.ps1` 中直接写中文目录、文件名或 JSON 字段值，在 Windows PowerShell 5.1 执行时，中文字符串会被按系统 ANSI 编码解释，最终出现乱码路径、`Test-Path` 找不到文件，或生成内容合法但文案乱码的 JSON。

## 根因

Windows PowerShell 5.1 对无 BOM 脚本的默认解码与 PowerShell 7 不同。源码仓库通常使用 UTF-8 无 BOM，脚本中的非 ASCII 字面量因此存在兼容风险。

## 本次处理

- 打包脚本保持纯 ASCII；
- 用 ASCII 文件通配符 `Topaz*.md` 搜索文档；
- 用首行中的 ASCII 标记区分开发手册与源码包说明；
- 压缩包内使用 `Developer-Guide.zh-CN.md` 作为文档文件名；
- 中文文档正文仍保持 UTF-8，不影响阅读。
- 必须由脚本写入中文 JSON 值时，在脚本源码中保留 ASCII `\uXXXX` 转义，再通过 `ConvertFrom-Json` 解码为 Unicode；不要把中文直接写成 PowerShell 字面量。

## 后续规则

需要兼容 Windows PowerShell 5.1 的脚本应优先保持源码 ASCII。若必须使用中文字符串，应使用 ASCII Unicode 转义或明确以 UTF-8 BOM 保存，并在 Windows PowerShell 5.1 与 PowerShell 7 中分别测试。生成 JSON 后还必须按字段读取并断言预期中文，不能只验证 JSON 可解析。
