# 072：GitHub 发布 API 强制 IPv4

## 现象

本机 `gh`、PowerShell REST 和默认 curl 对 `api.github.com` 间歇出现 TLS handshake timeout、unexpected EOF 或空响应；Git push 正常。

## 已验证处理

使用 curl 的 IPv4、HTTP/1.1 与 TLS 1.2 组合可以稳定完成本次 Release API 写入：

```text
curl --ipv4 --http1.1 --tlsv1.2
```

对于只读核验或草稿创建，可附加有限重试：

```text
--retry 3 --retry-all-errors --retry-delay 2
```

## 发布安全顺序

1. 先查询目标 tag。
2. 创建 Draft Release。
3. 上传 ZIP 与 `.sha256`。
4. 复核资产名、大小和 SHA-256 digest。
5. PATCH 为 `draft:false`、`prerelease:false`、`make_latest:true`。

不要因网络异常跳过草稿复核，也不要把空响应当成发布成功。
