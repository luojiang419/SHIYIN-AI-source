# FLUX 参考图生图接入 Key 与尺寸前置条件

## 现象

FLUX 本机回环服务在未配置 `FLUX_API_KEY` 时允许无鉴权请求，但 SHIYIN-AI 的通用 OpenAI 适配器 `api_headers()` 会强制要求平台 Key；如果平台记录没有非空 Key，会在发送请求前直接报“未配置 API Key”。

## 处理方式

- 在 SHIYIN-AI 的 FLUX 平台记录中填入非空占位 Key（例如 `local`）；回环模式的 FLUX 服务会忽略该值，若 FLUX 配置了 `FLUX_API_KEY`，则两边填同一个值。
- Base URL 填 `http://127.0.0.1:7861`，模型填 `flux-2-klein-4b`。
- 参考图编辑使用 multipart `image` 字段；尺寸必须是 `256-2048` 范围、宽高为 16 的倍数且总像素不超过 4MP。

## 验证

2026-08-22 临时启动 FLUX 0.3.11，以现有 JPEG 参考图经 SHIYIN-AI 通用适配器调用 `/v1/images/edits` 成功返回 PNG URL；未修改业务代码。
