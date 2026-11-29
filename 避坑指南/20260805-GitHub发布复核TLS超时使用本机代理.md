# GitHub发布复核TLS超时使用本机代理

## 问题

发布 v1.0.124 后，直连执行以下 GitHub API 复核命令时出现瞬时错误：

```text
unexpected EOF
net/http: TLS handshake timeout
```

受影响操作：

- `gh release view v1.0.124`
- `gh api repos/luojiang419/SHIYIN-AI/contents/releases/v1.0.124.json`

## 处理方式

按项目约定切换本机代理：

```powershell
$env:HTTPS_PROXY='http://127.0.0.1:7890'
$env:HTTP_PROXY='http://127.0.0.1:7890'
```

随后重试远端复核成功。

## 后续注意

- 发布上传成功后仍必须复核 Latest Release、资产 digest 和 manifest sourceSha。
- 遇到 GitHub TLS 超时时，优先使用本机代理重试，不要误判为发布失败。
