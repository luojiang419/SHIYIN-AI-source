"""执行真实提交函数，隔离后台与账号依赖，禁止导入 main 的启动/迁移链。"""
import ast
import asyncio
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import re
import threading
import time
import uuid

import pytest


class Request:
    def __init__(self,key='1'*32,prompt='换装'):
        self.provider_id='fixture';self.model='fixture-model';self.prompt=prompt
        self.prompt_context={'batch_mode':'shared-outfit','batch_outfit_request_id':key} if key else {}
    def model_dump(self):return vars(self)
    def copy(self,update):
        result=deepcopy(self);vars(result).update(update);return result


class Rejection(Exception):
    def __init__(self,status_code,detail):self.status_code=status_code;self.detail=detail


def environment():
    source=Path(__file__).resolve().parents[1]/'main.py'
    tree=ast.parse(source.read_text(encoding='utf-8'))
    function=next(n for n in tree.body if isinstance(n,ast.AsyncFunctionDef) and n.name=='create_canvas_image_task')
    function.decorator_list=[]
    account=['account-a'];starts=[]
    async def worker(task_id,payload):starts.append(task_id)
    ns=dict(OnlineImageRequest=Request,re=re,hashlib=hashlib,json=json,uuid=uuid,time=time,asyncio=asyncio,HTTPException=Rejection,
            CANVAS_TASKS={},CANVAS_TASK_LOCK=threading.Lock(),CANVAS_TASK_MEMORY_LIMIT=200,
            current_account_id=lambda:account[0],online_image_request_snapshot=lambda p:deepcopy(p.model_dump()),
            resolve_image_generation_selection=lambda p,m:dict(provider_id=p,model=m,requested_provider_id=p,fallback_used=False,skipped=[]),
            prune_current_account_tasks_locked=lambda *args:None,run_canvas_image_task=worker)
    exec(compile(ast.Module(body=[function],type_ignores=[]),str(source),'exec'),ns)
    return ns,account,starts


def test_same_outfit_request_reuses_one_worker_even_after_completion():
    ns,_,starts=environment()
    async def check():
        first=await ns['create_canvas_image_task'](Request())
        ns['CANVAS_TASKS'][first['task_id']]['status']='succeeded'
        second=await ns['create_canvas_image_task'](Request());await asyncio.sleep(0)
        assert first['task_id']=='canvas_img_'+'1'*32
        assert second['task_id']==first['task_id'] and second['reused']
        assert len(starts)==1
    asyncio.run(check())


@pytest.mark.parametrize('change',['payload','account'])
def test_outfit_key_cannot_reuse_another_payload_or_account(change):
    ns,account,starts=environment()
    async def check():
        await ns['create_canvas_image_task'](Request())
        if change=='account':account[0]='account-b'
        with pytest.raises(Rejection) as error:await ns['create_canvas_image_task'](Request(prompt='改变参数' if change=='payload' else '换装'))
        assert error.value.status_code==409
        await asyncio.sleep(0);assert len(starts)==1
    asyncio.run(check())


def test_invalid_key_rejected_before_creating_task():
    ns,_,_=environment()
    with pytest.raises(Rejection) as error:asyncio.run(ns['create_canvas_image_task'](Request('not-a-key')))
    assert error.value.status_code==400 and not ns['CANVAS_TASKS']


def test_legacy_requests_keep_independent_task_ids():
    ns,_,starts=environment()
    async def check():
        first=await ns['create_canvas_image_task'](Request(''));second=await ns['create_canvas_image_task'](Request(''))
        await asyncio.sleep(0)
        assert first['task_id']!=second['task_id'] and len(starts)==2
    asyncio.run(check())
