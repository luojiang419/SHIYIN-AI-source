# 016-Wikimedia真实素材下载429与自动提示词验证

## 问题现象

真实全能模式测试首次使用 Wikimedia Commons 的：

```text
https://commons.wikimedia.org/wiki/Special:Redirect/file/<filename>
```

批量下载参考图时返回：

```text
HTTP Error 429: Too many requests
```

导致测试还没进入 API 生成阶段就失败。

## 根因

`Special:Redirect/file` 会经过 Commons 页面重定向到 `upload.wikimedia.org`，连续多张图下载时容易触发限流或重定向层的 429。这个错误与电商生成逻辑无关，是素材下载入口不稳定。

## 修复方案

真实测试脚本改为：

1. 先调用 MediaWiki API：

```text
https://commons.wikimedia.org/w/api.php?action=query&format=json&prop=imageinfo&iiprop=url|mime|size&titles=File:<filename>
```

2. 从 `imageinfo.url` 取原始 `upload.wikimedia.org` 文件 URL。
3. 下载原图时加明确 `User-Agent`。
4. 遇到 429 时做短退避重试。
5. 下载后用 PIL 压缩到最长边约 1400px，避免真实生成参考图过大。

## 以后避免

- 不要在自动化真实素材下载中依赖 `Special:Redirect/file` 批量下载。
- 下载第三方公开图时要记录 `source_page` 和实际 `download_url`，便于复现。
- API Key 只通过环境变量注入，不打印、不写入测试报告。
- 真实生成测试报告应保存：
  - 参考图本地路径
  - 来源 URL
  - 自动 prompt
  - 生成图路径
  - 任务状态和模型信息

## 已验证

`tools\smoke-ecommerce-universal-real.py --timeout 1500` 已成功完成：

- 自动下载 6 张 Commons 参考图
- 上传到本地素材目录
- 提交 `universal` 全能任务
- 调用 shiying `gemini-3-pro-image-preview`
- 输出 `1856x2304` 生成图
- 保存报告到 `本地资料\教程案例\全能模式自动提示词\20260723-083246\测试报告.json`
