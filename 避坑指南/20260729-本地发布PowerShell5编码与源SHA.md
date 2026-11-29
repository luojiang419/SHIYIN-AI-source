# 本地发布的 PowerShell 5 编码与源 SHA

## 问题一：无 BOM UTF-8 脚本在 Windows PowerShell 5 解析失败

### 现象

发布脚本在 PowerShell 7 下语法正常，但通过 `powershell.exe -File` 运行时，中文源码显示为乱码，并在 Here-String 内报 `Missing expression after unary operator '-'`。

### 原因

Windows PowerShell 5 对无 BOM UTF-8 源文件按系统代码页解释；部分 UTF-8 字节被误解码后破坏语法。PowerShell 7 默认按 UTF-8 读取，因此只做 PowerShell 7 语法检查发现不了该问题。

### 处理

- 发布脚本自身需要兼容 PowerShell 5 的元数据行改用 ASCII。
- 中文发布说明使用 `Get-Content -Encoding UTF8` 显式读取。
- 增加 Windows PowerShell 5 实际进程解析探针，不能只使用 PowerShell 7 Parser。

## 问题二：含中文的 GitHub JSON 返回 Problems parsing JSON

### 现象

Manifest PUT 成功，但创建含中文正文的 Release 时 GitHub 返回：

```text
Problems parsing JSON
```

### 原因

Windows PowerShell 5 的 `Invoke-RestMethod` 接收普通字符串 Body 时没有稳定保证以 UTF-8 发送。Manifest 的正文是 Base64 ASCII，所以能成功；Release 正文直接包含中文，因此失败。

### 处理

```powershell
$json = $Body | ConvertTo-Json -Depth 10 -Compress
$parameters.Body = [Text.Encoding]::UTF8.GetBytes($json)
$parameters.ContentType = "$ContentType; charset=utf-8"
```

所有 GitHub JSON 请求都统一走这个入口。

## 问题三：发布参数中的源 SHA 不能手写或推测

### 现象

一次重试把人工填写的 40 位字符串当成源 SHA，格式校验能通过，但与真实提交不一致，导致公共发布清单绑定错误值。

### 原因

`^[0-9a-f]{40}$` 只能证明格式合法，不能证明 SHA 真实存在或就是当前 HEAD。短 SHA 也不能靠补字符推导出完整 SHA。

### 处理

- 每次发布前都用 `(git rev-parse HEAD).Trim()` 动态读取完整 SHA。
- 推送后用源仓库远端 main 再核对一次。
- 发布脚本应进一步增加源仓库提交存在性校验，后续可作为独立增强；本次通过发布清单、源 main 和 Release 正文交叉验证。
- 若错误清单已经创建，先确认路径、版本、资产名和摘要均属于本轮，再原位修正；不得盲目覆盖其他版本。

## 问题四：发布后远端 API 偶发 TLS 超时

### 处理

- Git/下载按项目约定临时使用 `http://127.0.0.1:7890`，不改全局设置。
- 查询命令必须设置重试和超时，禁止无限等待。
- API 单端点持续失败时，可用等价的 `git ls-remote` 验证 main/Tag，用 `raw.githubusercontent.com` 验证清单，用固定 Release URL 验证校验文件。
- 只有引用、Release、资产、摘要和客户端匹配全部通过后才报告发布成功。

