import asyncio
import contextvars
import json
from pathlib import Path
import shutil

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from PIL import Image
from pydantic import BaseModel
from starlette.responses import JSONResponse

from canvas_core.database import CanvasDatabase
from canvas_core.prompt_provenance import PromptStore, register_prompt_provenance
from canvas_core import image_generation_metadata
from canvas_core.image_upload import normalize_image_orientation


class Request(BaseModel):
    prompt:str
    n:int=1
    provider_id:str='local'
    model:str='fixture'
    size:str='64x48'


def test_submission_sqlite_exports_reimport_and_failed_requests(tmp_path):
    db=CanvasDatabase(tmp_path/'canvas.db');db.initialize()
    image=tmp_path/'result.png';export=tmp_path/'export.png';Image.new('RGB',(64,48),'red').save(image)
    account=contextvars.ContextVar('test_account',default='admin')
    def history(result):shutil.copyfile(image,export)
    async def generate(payload):
        if payload.prompt=='失败提示词':raise HTTPException(503,'本地模拟失败')
        result={'prompt':'实际生成：'+payload.prompt,'prompt_original':payload.prompt,'images':['/assets/result.png'],'params':payload.model_dump()}
        ctx['save_to_history'](result);return result
    ctx={'DATABASE':db,'current_account_id':account.get,'output_file_from_url':lambda url:str(tmp_path/Path(url).name) if str(url).startswith('/assets/') and (tmp_path/Path(url).name).is_file() else None,
         'asset_library_media_kind':lambda path:'image','build_online_image_result':generate,'save_to_history':history}
    app=FastAPI()
    @app.middleware('http')
    async def account_authentication_middleware(request,call_next):
        token=account.set(request.headers.get('x-account','alice'))
        try:return await call_next(request)
        finally:account.reset(token)
    @app.post('/api/image-generate')
    async def submit(payload:Request):return await ctx['build_online_image_result'](payload)
    register_prompt_provenance(app,ctx);client=TestClient(app)
    response=client.post('/api/image-generate',json={'prompt':'中文提示词','api_key':'must-not-store'})
    assert response.status_code==200,response.text
    records=client.get('/api/canvas-preview/prompt-records').json()['items'];assert len(records)==1
    assert records[0]['original_prompt']=='中文提示词';assert records[0]['effective_prompt']=='实际生成：中文提示词';assert records[0]['status']=='succeeded'
    assert 'must-not-store' not in json.dumps(records)
    assert image_generation_metadata.read(export)['run']['prompt']=='实际生成：中文提示词'
    renamed=tmp_path/'imported.png';shutil.copyfile(export,renamed);image.unlink()
    info=client.get('/api/canvas-preview/metadata',params={'url':'/assets/imported.png'}).json();assert info['generation']['run']['prompt']=='实际生成：中文提示词'
    assert client.get('/api/canvas-preview/prompt-records',headers={'x-account':'bob'}).json()['items']==[]
    assert client.post('/api/image-generate',json={'prompt':'失败提示词'}).status_code==503
    assert client.post('/api/image-generate',json={'prompt':'校验失败也记录','n':'invalid'}).status_code==422
    rows=client.get('/api/canvas-preview/prompt-records').json()['items'];assert len(rows)==3;assert rows[0]['status']=='failed'
    reopened=PromptStore(CanvasDatabase(tmp_path/'canvas.db'),'alice');assert len(reopened.history())==3


def test_sqlite_hash_fallback_and_no_guessing_between_identical_pixels(tmp_path):
    db=CanvasDatabase(tmp_path/'db.sqlite');db.initialize();store=PromptStore(db,'alice')
    path=tmp_path/'source.bmp';Image.new('RGB',(30,40),'green').save(path)
    rid=store.begin('first',{},'/api/image');first={'run':{'prompt':'first'}};store.associate(rid,'/assets/source.bmp',path,first)
    copy=tmp_path/'copy.bmp';shutil.copyfile(path,copy);assert store.lookup(copy)==first
    # 字节变化但像素相同只能在来源无歧义时回查。
    png=tmp_path/'new.png';Image.open(path).save(png);assert store.lookup(png)==first
    second=store.begin('second',{},'/api/image');store.associate(second,'/assets/other.bmp',path,{'run':{'prompt':'second'}})
    assert store.lookup(png) is None
    assert store.lookup(copy) is None
    assert store.lookup(path,'/assets/source.bmp')==first


def test_existing_generation_history_and_stable_pagination(tmp_path):
    db=CanvasDatabase(tmp_path/'db.sqlite');db.initialize();store=PromptStore(db,'alice')
    current=store.begin('新提交',{},'/api/image');store.finish(current,'succeeded')
    db.prepend_history({'id':'old','prompt':'旧图片完整提示词','model':'legacy-model','timestamp':1,'images':[]})
    db.prepend_history({'id':'audited','prompt':'新提交','timestamp':2,'images':[],'prompt_record_id':current})
    page=store.history_page(limit=1);assert page['items'][0]['id']==current;assert page['next_cursor']
    second=store.history_page(limit=1,cursor=page['next_cursor']);assert second['items'][0]['original_prompt']=='旧图片完整提示词'
    assert second['items'][0]['parameters']['model']=='legacy-model';assert not second['next_cursor']


def test_rotated_import_retains_embedded_generation(tmp_path):
    source=tmp_path/'rotated.jpg';exif=Image.Exif();exif[274]=6;Image.new('RGB',(30,20),'red').save(source,exif=exif)
    value={'schema':'shiyin.generation/1','record_id':'portable','run':{'prompt':'保留方向校正后的提示词','refs':[],'image_request':{}}}
    image_generation_metadata.embed(source,value)
    db=CanvasDatabase(tmp_path/'db.sqlite');db.initialize()
    ctx={'DATABASE':db,'current_account_id':lambda:'alice','normalize_image_orientation':normalize_image_orientation}
    register_prompt_provenance(FastAPI(),ctx)
    data,width,height,changed=ctx['normalize_image_orientation'](source.read_bytes())
    assert changed and (width,height)==(20,30)
    target=tmp_path/'normalized.jpg';target.write_bytes(data);assert image_generation_metadata.read(target)==value


def test_generation_is_not_submitted_when_audit_cannot_be_saved():
    class UnavailableDatabase:
        def connect(self):raise OSError('fixture full disk')
    calls=[];app=FastAPI()
    @app.post('/api/generate')
    async def generate(payload:Request):calls.append(payload.prompt);return {'ok':True}
    register_prompt_provenance(app,{'DATABASE':UnavailableDatabase(),'current_account_id':lambda:'alice'})
    response=TestClient(app).post('/api/generate',json={'prompt':'先持久记录再生成'})
    assert response.status_code==503;assert not calls


def test_parallel_per_image_prompts_keep_exact_metadata(tmp_path):
    db=CanvasDatabase(tmp_path/'db.sqlite');db.initialize();paths=[]
    for index in range(2):
        path=tmp_path/f'image-{index}.png';Image.new('RGB',(16,16),(index*100,20,40)).save(path);paths.append(path)
    async def generate_ai_image(*args,**kwargs):await asyncio.sleep(0);return 'image',{}
    def save(result):
        for index,path in enumerate(paths):shutil.copyfile(path,tmp_path/f'export-{index}.png')
    ctx={'DATABASE':db,'current_account_id':lambda:'alice','generate_ai_image':generate_ai_image,'image_output_meta':lambda url:{'url':url,'kind':'image'},'save_to_history':save,
         'output_file_from_url':lambda url:str(tmp_path/Path(url).name),'asset_library_media_kind':lambda p:'image'}
    app=FastAPI()
    @app.post('/api/ecommerce-submit')
    async def submit(payload:dict):
        async def one(index):
            await ctx['generate_ai_image'](f'真正提交的镜头 {index}','16x16','high','fixture',[],'local')
            return ctx['image_output_meta'](f'/assets/image-{index}.png')
        items=await asyncio.gather(one(0),one(1));result={'prompt':'总体创作要求','params':{'model':'fixture'},'images':[item['url'] for item in items],'image_items':items}
        ctx['save_to_history'](result);return result
    register_prompt_provenance(app,ctx);client=TestClient(app)
    response=client.post('/api/ecommerce-submit',json={'options':{'instruction':'用户原始穿搭要求'},'n':2});assert response.status_code==200,response.text
    for index in range(2):assert image_generation_metadata.read(tmp_path/f'export-{index}.png')['run']['prompt']==f'真正提交的镜头 {index}'
    rows=client.get('/api/canvas-preview/prompt-records').json()['items'];assert len(rows)==1
    assert rows[0]['original_prompt']=='用户原始穿搭要求';assert set(rows[0]['parameters']['executed_prompts'])=={'真正提交的镜头 0','真正提交的镜头 1'}


def test_queued_provider_recovery_embeds_the_original_record(tmp_path):
    db=CanvasDatabase(tmp_path/'db.sqlite');db.initialize();image=tmp_path/'queued.png';Image.new('RGB',(16,16)).save(image)
    class Pending(Exception):submit_id='cloud-task'
    async def generate_ai_image(*args,**kwargs):raise Pending()
    async def build(payload):await ctx['generate_ai_image']('编译后的实际提示词','16x16','high','fixture',[],'local')
    ctx={'DATABASE':db,'current_account_id':lambda:'alice','generate_ai_image':generate_ai_image,'build_online_image_result':build,'JimengPendingError':Pending,
         'output_file_from_url':lambda url:str(image),'asset_library_media_kind':lambda p:'image'}
    app=FastAPI()
    @app.exception_handler(Pending)
    async def queued(request,error):return JSONResponse({'submit_id':'cloud-task','status':'pending'},status_code=202)
    @app.post('/api/image-generate')
    async def submit(payload:Request):return await ctx['build_online_image_result'](payload)
    @app.post('/api/jimeng/query-media')
    async def query(payload:dict):return {'status':'succeeded','urls':['/assets/queued.png'],'submit_id':payload['submit_id']}
    register_prompt_provenance(app,ctx);client=TestClient(app)
    assert client.post('/api/image-generate',json={'prompt':'原始提示词'}).status_code==202
    rows=client.get('/api/canvas-preview/prompt-records').json()['items'];assert len(rows)==1;assert rows[0]['status']=='accepted'
    assert client.post('/api/jimeng/query-media',json={'submit_id':'cloud-task'}).status_code==200
    assert image_generation_metadata.read(image)['run']['prompt']=='编译后的实际提示词'
    rows=client.get('/api/canvas-preview/prompt-records').json()['items'];assert len(rows)==1;assert rows[0]['status']=='succeeded'
