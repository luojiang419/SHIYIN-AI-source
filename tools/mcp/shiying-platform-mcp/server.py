from __future__ import annotations

import asyncio
import os
from pathlib import Path

from mcp.server.fastmcp import FastMCP

from client import PlatformClient, PlatformError, part, read_secret
from tools.uploads import preview_cases, upload_assets


mcp=FastMCP("SHIYING 全域创作平台",instructions="按令牌授权调用平台。破坏性操作先 dry_run 并由操作者确认。")
_client=None


def client() -> PlatformClient:
    global _client
    if _client is None:
        _client=PlatformClient()
    return _client


def read(path,**query):
    return client().request("GET",path,params={key:value for key,value in query.items() if value is not None})


def write(method,path,body=None):
    return client().request(method,path,json=body or {})


@mcp.tool()
def platform_whoami() -> dict:
    """读取当前令牌的名称、范围和平台名称。"""
    return read("/whoami")


@mcp.tool()
def platform_overview() -> dict:
    """读取平台用量、队列、用户及异常概况。需要 usage:read。"""
    return read("/overview")


@mcp.tool()
def jobs_get(job_id:str) -> dict:
    """按 ID 查看后台任务。需要 jobs:read。"""
    return read("/jobs/"+part(job_id))


@mcp.tool()
async def jobs_wait(job_id:str,timeout_seconds:int=120) -> dict:
    """每三秒检查一次任务，最多等待 120 秒。需要 jobs:read。"""
    expires=asyncio.get_running_loop().time()+min(120,max(0,timeout_seconds))
    while True:
        state=await asyncio.to_thread(jobs_get,job_id)
        if state["data"]["status"] in {"succeeded","failed","cancelled"}:
            return state
        remaining=expires-asyncio.get_running_loop().time()
        if remaining<=0:
            return {**state,"timed_out":True}
        await asyncio.sleep(min(3,remaining))


@mcp.tool()
def users_list(query:str="",disabled:bool|None=None,limit:int=40) -> dict:
    """查找账号或显示名。需要 users:read。"""
    return read("/users",q=query,disabled=disabled,limit=min(100,max(1,limit)))


@mcp.tool()
def users_get(account:str) -> dict:
    """读取账号资料。参数可使用账号 ID、账号名或显示名。需要 users:read。"""
    return read("/users/"+part(client().account(account)))


@mcp.tool()
def users_update(account:str,changes:dict,confirm:bool=False,dry_run:bool=False) -> dict:
    """更新显示名、禁用状态或配额。禁用需明确确认。需要 users:write。"""
    return write("PATCH","/users/"+part(client().account(account)),{**changes,"confirm":confirm,"dry_run":dry_run})


@mcp.tool()
def users_reset_password(account:str,confirm:bool=False,dry_run:bool=False) -> dict:
    """重置账号密码并结束会话。需要 users:write 和确认。"""
    return write("POST","/users/"+part(client().account(account))+"/reset-password",
                 {"confirm":confirm,"dry_run":dry_run})


@mcp.tool()
def works_list(account:str,since:str="",kind:str="",query:str="",cursor:str="",limit:int=40) -> dict:
    """列出指定账号的作品。需要 works:read；使用账号名时也需 users:read。"""
    return read("/users/"+part(client().account(account))+"/works",since=since,kind=kind,q=query,cursor=cursor,limit=limit)


@mcp.tool()
def assets_categories() -> dict:
    """读取公共素材分类的名称和 ID。需要 assets:read。"""
    return read("/assets/categories")


@mcp.tool()
def assets_upload_files(paths:list[str],category:str,tags:list[str]|None=None,recursive:bool=False,
                        map_subfolders_to_categories:bool=False,dry_run:bool=False) -> dict:
    """上传本机指定图片或文件夹到公共素材分类。需要 assets:read 和 assets:write。"""
    return upload_assets(client(),paths,category,tags or [],recursive,map_subfolders_to_categories,dry_run)


@mcp.tool()
def assets_review_list(status:str="pending",limit:int=40) -> dict:
    """查看公共素材审核队列。需要 assets:read。"""
    return read("/assets/review",status=status,limit=limit)


@mcp.tool()
def assets_review(ids:list[str],action:str,note:str="",category_id:str|None=None,tags:list[str]|None=None,
                  confirm:bool=False,dry_run:bool=False) -> dict:
    """批量通过或驳回素材。驳回须说明理由并确认。需要 assets:review。"""
    return write("POST","/assets/review",{"ids":ids,"action":action,"note":note,"category_id":category_id,
                                         "tags":tags,"confirm":confirm,"dry_run":dry_run})


@mcp.tool()
def styles_brands_list() -> dict:
    """列出可管理的品牌和各品牌风格数量。需要 styles:read。"""
    return read("/styles/brands")


@mcp.tool()
def styles_brands_create(name:str,description:str="") -> dict:
    """添加品牌分组，名称不可重复。需要 styles:write。"""
    return write("POST","/styles/brands",{"name":name,"description":description})


@mcp.tool()
def styles_brands_update(brand_id:str,name:str,description:str="") -> dict:
    """修改品牌名称和简介，保留所属风格。需要 styles:write。"""
    return write("PATCH","/styles/brands/"+part(brand_id),{"name":name,"description":description})


@mcp.tool()
def styles_list(status:str="",style_brand_id:str="") -> dict:
    """读取品牌风格草稿和已发布模板。需要 styles:read。"""
    return read("/styles",status=status,style_brand_id=style_brand_id)


@mcp.tool()
def styles_create_from_files(title:str,paths:list[str]|None=None,prompt:str="",style_brand_id:str="default") -> dict:
    """以本机图片和可选提示词创建风格来源并排队解析。需要 styles:write。"""
    from contextlib import ExitStack
    from tools.uploads import files_in
    images=[item[0] for item in files_in(paths or [],False)]
    if len(images)>12:
        raise PlatformError("每个风格来源最多 12 张图片")
    with ExitStack() as stack:
        uploads=[("files",(file.name,stack.enter_context(file.open("rb")),"application/octet-stream")) for file in images]
        source=client().request("POST","/styles/sources",data={"title":title,"prompt":prompt,"style_brand_id":style_brand_id},files=uploads)["data"]
    return {**write("POST","/styles/sources/"+part(source["id"])+"/analyze"),"source_id":source["id"]}


@mcp.tool()
def styles_get(template_id:str) -> dict:
    """读取指定风格草稿。需要 styles:read。"""
    return read("/styles/templates/"+part(template_id))


@mcp.tool()
def styles_update(template_id:str,draft:dict) -> dict:
    """保存完整风格草稿。需要 styles:write。"""
    return write("PATCH","/styles/templates/"+part(template_id),draft)


@mcp.tool()
def styles_publish(template_id:str,change_note:str="") -> dict:
    """发布一个新的不可覆盖的风格版本。需要 styles:write。"""
    return write("POST","/styles/templates/"+part(template_id)+"/publish",{"change_note":change_note})


@mcp.tool()
def styles_trial_generate(template_id:str,prompt:str="",provider_id:str="",model:str="",count:int=2) -> dict:
    """提交风格样图生成，使用配置的供应商。需要 styles:write。"""
    return write("POST","/styles/templates/"+part(template_id)+"/trial-generate",
                 {"prompt":prompt,"provider_id":provider_id,"model":model,"count":count})


@mcp.tool()
def viral_cases_list(category:str="",channel:str="",label:str="",limit:int=50) -> dict:
    """按品类、渠道和档位读取案例。需要 viral:read。"""
    return read("/viral/cases",category=category,channel=channel,label=label,limit=limit)


@mcp.tool()
def viral_cases_import(csv_path:str="",images_dir:str="",mapping:dict|None=None,import_id:str="",
                       commit:bool=False,confirm:bool=False,dry_run:bool=False) -> dict:
    """用 CSV 和本机图片目录预检或提交案例。提交时填写预检 ID 并确认。需要 viral:write。"""
    if not commit:
        return preview_cases(client(),csv_path,images_dir,mapping or {})
    return write("POST","/viral/cases/import/commit",{"import_id":import_id,"confirm":confirm,"dry_run":dry_run})


@mcp.tool()
def viral_models_list() -> dict:
    """查询评分模型版本。需要 viral:read。"""
    return read("/viral/models")


@mcp.tool()
def viral_backtest(model_id:str,version:int) -> dict:
    """提交指定评分版本的五折回测。需要 viral:write。"""
    return write("POST",f"/viral/models/{part(model_id)}/{version}/backtest")


@mcp.tool()
def viral_activate(model_id:str,version:int,confirm:bool=False,dry_run:bool=False) -> dict:
    """启用指定版本作为新评估的生效模型。需要 viral:write 和确认。"""
    return write("POST",f"/viral/models/{part(model_id)}/{version}/activate",{"confirm":confirm,"dry_run":dry_run})


@mcp.tool()
def assessments_list(account:str="",since:str="",min_score:float=0,sort:str="-overall",limit:int=5) -> dict:
    """查询评估记录。可用账号或显示名、today 或 7d，按分数排序。需要 assessments:read。"""
    return read("/assessments",account_id=client().account(account) if account else "",
                since=since,min_score=min_score,sort=sort,limit=min(100,max(1,limit)))


@mcp.tool()
def assessments_get(assessment_id:str) -> dict:
    """读取指定的评估报告。需要 assessments:read。"""
    return read("/assessments/"+part(assessment_id))


@mcp.tool()
def assessments_run(account:str,work_id:str,context:dict|None=None,force:bool=False) -> dict:
    """代指定账号发起评估，计入其额度。需要 assessments:run。"""
    return write("POST","/assessments",{"account_id":client().account(account),"work_id":work_id,
                                       "context":context or {},"force":force})


@mcp.tool()
def feedback_submit(entry:dict) -> dict:
    """录入作品实际投放结果。需要 feedback:write。"""
    return write("POST","/feedback",entry)


@mcp.tool()
def feedback_pending() -> dict:
    """读取已投放的待回填作品。需要 feedback:write。"""
    return read("/feedback/pending")


@mcp.tool()
def feedback_import(csv_path:str="",import_id:str="",commit:bool=False,confirm:bool=False,dry_run:bool=False) -> dict:
    """预检本机投放回填 CSV 或确认提交已预检批次。需要 feedback:write。"""
    if commit:
        return write("POST","/feedback/import/commit",{"import_id":import_id,"confirm":confirm,"dry_run":dry_run})
    file=Path(csv_path).expanduser()
    if not file.is_file() or file.suffix.lower()!=".csv":
        raise PlatformError("需要本机 CSV 文件")
    with file.open("rb") as handle:
        return client().request("POST","/feedback/import/preview",files={"csv_file":(file.name,handle,"text/csv")})


@mcp.tool()
def showcase_add(entry:dict) -> dict:
    """发布爆款展示条目，相应内容按公开字段设置展示。需要 showcase:write。"""
    return write("POST","/showcase",entry)


@mcp.tool()
def showcase_update(entry_id:str,entry:dict) -> dict:
    """更新爆款条目和字段可见性。需要 showcase:write。"""
    return write("PATCH","/showcase/"+part(entry_id),entry)


@mcp.tool()
def showcase_remove(entry_id:str,confirm:bool=False,dry_run:bool=False) -> dict:
    """撤下爆款展示条目。需要 showcase:write 和确认。"""
    return write("DELETE","/showcase/"+part(entry_id),{"confirm":confirm,"dry_run":dry_run})


@mcp.tool()
def providers_list() -> dict:
    """查看供应商配置。需要 providers:read。"""
    return read("/providers")


@mcp.tool()
def providers_update(provider_id:str,changes:dict,confirm:bool=False,dry_run:bool=False) -> dict:
    """更新共用供应商配置。需要 providers:write 和确认。"""
    return write("PATCH","/providers/"+part(provider_id),{**changes,"confirm":confirm,"dry_run":dry_run})


@mcp.tool()
def providers_set_secret(provider_id:str,secret_file:str="",environment_variable:str="",
                         confirm:bool=False,dry_run:bool=False) -> dict:
    """从已指定的本机文件或环境变量读取密钥并写入。需要 providers:write 和确认。"""
    if dry_run:
        return {"dry_run":True,"provider_id":provider_id,"operation":"更新密钥"}
    if bool(secret_file)==bool(environment_variable):
        raise PlatformError("请选择一种本机密钥来源")
    if not confirm:
        raise PlatformError("写入密钥需要明确确认")
    value=read_secret(secret_file) if secret_file else os.environ.get(environment_variable,"").strip()
    if not value:
        raise PlatformError("指定来源没有可用密钥")
    return write("PUT","/providers/"+part(provider_id)+"/secret",{"value":value,"confirm":True})


@mcp.tool()
def providers_test(provider_id:str) -> dict:
    """用已保存的配置测试供应商连接。需要 providers:read。"""
    return write("POST","/providers/"+part(provider_id)+"/test")


@mcp.tool()
def settings_get() -> dict:
    """读取可以调整的平台设置。需要 settings:write。"""
    return read("/settings")


@mcp.tool()
def settings_update(values:dict) -> dict:
    """修改平台设置。需要 settings:write。"""
    return write("PATCH","/settings",values)


@mcp.tool()
def usage_report(date_from:str="",date_to:str="",group:str="account") -> dict:
    """按日期和分组读取用量。需要 usage:read。"""
    return read("/usage",**{"from":date_from or None,"to":date_to or None,"group":group})


@mcp.tool()
def audit_query(actor:str="",since:str="7d",limit:int=50) -> dict:
    """查询脱敏后的管理员或令牌审计。需要 audit:read。"""
    return read("/audit",actor=actor,since=since,limit=limit)


@mcp.resource("shiying://guide")
def guide() -> str:
    return Path(__file__).with_name("AGENT_GUIDE.md").read_text(encoding="utf-8")


@mcp.resource("shiying://schema/case-import")
def case_import_schema() -> str:
    return "CSV 列：标题、SKU、品类、渠道、统计周期、图片、销量、转化率。图片与 ZIP 内文件名一致。"


@mcp.resource("shiying://dimensions")
def dimensions() -> str:
    import json
    items=viral_models_list()["data"]["items"]
    active=next((item for item in items if item["status"]=="active"),{})
    return json.dumps(active.get("config",{}).get("dimensions",[]),ensure_ascii=False)


@mcp.prompt()
def weekly_review() -> str:
    return "读取近七天用量、评估分布和平台概览，列出审核待办与公开爆款。附上样本范围和数据限制。"


@mcp.prompt()
def import_cases() -> str:
    return "确认案例 CSV 和图片目录，运行预检，报告无效行。经操作者确认后提交导入，并查看后台解析进度。"


if __name__=="__main__":
    mcp.run(transport="stdio")
