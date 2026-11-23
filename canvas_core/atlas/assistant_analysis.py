"""自动定位复用宿主 AI 助手传输，保持图片顺序且不自动重试。"""
from __future__ import annotations

import asyncio
import base64

import httpx
from fastapi import HTTPException
from PIL import Image

from .ai_provider import ProviderError
from .analysis_response import parse_analysis_response


def create_assistant_analyzer(route, transport, request, response_text):
    def analyze(image, prompt, additional, *, response_schema=None):
        selected = route()
        if not selected:
            raise ProviderError("自动定位需要配置可读取图片的 AI 助手模型；尚未提交生图", code="analysis_auth")
        with Image.open(image) as source:
            width, height = source.size
        coordinates = (f"The first input image is exactly {width} pixels wide and {height} pixels high. "
                       "Use its entire frame as the coordinate system: top-left=(0,0), bottom-right=(1000,1000). "
                       f"Normalize pixel x by x/{width}*1000 and pixel y by y/{height}*1000; do not return pixel coordinates. ")
        content = [{"type": "text", "text": prompt + "\n" + coordinates}]
        for path in [image, *additional]:
            content.append({"type": "image_url", "image_url": {
                "url": "data:image/png;base64," + base64.b64encode(path.read_bytes()).decode("ascii")}})

        async def run():
            resolved = transport(selected["provider_id"], selected["model"], "")
            raw = await request(resolved, [{"role": "user", "content": content}], retry_524=0)
            return response_text(raw, resolved["protocol"])

        try:
            text = asyncio.run(run())
        except (httpx.HTTPStatusError, HTTPException) as error:
            status = error.response.status_code if isinstance(error, httpx.HTTPStatusError) else error.status_code
            # 复用状态分类，避免把上游正文、地址或凭据写入公开任务。
            return parse_analysis_response(httpx.Response(status, json={}))
        except httpx.HTTPError as error:
            raise ProviderError("AI 助手视觉定位连接中断或超时；未自动重试，尚未提交生图", code="analysis_transport") from error
        return parse_analysis_response(httpx.Response(200, json={"choices": [{"message": {"content": text}}]}))
    return analyze
