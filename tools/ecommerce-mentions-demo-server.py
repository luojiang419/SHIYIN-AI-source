"""用隔离账号运行真实电商页面，仅预览引用编译，不调用生成或深度模型。"""
import argparse
import json
import os
from pathlib import Path
import secrets
import shutil
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ["CANVAS_APP_ROOT"] = str(ROOT)
os.environ["CANVAS_DATA_DIR"] = str(ROOT / ".codex-artifacts/ecommerce-mentions/data")
os.environ["CANVAS_DEPTH_AUTO_DOWNLOAD"] = "0"

from fastapi import Request, HTTPException, Response
from fastapi.responses import HTMLResponse, RedirectResponse, JSONResponse
import main
from canvas_core.prompt_mentions import compile_mentions

app = main.app
account = main.ACCOUNT_STORE.register("mentionsdemo" + secrets.token_hex(5), secrets.token_urlsafe(24), allow_admin_setup=True)
main.PUBLIC_HTTP_PATHS.add("/demo/ecommerce-mentions")


@app.middleware("http")
async def no_model_requests(request, call_next):
    if request.method == "GET" and request.url.path == "/static/ecommerce.html" and request.query_params.get("mentions-demo") == "1":
        html=(ROOT / "static/ecommerce.html").read_text(encoding="utf-8")
        return HTMLResponse(html.replace("</body>", '<script src="/demo/ecommerce-mentions/controls.js"></script></body>'))
    if request.method == "POST" and (request.url.path.startswith("/api/ecommerce/tasks") or request.url.path.startswith("/api/canvas/pose-replicate-tasks") or "/estimate" in request.url.path or request.url.path.endswith("/install")):
        return JSONResponse({"detail": "当前为隔离引用演示，请使用右下角「引用提交预览」；不执行模型生成。"}, status_code=409)
    return await call_next(request)


@app.get("/demo/ecommerce-mentions")
def login(request: Request):
    if request.client.host not in {"127.0.0.1", "::1"}:
        raise HTTPException(404)
    response = RedirectResponse("/demo/ecommerce-mentions/workspace", status_code=302)
    response.set_cookie(main.ACCOUNT_SESSION_COOKIE, main.ACCOUNT_STORE.create_session(account), httponly=True, samesite="strict")
    return response


@app.get("/demo/ecommerce-mentions/workspace", response_class=HTMLResponse)
def workspace():
    samples=[]
    for filename, name in [("standard-advertising.webp", "人物参考"), ("levis-high-key-color.webp", "服装参考"), ("fw-cream-cyan-film.webp", "街景色光")]:
        destination=Path(main.OUTPUT_OUTPUT_DIR) / filename
        destination.parent.mkdir(parents=True, exist_ok=True)
        if not destination.exists():
            shutil.copy2(ROOT / "static/img/lookbook-covers" / filename, destination)
        samples.append({"url":main.media_url_from_path(str(destination)), "name":name, "kind":"image"})
    library=main.load_asset_library()
    if not any(cat.get("id")=="mentions_demo" for lib in library.get("libraries",[]) for cat in lib.get("categories",[])):
        library.setdefault("libraries",[]).append({"id":"mentions_demo_library", "name":"演示素材库", "categories":[{"id":"mentions_demo","name":"引用素材","type":"image","items":[{**item,"id":f"mention_demo_{i}"} for i,item in enumerate(samples)]}]})
        main.save_asset_library(library)
    source={**samples[0],"role":"source"}
    garment={**samples[1],"role":"upper_garment","reference_id":"upper"}
    settings={"schema_version":7,"operation":"universal","options":{"universal":{"instruction":"输入 @ 引用人物、服装或街景素材。","generation_style":"standard_product"},"try_on":{"guide_step":3},"pose_transfer":{"pose_source":"preset"}},"workspaces":{"universal":{"inputs":{"ref_subject":{**samples[0],"role":"subject","reference_type":"subject","reference_id":"ref_subject"}}},"try_on":{"inputs":{"source":source,"upper_garment":garment}},"pose_transfer":{"inputs":{"source":source}}},"batch_outfit":{"groups":[{"id":"mentions_demo_group","style_name":"示例换款","inputs":{"pose_reference":samples[0],"target_image":[samples[1]]}}]}}
    mentions=[{"id":"demo_person",**samples[0]},{"id":"demo_light",**samples[2]}]
    for operation in ('universal','try_on','pose_transfer'):
        settings['options'][operation].update(instruction='保留 ⟦ref:demo_person⟧ 的人物特征，光线参考 ⟦ref:demo_light⟧，保持服装细节清晰。',instruction_mentions=mentions)
    group=settings['batch_outfit']['groups'][0]
    # 不预填目标图，避免页面自动预提取深度；此演示只验收引用交互。
    group['inputs'].pop('pose_reference',None)
    group.update(instruction='服装参考 ⟦ref:demo_clothes⟧，保留版型与颜色。',instruction_mentions=[{'id':'demo_clothes',**samples[1]}])
    seed=json.dumps(settings,ensure_ascii=False).replace("</","<\\/")
    account_id=json.dumps(account.account_id)
    # 仍载入正式 ecommerce.html，仅在隔离演示路由注入预览按钮。
    return f"""<!doctype html><meta charset='utf-8'><title>电商素材引用演示</title><script>
    const seed={seed},accountId={account_id};
    if(!localStorage.getItem('mentions-demo-seeded:'+accountId)){{const value=JSON.stringify(seed);localStorage.setItem('studio_ecommerce_settings_v2',value);localStorage.setItem('studio_ecommerce_settings_v2:account:'+accountId,value);localStorage.setItem('mentions-demo-seeded:'+accountId,'1');}}
    location.replace('/static/ecommerce.html?mentions-demo=1');</script>"""


@app.get("/demo/ecommerce-mentions/controls.js")
def controls():
    return Response(content=(ROOT / "tools/ecommerce-mentions-demo-controls.js").read_text(encoding="utf-8"), media_type="application/javascript")


@app.post("/demo/ecommerce-mentions/compile")
async def compile_preview(request: Request):
    payload=await request.json()
    options=payload.get("options") or {}
    instruction=str(options.get("instruction") or "")
    mentions=main.validate_prompt_mention_inputs(instruction, options.get("instruction_mentions"))
    refs=[item for item in payload.get("inputs",[]) if item.get("url")]
    prompt,refs=compile_mentions(instruction,refs,mentions,instruction)
    return {"prompt":prompt,"references":refs,"note":"当前输入映射预览；真实生成在深度图及业务附件确定后重新编译编号。"}


if __name__=="__main__":
    import uvicorn
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port',type=int,default=8965)
    args=parser.parse_args()
    uvicorn.run(app,host="127.0.0.1",port=args.port,access_log=False)
