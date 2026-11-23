"""持久化提交提示词与生成图片来源，独立于会被裁剪的生成历史。"""
from __future__ import annotations

import asyncio
import base64
import contextvars
from functools import wraps
import json
import logging
import re
from pathlib import Path
import time
import tempfile
from typing import Any
import urllib.parse
import uuid

from fastapi import HTTPException
from pydantic import BaseModel, Field
from starlette.middleware import Middleware
from starlette.responses import JSONResponse

from .fullscreen_preview import clean_snapshot
from . import image_generation_metadata as image_metadata

LOG = logging.getLogger(__name__)
CURRENT_RECORD = contextvars.ContextVar('shiyin_prompt_record', default=None)
CURRENT_IMAGE = contextvars.ContextVar('shiyin_image_record', default=None)
PARAMETERS = {'provider_id','model','size','quality','n','seed','negative_prompt','duration','fps','resolution','aspect_ratio','ratio','operation','reference_images','image_urls','prompt_context','auto_optimize_prompt','strength','steps','sampler','cfg_scale','options','parameters','composition_mode','style_reference_url'}


def request_parameters(payload):
    value = payload.model_dump() if hasattr(payload,'model_dump') else payload
    result = clean_snapshot({key:item for key,item in value.items() if key in PARAMETERS}) if isinstance(value,dict) else {}
    refs=result.get('reference_images')
    if isinstance(refs,list):
        result['reference_images']=[{key:value for key,value in ref.items() if key in {'url','name','kind','role','reference_id','label','instruction'}} for ref in refs[:20] if isinstance(ref,dict)]
        for ref in result['reference_images']:
            if str(ref.get('url','')).startswith(('data:','blob:')):ref.pop('url',None);ref['embedded_reference']=True
    return result


def submitted_prompt(payload):
    if not isinstance(payload,dict):return ''
    for key in ('prompt','instruction','user_prompt','positive_prompt','text'):
        value=payload.get(key)
        if isinstance(value,str) and value.strip():return value
    messages=payload.get('messages')
    if isinstance(messages,list):
        parts=[]
        for message in messages:
            if not isinstance(message,dict) or message.get('role')!='user':continue
            content=message.get('content')
            if isinstance(content,str):parts.append(content)
            elif isinstance(content,list):parts.extend(str(part.get('text','')) for part in content if isinstance(part,dict) and part.get('type') in ('text','input_text'))
        if parts:return '\n\n'.join(parts)
    for key in ('options','request','input','data','node'):
        child=payload.get(key)
        if isinstance(child,dict):
            text=submitted_prompt(child)
            if text:return text
    if isinstance(payload.get('negative_prompt'),str) and payload['negative_prompt'].strip():return '负面提示词：'+payload['negative_prompt']
    return ''


def snapshot(payload, result=None, record_id=''):
    result=result or {};params={**request_parameters(payload),**request_parameters(result.get('params',{}))}
    provider=result.get('provider_id') or params.get('provider_id','');model=result.get('model') or params.get('model','')
    original=result.get('prompt_original') or submitted_prompt(payload.model_dump() if hasattr(payload,'model_dump') else payload)
    effective=result.get('prompt') or original
    refs=params.get('reference_images') or []
    request={key:value for key,value in params.items() if key in {'provider_id','model','size','quality','n','seed','negative_prompt','operation'}}
    request.update(prompt=effective,provider_id=provider,model=model,reference_images=refs)
    return clean_snapshot({'schema':'shiyin.generation/1','record_id':record_id,'created_at':time.time(),'original_prompt':original,
        'run':{'nodeType':'generator','node':{'type':'generator','apiProvider':provider,'model':model,'quality':params.get('quality',''),'customSize':params.get('size',''),'ratio':'custom'},
               'prompt':effective,'refs':refs,'image_request':request,'request':{'provider_id':provider,'prompt_original':original,'prompt_optimized':effective}},'parameters':params})


class PromptStore:
    def __init__(self, database, account_id):
        # 冻结当前账号的连接方法，异步响应或后台线程不能切回默认账号库。
        self.connect=database.connect;self.account_id=account_id

    def connection(self):
        connection=self.connect()
        connection.executescript('''
            CREATE TABLE IF NOT EXISTS submitted_prompts (
                id TEXT PRIMARY KEY, account_id TEXT NOT NULL, submitted_at REAL NOT NULL,
                endpoint TEXT NOT NULL, original_prompt TEXT NOT NULL, effective_prompt TEXT NOT NULL DEFAULT '',
                params_json TEXT NOT NULL, status TEXT NOT NULL, task_id TEXT NOT NULL DEFAULT '',
                error TEXT NOT NULL DEFAULT '', result_urls_json TEXT NOT NULL DEFAULT '[]');
            CREATE INDEX IF NOT EXISTS submitted_prompts_account_time ON submitted_prompts(account_id,submitted_at DESC);
            CREATE INDEX IF NOT EXISTS submitted_prompts_task ON submitted_prompts(task_id);
            CREATE TABLE IF NOT EXISTS image_prompt_records (
                id INTEGER PRIMARY KEY, account_id TEXT NOT NULL, record_id TEXT NOT NULL,
                url TEXT NOT NULL, file_hash TEXT NOT NULL, pixel_hash TEXT NOT NULL DEFAULT '',
                snapshot_json TEXT NOT NULL, recorded_at REAL NOT NULL,
                UNIQUE(account_id,record_id,url));
            CREATE INDEX IF NOT EXISTS image_prompt_records_hash ON image_prompt_records(account_id,file_hash);
            CREATE INDEX IF NOT EXISTS image_prompt_records_pixels ON image_prompt_records(account_id,pixel_hash);
        ''')
        return connection

    def begin(self,prompt,params,endpoint,status='submitted'):
        record_id=uuid.uuid4().hex
        with self.connection() as connection:
            connection.execute('INSERT INTO submitted_prompts(id,account_id,submitted_at,endpoint,original_prompt,params_json,status) VALUES(?,?,?,?,?,?,?)',
                               (record_id,self.account_id,time.time(),endpoint,prompt,json.dumps(clean_snapshot(params),ensure_ascii=False),status))
        return record_id

    def finish(self,record_id,status,*,effective='',params=None,urls=None,task_id='',error=''):
        with self.connection() as connection:
            connection.execute('BEGIN IMMEDIATE')
            row=connection.execute('SELECT * FROM submitted_prompts WHERE id=? AND account_id=?',(record_id,self.account_id)).fetchone()
            if not row:return
            merged=list(dict.fromkeys(json.loads(row['result_urls_json'])+(urls or [])))
            final=row['status'] if row['status'] in ('succeeded','failed','cancelled') and status=='accepted' else status
            if error:
                error=re.sub(r'(?i)(bearer\s+)[^\s"\'<>]+',r'\1[已隐藏]',str(error))
                error=re.sub(r'(?i)((?:api[_-]?key|access_token|token|key)=)[^&\s"\'<>]+',r'\1[已隐藏]',error)
            previous_params=json.loads(row['params_json'])
            if params is not None and params.get('executed_prompts'):
                params={**params,'executed_prompts':list(dict.fromkeys(previous_params.get('executed_prompts',[])+params['executed_prompts']))}
            if params is not None:params={**previous_params,**params,'submitted_parameters':previous_params.get('submitted_parameters',previous_params)}
            connection.execute('UPDATE submitted_prompts SET status=?,effective_prompt=?,params_json=?,result_urls_json=?,task_id=?,error=? WHERE id=?',
                (final,effective or row['effective_prompt'],json.dumps(params,ensure_ascii=False) if params is not None else row['params_json'],json.dumps(merged),task_id or row['task_id'],str(error)[:1000] if error else row['error'],record_id))

    def associate(self,record_id,url,path,value,pixels=True):
        file_hash,pixel_hash=image_metadata.hashes(path,pixels=pixels)
        with self.connection() as connection:
            connection.execute('INSERT OR REPLACE INTO image_prompt_records(account_id,record_id,url,file_hash,pixel_hash,snapshot_json,recorded_at) VALUES(?,?,?,?,?,?,?)',
                (self.account_id,record_id,url,file_hash,pixel_hash,json.dumps(value,ensure_ascii=False),time.time()))
            connection.execute('UPDATE media_objects SET size=?,last_seen_at=? WHERE url=?',(Path(path).stat().st_size,time.time(),url))

    def record(self,record_id):
        with self.connection() as connection:row=connection.execute('SELECT * FROM submitted_prompts WHERE id=? AND account_id=?',(record_id,self.account_id)).fetchone()
        if not row:return None
        return {**dict(row),'parameters':json.loads(row['params_json'])}

    def find_task(self,task_id):
        with self.connection() as connection:
            row=connection.execute("SELECT id FROM submitted_prompts WHERE account_id=? AND (task_id=? OR json_extract(params_json,'$.upstream_task_id')=?) ORDER BY submitted_at DESC LIMIT 1",(self.account_id,task_id,task_id)).fetchone()
        return row[0] if row else None

    def lookup(self,path,url=''):
        file_hash,_=image_metadata.hashes(path,pixels=False)
        def unambiguous(rows):
            first=None;prompt=None
            for row in rows:
                value=json.loads(row[0]);text=value.get('run',{}).get('prompt')
                if first is None:first=value;prompt=text
                elif prompt!=text:return None
            return first
        with self.connection() as connection:
            if url:
                rows=connection.execute('SELECT snapshot_json FROM image_prompt_records WHERE account_id=? AND url=? AND file_hash=? ORDER BY recorded_at DESC',(self.account_id,url,file_hash)).fetchall()
                if rows:return unambiguous(rows)
            rows=connection.execute('SELECT snapshot_json FROM image_prompt_records WHERE account_id=? AND file_hash=? ORDER BY recorded_at DESC',(self.account_id,file_hash)).fetchall()
            if rows:return unambiguous(rows)
        _,pixels=image_metadata.hashes(path)
        if pixels:
            with self.connection() as connection:
                rows=connection.execute('SELECT snapshot_json FROM image_prompt_records WHERE account_id=? AND pixel_hash=? ORDER BY recorded_at DESC',(self.account_id,pixels))
                return unambiguous(rows)
        return None

    def history_page(self,search='',limit=50,cursor=''):
        limit=max(1,min(limit,200));conditions='';values=[self.account_id,self.account_id,'%'+search+'%','%'+search+'%']
        if cursor:
            try:
                when,key=json.loads(base64.urlsafe_b64decode(cursor.encode()))
                conditions=' AND (submitted_at < ? OR (submitted_at = ? AND id < ?))';values.extend([float(when),float(when),str(key)])
            except (ValueError,TypeError,KeyError):raise HTTPException(422,'提交记录游标无效')
        query='''SELECT * FROM (
            SELECT id,submitted_at,endpoint,original_prompt,effective_prompt,params_json,status,task_id,error,result_urls_json,'' legacy_payload
            FROM submitted_prompts WHERE account_id=?
            UNION ALL
            SELECT 'history:'||h.id,h.created_at,'legacy:generation-history',
                COALESCE(NULLIF(json_extract(h.j,'$.prompt_original'),''),h.prompt),h.prompt,
                COALESCE(json_extract(h.j,'$.params'),'{}'),'succeeded','','',COALESCE(json_extract(h.j,'$.images'),'[]'),h.j
            FROM (SELECT *,CASE WHEN json_valid(payload_json) THEN payload_json ELSE '{}' END j FROM generation_history) h
            WHERE h.prompt<>'' AND NOT EXISTS (SELECT 1 FROM submitted_prompts s WHERE s.account_id=?
                AND s.id=COALESCE(json_extract(h.j,'$.prompt_record_id'),json_extract(h.j,'$.generation.record_id')))
        ) WHERE (original_prompt LIKE ? OR effective_prompt LIKE ?)'''+conditions+' ORDER BY submitted_at DESC,id DESC LIMIT ?'
        with self.connection() as connection:rows=connection.execute(query,values+[limit+1]).fetchall()
        items=[]
        for row in rows[:limit]:
            item=dict(row);params=json.loads(item.pop('params_json'));legacy=json.loads(item.pop('legacy_payload') or '{}')
            if legacy and isinstance(params,dict):params.setdefault('model',legacy.get('model',''))
            item.update(parameters=clean_snapshot(params),images=json.loads(item.pop('result_urls_json')));items.append(item)
        next_cursor=base64.urlsafe_b64encode(json.dumps([items[-1]['submitted_at'],items[-1]['id']]).encode()).decode() if len(rows)>limit and items else ''
        return {'items':items,'next_cursor':next_cursor}

    def history(self,search='',limit=50):return self.history_page(search,limit)['items']


class PromptAuditMiddleware:
    def __init__(self,app,ctx):self.app=app;self.ctx=ctx

    async def __call__(self,scope,receive,send):
        path=scope.get('path','');method=scope.get('method','')
        headers=dict(scope.get('headers',[]))
        if scope['type']!='http' or method!='POST' or not path.startswith('/api/') or path.startswith('/api/canvas-preview/') or b'application/json' not in headers.get(b'content-type',b''):
            return await self.app(scope,receive,send)
        messages=[]
        while True:
            message=await receive();messages.append(message)
            if not message.get('more_body'):break
        try:payload=json.loads(b''.join(message.get('body',b'') for message in messages))
        except (ValueError,UnicodeError):payload={}
        prompt=submitted_prompt(payload)
        first=True
        async def replay():
            nonlocal first
            if first:first=False;return {'type':'http.request','body':b''.join(message.get('body',b'') for message in messages),'more_body':False}
            return await receive()
        store=PromptStore(self.ctx['DATABASE'],self.ctx['current_account_id']())
        query=not prompt and path in ('/api/jimeng/query-media','/api/image-task-query')
        if not prompt and not query:return await self.app(scope,replay,send)
        try:record_id=await asyncio.to_thread(store.find_task,str(payload.get('task_id') or payload.get('submit_id') or '')) if query else await asyncio.to_thread(store.begin,prompt,request_parameters(payload),path)
        except Exception:
            LOG.exception('提交前无法持久化提示词记录')
            return await JSONResponse({'detail':'无法保存提示词记录，请检查磁盘空间后重试'},status_code=503)(scope,replay,send)
        if not record_id:return await self.app(scope,replay,send)
        token=CURRENT_RECORD.set((store,record_id));response=[];status=500;is_json=False;length=0;finished=False
        async def complete_response():
            nonlocal finished
            try:data=json.loads(b''.join(response)) if length<=2*1024*1024 else {}
            except ValueError:data={}
            if not isinstance(data,dict):data={}
            if query and data.get('status')=='succeeded' and (data.get('images') or data.get('urls')) and self.ctx.get('_stamp_prompt_result'):
                await asyncio.to_thread(self.ctx['_stamp_prompt_result'],{**data,'images':data.get('images') or data.get('urls')})
            state='failed' if data.get('status')=='failed' or status>=400 and not query else 'accepted' if status==202 or data.get('task_id') or data.get('submit_id') or data.get('status') in ('pending','queued','jimeng_pending','recovery_pending') else 'succeeded'
            if query and data.get('status')=='succeeded':state='succeeded'
            await asyncio.to_thread(store.finish,record_id,state,task_id='' if query else str(data.get('task_id') or data.get('submit_id') or ''),error=str(data.get('detail') or data.get('error') or '') if state=='failed' else '')
            finished=True
        async def traced_send(message):
            nonlocal status,is_json,length
            if message['type']=='http.response.start':
                status=message['status'];is_json=b'application/json' in dict(message.get('headers',[])).get(b'content-type',b'')
            if message['type']=='http.response.body' and is_json and length<=2*1024*1024:
                response.append(message.get('body',b''));length+=len(response[-1])
            if message['type']=='http.response.body' and not message.get('more_body') and not finished:await complete_response()
            await send(message)
        try:
            await self.app(scope,replay,traced_send)
            if not finished:await complete_response()
        except BaseException as error:
            await asyncio.to_thread(store.finish,record_id,'cancelled' if isinstance(error,asyncio.CancelledError) else 'failed',error=type(error).__name__)
            raise
        finally:CURRENT_RECORD.reset(token)


class ImageMetadataRequest(BaseModel):
    url: str = Field(min_length=1,max_length=8192)
    generation: dict[str,Any] = Field(default_factory=dict)


def register_prompt_provenance(app,ctx):
    if getattr(app.state,'prompt_provenance_registered',False):return
    app.state.prompt_provenance_registered=True
    def store():return PromptStore(ctx['DATABASE'],ctx['current_account_id']())

    def pending(error):
        cls=ctx.get('JimengPendingError')
        return bool(cls and isinstance(error,cls))

    def failure(database,record_id,error,params=None):
        previous=database.record(record_id)
        if previous and params is not None:params={**params,**previous['parameters']}
        upstream=getattr(error,'submit_id','') or getattr(error,'upstream_task_id','')
        if upstream:params={**(params or {}),'upstream_task_id':str(upstream)}
        state='accepted' if pending(error) else 'cancelled' if isinstance(error,asyncio.CancelledError) else 'failed'
        database.finish(record_id,state,params=params,error='' if pending(error) else str(getattr(error,'detail',type(error).__name__)))

    generate_image=ctx.get('generate_ai_image')
    if generate_image:
        @wraps(generate_image)
        async def traced_generate_image(*args,**kwargs):
            values=dict(zip(('prompt','size','quality','model','reference_images','provider_id'),args));values.update(kwargs)
            values['n']=1;params=request_parameters(values);text=str(values.get('prompt') or '')
            current=CURRENT_RECORD.get();database,record_id=current if current else (store(),None);owned=not record_id
            if owned:record_id=await asyncio.to_thread(database.begin,text,params,'internal:image-provider')
            entry=await asyncio.to_thread(database.record,record_id)
            await asyncio.to_thread(database.finish,record_id,'running',effective=text,params={**params,'executed_prompts':[text]})
            CURRENT_IMAGE.set(None)
            try:
                result=await generate_image(*args,**kwargs)
                raw=result[1] if isinstance(result,tuple) and len(result)>1 else {}
                adapted=raw.get('qwen_prompt_adaptation',{}).get('submitted_prompt') if isinstance(raw,dict) else None
                if adapted:text=str(adapted)
                value=snapshot({**values,'prompt':text},{'prompt':text,'prompt_original':entry['original_prompt'] if entry else text,'params':params},record_id)
                CURRENT_IMAGE.set((database,value,owned))
                return result
            except BaseException as error:
                await asyncio.to_thread(failure,database,record_id,error,params);raise
        ctx['generate_ai_image']=traced_generate_image

    image_meta=ctx.get('image_output_meta')
    if image_meta:
        @wraps(image_meta)
        def traced_image_meta(url,*args,**kwargs):
            result=image_meta(url,*args,**kwargs);current=CURRENT_IMAGE.get()
            if current and isinstance(result,dict):
                database,value,owned=current;result['generation']=value
                path=ctx['output_file_from_url'](url)
                if path:
                    try:
                        image_metadata.embed(path,value);database.associate(value['record_id'],url,path,value,pixels=False)
                        database.finish(value['record_id'],'succeeded' if owned else 'running',effective=value['run']['prompt'],urls=[url])
                    except Exception:LOG.warning('单图生成信息暂未封装，稍后从生成结果补录',exc_info=True)
            return result
        ctx['image_output_meta']=traced_image_meta

    def preserve(path,value,url=''):
        value=clean_snapshot(value)
        if not isinstance(value.get('run'),dict) or not value['run'].get('prompt'):return False
        database=store();record_id=value.get('record_id')
        if not record_id:record_id=database.begin(value['run']['prompt'],request_parameters(value['run'].get('image_request',{})),'legacy:favorite',status='recovered')
        value.update(schema='shiyin.generation/1',record_id=record_id)
        written=image_metadata.embed(path,value)
        if url:database.associate(record_id,url,path,value)
        return written
    ctx['preserve_image_generation']=preserve

    normalize=ctx.get('normalize_image_orientation')
    if normalize:
        @wraps(normalize)
        def normalize_with_metadata(content):
            data,width,height,changed=normalize(content)
            if changed:
                with tempfile.TemporaryDirectory(prefix='shiyin-image-metadata-') as directory:
                    source=Path(directory)/'source';source.write_bytes(content);value=image_metadata.read(source)
                    if value:
                        target=Path(directory)/'normalized';target.write_bytes(data)
                        if image_metadata.embed(target,value):data=target.read_bytes()
            return data,width,height,changed
        ctx['normalize_image_orientation']=normalize_with_metadata

    def stamp_result(result,payload=None,pixels=False):
        current=CURRENT_RECORD.get()
        if not isinstance(result,dict) or not result.get('images'):return
        entries={item.get('url'):item for item in result.get('image_items',[]) if isinstance(item,dict)}
        first=next((item.get('generation') for item in entries.values() if isinstance(item.get('generation'),dict)),None)
        if current:database,record_id=current
        elif first and first.get('record_id'):database,record_id=store(),first['record_id']
        elif result.get('prompt'):
            database=store();record_id=database.begin(result.get('prompt_original') or result['prompt'],request_parameters(result.get('params',{})),'internal:image-result')
        else:return
        if not result.get('prompt'):
            previous=database.record(record_id)
            if previous:result.update(prompt=previous['effective_prompt'] or previous['original_prompt'],prompt_original=previous['original_prompt'],params={**previous['parameters'],**result.get('params',{})})
        value=result.get('generation')
        if not isinstance(value,dict) or value.get('record_id')!=record_id:
            value=snapshot(payload or {'prompt':result.get('prompt_original') or result.get('prompt',''),**result.get('params',{})},result,record_id)
        errors=[];urls=[];already=result.get('generation_metadata_embedded')
        for entry in result['images']:
            url=entry.get('url','') if isinstance(entry,dict) else entry;urls.append(url)
            specific=entries.get(url,{}).get('generation')
            image_value=specific if isinstance(specific,dict) and specific.get('record_id') else value
            image_record=image_value.get('record_id') or record_id
            if url in entries:entries[url]['generation']=image_value
            path=ctx['output_file_from_url'](url)
            if path and ctx['asset_library_media_kind'](path)=='image':
                try:
                    written=already or image_metadata.embed(path,image_value)
                    database.associate(image_record,url,path,image_value,pixels=pixels)
                    if image_record!=record_id:database.finish(image_record,'succeeded',effective=image_value['run']['prompt'],urls=[url])
                    if not written:errors.append('该图片格式使用 SQLite 保留生成信息')
                except Exception as error:
                    errors.append(str(error));database.associate(image_record,url,path,image_value,pixels=pixels)
        result.update(prompt_record_id=record_id,generation=value,generation_metadata_embedded=not errors)
        if errors:result['generation_metadata_warning']='；'.join(errors)
        database.finish(record_id,'succeeded',effective=value['run']['prompt'],params=value['parameters'],urls=urls)
    ctx['_stamp_prompt_result']=stamp_result

    # 自动导出和批量归档均在这些入口复制文件，先写元数据才能让导出图片随身携带记录。
    for name in ('save_to_history','archive_batch_outfit_images'):
        original=ctx.get(name)
        if not original:continue
        def create_save_wrapper(fn):
            @wraps(fn)
            def traced(result,*args,**kwargs):
                stamp_result(result);return fn(result,*args,**kwargs)
            return traced
        ctx[name]=create_save_wrapper(original)

    async def wrap_generation(original,payload,kind):
        current=CURRENT_RECORD.get()
        database,record_id=current if current else (store(),None)
        if not record_id:record_id=await asyncio.to_thread(database.begin,payload.prompt,request_parameters(payload),'internal:'+kind)
        token=CURRENT_RECORD.set((database,record_id))
        try:
            result=await original(payload)
            if isinstance(result,dict):
                if result.get('images'):await asyncio.to_thread(stamp_result,result,payload,True)
                else:
                    value=snapshot(payload,result,record_id);result['prompt_record_id']=record_id
                    await asyncio.to_thread(database.finish,record_id,'succeeded',effective=value['run']['prompt'],params=value['parameters'])
            return result
        except BaseException as error:
            await asyncio.to_thread(failure,database,record_id,error,request_parameters(payload))
            raise
        finally:CURRENT_RECORD.reset(token)

    for name,kind in (('build_online_image_result','image'),('generate_canvas_video','video')):
        original=ctx.get(name)
        if not original:continue
        def create_wrapper(fn,kind):
            @wraps(fn)
            async def traced(payload):return await wrap_generation(fn,payload,kind)
            return traced
        ctx[name]=create_wrapper(original,kind)

    middleware=Middleware(PromptAuditMiddleware,ctx=ctx)
    for index,item in enumerate(app.user_middleware):
        options=getattr(item,'kwargs',getattr(item,'options',{}))
        if getattr(options.get('dispatch'),'__name__','')=='account_authentication_middleware':
            app.user_middleware.insert(index+1,middleware);break
    else:app.user_middleware.append(middleware)

    def local_path(url):
        path=ctx['output_file_from_url'](url)
        if not path or ctx['asset_library_media_kind'](path)!='image':raise HTTPException(404,'找不到可读取的本地图片')
        return path

    def legacy(url):
        # 按真实 URL 回查已有生成历史，不按相似提示词或文件名猜测。
        try:
            with ctx['DATABASE'].connect() as connection:
                rows=connection.execute("SELECT payload_json FROM generation_history WHERE first_url=? OR payload_json LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT 30",(url,'%'+url.replace('\\','\\\\').replace('%','\\%').replace('_','\\_')+'%')).fetchall()
            for row in rows:
                result=json.loads(row[0]);urls=[item.get('url') if isinstance(item,dict) else item for item in result.get('images',[])]
                if url in urls and result.get('prompt'):return snapshot({'prompt':result.get('prompt_original') or result['prompt'],**result.get('params',{})},result)
        except Exception:LOG.debug('旧生成历史回查失败',exc_info=True)
        return None

    @app.get('/api/canvas-preview/metadata')
    def get_metadata(url:str):
        path=local_path(url)
        value=image_metadata.read(path)
        if value and isinstance(value.get('run'),dict) and isinstance(value['run'].get('prompt'),str):return {'generation':clean_snapshot(value),'source':'图片内嵌元信息'}
        value=store().lookup(path,url)
        if value:return {'generation':value,'source':'SQLite 图片关联记录'}
        value=legacy(url)
        return {'generation':value,'source':'已有生成历史' if value else ''}

    @app.post('/api/canvas-preview/metadata')
    def save_metadata(payload:ImageMetadataRequest):
        path=local_path(payload.url);value=clean_snapshot(payload.generation)
        if not isinstance(value.get('run'),dict) or not value['run'].get('prompt'):raise HTTPException(422,'图片没有可保存的生成记录')
        existing=image_metadata.read(path) or store().lookup(path,payload.url)
        if existing and existing.get('record_id'):return {'generation':existing,'embedded':True}
        database=store();record_id=database.begin(value['run']['prompt'],request_parameters(value['run'].get('image_request') or value['run'].get('node') or {}),'legacy:canvas',status='recovered')
        value.update(schema='shiyin.generation/1',record_id=record_id,created_at=time.time())
        written=image_metadata.embed(path,value);database.associate(record_id,payload.url,path,value)
        database.finish(record_id,'succeeded',effective=value['run']['prompt'],urls=[payload.url])
        return {'generation':value,'embedded':written}

    @app.get('/api/canvas-preview/prompt-records')
    def get_prompt_records(search:str='',limit:int=50,cursor:str=''):return store().history_page(search[:300],limit,cursor[:500])
