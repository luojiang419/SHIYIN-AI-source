# PowerShell 组合 `rg` 正则引号转义

## 问题

在 PowerShell 命令字符串中直接使用包含 `[^\"]` 等字符的双引号正则，并用分号继续拼接下一条 `rg` 命令，会先被 PowerShell 解析器处理，可能触发 `Array index expression is missing or not valid`，导致搜索根本没有执行。

## 原因

双引号字符串会让反斜杠、双引号和方括号组合进入 PowerShell 自身的语法解析，而不是原样传给 `rg`。

## 解决方式

- 优先把复杂正则放在 PowerShell 单引号字符串中。
- 两个复杂搜索拆成独立命令或独立工具调用，减少多层转义。
- 失败后先用简单关键词确认范围，再逐步收紧正则。

## 本次验证

改为单引号并拆分搜索后，成功定位 `universalPlanPreview`、`universalPlanHtml` 和 `ec-universal-plan` 的全部引用。
