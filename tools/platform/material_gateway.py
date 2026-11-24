"""运行在供应商侧或独立推理节点的 OpenAI 图片适配器。平台只签发五分钟票据。"""
import base64
import json
import os
import sqlite3
import time
from contextlib import closing
from typing import Annotated

import httpx
from cryptography.fernet import Fernet, InvalidToken
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware

app = FastAPI(docs_url=None, redoc_url=None)
app.add_middleware(CORSMiddleware, allow_origins=os.getenv("MATERIAL_WEB_ORIGINS", "").split(","),
                   allow_methods=["POST"], allow_headers=["Content-Type"])


def redeem(ticket):
    try:
        claims = json.loads(Fernet(os.environ["MATERIAL_TICKET_KEY"].encode()).decrypt(ticket.encode(), ttl=300))
    except (InvalidToken, ValueError, TypeError):
        raise HTTPException(403, "生成票据无效或已过期")
    if claims["endpoint"] != os.environ["MATERIAL_GATEWAY_URL"].rstrip("/"):
        raise HTTPException(403, "票据不属于该资源")
    with closing(sqlite3.connect(os.getenv("MATERIAL_REPLAY_DB", "material-tickets.db"))) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS tickets(id TEXT PRIMARY KEY, used INTEGER NOT NULL)")
        db.execute("DELETE FROM tickets WHERE used < ?", (time.time()-600,))
        try:
            db.execute("INSERT INTO tickets VALUES(?,?)", (claims["id"], int(time.time())))
        except sqlite3.IntegrityError:
            raise HTTPException(409, "该票据已使用")
    return claims


@app.post("/generate")
async def generate(ticket: Annotated[str, Form(max_length=100000)], images: Annotated[list[UploadFile] | None, File()] = None):
    claim = redeem(ticket)
    body = claim['body']
    if len(images or []) > 8:
        raise HTTPException(400, "最多支持 8 张参考图")
    files = []
    for image in images or []:
        data = await image.read(10*1024*1024+1)
        if len(data) > 10*1024*1024 or not (image.content_type or "").startswith("image/"):
            raise HTTPException(400, "参考图无效或超过 10 MB")
        files.append(("image[]", ("reference", data, image.content_type)))
    upstream = claim.get("upstream")
    if upstream and upstream.get("protocol") == "gemini":
        parts = [{"text":body["prompt"]}]
        for _, (_, data, mime) in files:
            parts.append({"inlineData":{"mimeType":mime, "data":base64.b64encode(data).decode()}})
        async with httpx.AsyncClient(timeout=300) as client:
            response = await client.post(upstream["generation"], headers={"x-goog-api-key":upstream["api_key"]},
                json={"contents":[{"role":"user","parts":parts}],"generationConfig":{"responseModalities":["TEXT","IMAGE"]}})
        if response.is_success:
            for candidate in response.json().get("candidates",[]):
                for part in candidate.get("content",{}).get("parts",[]):
                    data = (part.get("inlineData") or part.get("inline_data") or {}).get("data")
                    if data:
                        return {"data":[{"b64_json":data}]}
        raise HTTPException(502, f"Gemini 未返回图片（HTTP {response.status_code}）")
    if upstream:
        generation, edit = upstream["generation"], upstream["edit"]
        headers = {"Authorization": upstream["authorization"]}
    else:
        root = os.environ["MATERIAL_UPSTREAM_BASE"].rstrip("/")
        generation, edit = root+"/images/generations", root+"/images/edits"
        headers = {"Authorization": "Bearer " + os.environ["MATERIAL_UPSTREAM_KEY"]}
    async with httpx.AsyncClient(timeout=300) as client:
        if upstream and upstream.get('protocol') == 'openai-json':
            extra = {'response_format':'url'}
            if files:
                extra['image'] = ['data:'+mime+';base64,'+base64.b64encode(data).decode() for _, (_,data,mime) in files]
            response = await client.post(generation, json={'model':body['model'],'prompt':body['prompt'],
                'size':'1024x1024','extra_body':extra}, headers=headers)
        elif files:
            response = await client.post(edit, data=body, files=files, headers=headers)
        else:
            response = await client.post(generation, json=body, headers=headers)
    if not response.is_success:
        raise HTTPException(502, f"推理资源返回 HTTP {response.status_code}")
    return response.json()
