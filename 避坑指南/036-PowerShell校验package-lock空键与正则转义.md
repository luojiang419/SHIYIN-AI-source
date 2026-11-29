# 036 - PowerShell 校验 package-lock 空键与正则转义

## 现象

在做版本同步核对时，直接使用 PowerShell：

```powershell
Get-Content package-lock.json -Raw | ConvertFrom-Json
```

可能报错：

```text
The provided JSON includes a property whose name is an empty string, this is only supported using the -AsHashTable switch.
```

另外，把包含正则表达式的 `node -e "..."` 直接塞进 PowerShell 命令行时，`[]`、`"`、`\` 等字符也容易被 PowerShell 提前解析，导致 `ParserError`。

## 原因

- `package-lock.json` 的 `packages` 中可能包含空字符串键 `""`，PowerShell 的对象化 JSON 解析对空属性名兼容性不好。
- PowerShell 命令行字符串和 JavaScript 正则同时需要转义，嵌套后很容易发生解析冲突。

## 推荐做法

优先用 Node 从 stdin 执行核对脚本，避免 PowerShell 对 JSON 结构和正则表达式做额外解释：

```powershell
@'
const fs = require('fs');
const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const versions = {
  VERSION: fs.readFileSync('VERSION', 'utf8').trim(),
  package: read('package.json').version,
  packageLock: read('package-lock.json').version,
};
console.log(JSON.stringify(versions, null, 2));
'@ | node -
```

如果必须继续用 PowerShell 解析 `package-lock.json`，可在支持的 PowerShell 版本中使用：

```powershell
Get-Content package-lock.json -Raw | ConvertFrom-Json -AsHashTable
```

## 本次处理结论

本次 `1.0.51` 构建校验最终改用 `@' ... '@ | node -` 完成，确认以下文件版本全部同步为 `1.0.51`：

- `VERSION`
- `package.json`
- `package-lock.json`
- `src-tauri/tauri.conf.json`
- `src-tauri/Cargo.toml`
- `src-tauri/Cargo.lock`
- `main.py`
- `static/update-notes.json`

