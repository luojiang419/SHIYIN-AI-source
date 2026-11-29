# GitHub Draft 按 Tag 查询 404 与响应丢失去重

## 本次现象

- `POST /releases` 在代理链路上丢失响应，客户端判断请求失败。
- 实际上部分请求已经在 GitHub 创建了 Draft Release。
- 随后使用 `GET /releases/tags/{tag}` 回读时仍返回 `404`，程序误判 Draft 不存在并再次创建。
- GitHub 允许多个 Draft 使用同一 Tag，因此产生多个同 Tag 草稿。
- Draft 资产上传完成后，公开 `browser_download_url` 仍可能返回 `404`。

## 根因

`GET /repos/{owner}/{repo}/releases/tags/{tag}` 适合读取已发布 Release，不应作为 Draft 的唯一存在性检查。Draft 必须使用带授权的：

```text
GET /repos/{owner}/{repo}/releases?per_page=100
```

然后按 `tag_name`、`draft`、`target_commitish` 和发布正文中的源码标记筛选。

网络异常只说明客户端没有收到完整响应，不能证明 GitHub 没有完成写入。

## 正确的 Draft 创建流程

1. 创建前读取授权 Release 列表，按 Tag 查找 Draft。
2. 发出一次 `POST /releases`。
3. 无论成功、超时还是 EOF，都重新读取授权 Release 列表。
4. 找到目标 Draft 后立即停止创建，不根据按 Tag 接口的 404 再次 POST。
5. 只有明确确认列表中不存在目标 Draft，才允许再次创建。

Draft 的归属必须同时验证：

- `tag_name` 等于目标 Tag；
- `draft=true`；
- `target_commitish` 等于目标发布清单提交；
- 正文包含精确 `source-sha:{源码提交}` 标记。

## Draft 资产校验

Draft 尚未公开时，不要用 `browser_download_url` 校验小型校验文件。使用带授权的资产 API：

```text
GET /repos/{owner}/{repo}/releases/assets/{asset_id}
Accept: application/octet-stream
```

ZIP 资产至少核对：

- 名称唯一；
- `state=uploaded`；
- 大小与本地一致；
- GitHub `digest` 与本地 SHA-256 一致。

校验文件必须通过授权资产 API 读取正文，并与本地内容完全一致。

## 重复 Draft 清理

发生响应丢失后，先列出所有同 Tag Release。仅删除同时满足以下条件的对象：

- `draft=true`；
- 目标 Tag 一致；
- `target_commitish` 一致；
- 源码标记一致；
- 对象 ID 不等于正式 Release ID。

删除后再次列出，确认同 Tag Draft 数量为 `0`，正式 Release 保持唯一。

## 网络策略

- 本机 `127.0.0.1:7890` 代理对 GitHub API GET/POST 偶发 TLS EOF。
- 本次环境中，Python `requests.Session().trust_env = False` 直连 GitHub API 更稳定。
- 切换直连前只能重试只读请求；写请求必须遵守“单次写入、列表回读”的幂等流程。
- 不要对非幂等 POST 使用通用 `--retry`，否则响应丢失时会重复创建对象。
