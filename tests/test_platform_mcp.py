import json
import os
import socket
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

import httpx
import pytest
from PIL import Image


ROOT=Path(__file__).resolve().parents[1]
MCP_PYTHON=os.environ.get("SHIYING_TEST_MCP_PYTHON","")


@pytest.mark.skipif(not MCP_PYTHON,reason="设置 SHIYING_TEST_MCP_PYTHON 指向已安装 MCP SDK 的 Python")
def test_stdio_upload_and_top_assessment_query(tmp_path):
    data=tmp_path/"data"
    env={key:value for key,value in os.environ.items() if not key.startswith(("CANVAS_","API_PROVIDER_","SHIYING_"))}
    env.update(PYTHONUTF8="1",CANVAS_DWPOSE_AUTO_DOWNLOAD="0",CANVAS_DEPTH_AUTO_DOWNLOAD="0")
    reservations=[socket.socket(),socket.socket()]
    for reservation in reservations:reservation.bind(('127.0.0.1',0))
    user_port,admin_port=[item.getsockname()[1] for item in reservations]
    for reservation in reservations:reservation.close()
    with (tmp_path/"backend.log").open("wb") as log:
        process=subprocess.Popen(
            [sys.executable,"backend_entry.py","--runtime-mode","server","--port",str(user_port),
             "--admin-port",str(admin_port),"--data-dir",str(data)],
            cwd=ROOT,env=env,stdout=log,stderr=subprocess.STDOUT,
            creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0),
        )
    secret_file=tmp_path/"agent-token"
    try:
        marker=data/"run/backend.json"
        for _ in range(140):
            if process.poll() is not None:
                raise RuntimeError((tmp_path/"backend.log").read_text(encoding="utf8",errors="replace"))
            if marker.is_file():
                active=json.loads(marker.read_text(encoding="utf8"))
                if active.get("status")=="running":
                    break
            time.sleep(.25)
        else:
            raise TimeoutError("隔离平台服务没有启动")
        origin=f"http://127.0.0.1:{active['admin_port']}"
        with httpx.Client(base_url=origin,headers={"Origin":origin},trust_env=False) as admin:
            setup=(data/"system/setup-token.txt").read_text().strip()
            response=admin.post("/api/account/register",json={"account":"Admin","password":"pw","setup_token":setup})
            assert response.status_code==201,response.text
            user_origin=f"http://127.0.0.1:{active['port']}"
            with httpx.Client(base_url=user_origin,headers={"Origin":user_origin},trust_env=False) as creator:
                user=creator.post("/api/account/register",json={"account":"CreatorB","password":"pw"}).json()["account"]
            recorded=admin.post("/api/admin/platform/agent/tokens",json={"name":"stdio fixture","scopes":[
                "users:read","assets:read","assets:write","assessments:read","audit:read",
            ]})
            assert recorded.status_code==201
            identity=recorded.json()["id"]
            secret_file.write_text(recorded.json()["token"],encoding="utf8")
        database=sqlite3.connect(data/"platform/platform.db",timeout=5)
        try:
            tick=int(time.time()*1000)
            for index,score in enumerate([60,99,44,80,93,86,88]):
                database.execute(
                    "INSERT INTO assessments(id,account_id,work_id,media_sha,media_ext,cache_key,context_json,model_id,"
                    "model_version,trigger,status,overall,grade,created_at) "
                    "VALUES(?,?,?,?,?,?,'{}','default',1,'manual','succeeded',?,'A',?)",
                    (f"assessment-{index}",user["account_id"],f"work-{index}","0"*64,"png",
                     f"cache-{index}",score,tick),
                )
            database.commit()
        finally:
            database.close()
        pictures=tmp_path/"新品图"
        pictures.mkdir()
        for index in range(3):
            Image.new("RGB",(19,15),(60,index*50,110)).save(pictures/f"sample-{index}.png")
        script='''
import asyncio
import json
import os
import sys
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

async def run():
    params=StdioServerParameters(command=sys.executable,args=[os.environ['MCP_FIXTURE_SERVER']],
        env={key:os.environ[key] for key in ('SHIYING_BASE_URL','SHIYING_TOKEN_FILE','PYTHONUTF8')})
    async with stdio_client(params) as (reader,writer):
        async with ClientSession(reader,writer) as session:
            await session.initialize()
            names={item.name for item in (await session.list_tools()).tools}
            assert {'assets_upload_files','assessments_list'}.issubset(names)
            async def invoke(name,args):
                result=await session.call_tool(name,args)
                assert not result.isError,result.content
                return result.structuredContent or json.loads(result.content[0].text)
            preview=await invoke('assets_upload_files',{'paths':[os.environ['MCP_FIXTURE_IMAGES']],
                                 'category':'场景搭配','dry_run':True})
            assert preview['count']==3
            result=await invoke('assets_upload_files',{'paths':[os.environ['MCP_FIXTURE_IMAGES']],
                                'category':'场景搭配'})
            assert len(result['uploaded'])==3 and result['failed']==[]
            top=await invoke('assessments_list',{'account':'CreatorB','since':'7d','sort':'-overall','limit':5})
            assert [row['overall'] for row in top['data']['items']]==[99,93,88,86,80]
            print('stdio scenario passed')
asyncio.run(run())
'''
        child={**env,"SHIYING_BASE_URL":origin,"SHIYING_TOKEN_FILE":str(secret_file),
               "MCP_FIXTURE_SERVER":str(ROOT/"tools/mcp/shiying-platform-mcp/server.py"),
               "MCP_FIXTURE_IMAGES":str(pictures)}
        result=subprocess.run([MCP_PYTHON,"-X","utf8","-c",script],cwd=ROOT,env=child,
                              capture_output=True,encoding="utf8",timeout=65)
        assert result.returncode==0,result.stdout+result.stderr
        assert "stdio scenario passed" in result.stdout
        with sqlite3.connect(data/"platform/platform.db") as connection:
            actions=[row[0] for row in connection.execute("SELECT action FROM audit_events WHERE actor=?",
                                                            (f"token:{identity}",))]
        assert "POST /api/agent/v1/assets/upload" in actions
        assert "GET /api/agent/v1/assessments" in actions
    finally:
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=10)
        secret_file.unlink(missing_ok=True)
