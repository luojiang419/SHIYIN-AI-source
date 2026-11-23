"""隔离加载相邻项目真实路由与 Key 校验；仅模拟算力输出，不启动 GPU。"""
import ast
import asyncio
import base64
from dataclasses import asdict, dataclass
import importlib
import io
import json
import mimetypes
from pathlib import Path
import sys
import tempfile
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[2]
SOURCE = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path('G:/app/minimax')
sys.path.insert(0, str(ROOT))
import main
import httpx
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from PIL import Image

client_type = httpx.AsyncClient
with tempfile.TemporaryDirectory(prefix='minimax-api-fixture-') as directory:
    temp = Path(directory)
    sys.path.insert(0, str(SOURCE))
    config = importlib.import_module('app.config')
    for name in ['OUTPUT_DIR', 'RUNTIME_DIR', 'WEB_OUTPUT_DIR', 'COMFY_INPUT_DIR']:
        setattr(config, name, temp / name.lower())
        getattr(config, name).mkdir(parents=True)
    config.JOB_DATABASE_FILE = temp / 'jobs.sqlite3'
    module = importlib.import_module('app.image_studio')
    workflow = importlib.import_module('app.qwen_workflow')
    image = io.BytesIO()
    Image.new('RGB', (128, 96), '#d19952').save(image, format='PNG')
    image_bytes = image.getvalue()
    info = {node['class_type']: {} for node in workflow.comfy_prompt('probe', 512, 512, 1, 1, []).values()}
    for node, field, name in [('UnetLoaderGGUF', 'unet_name', workflow.MODEL), ('CLIPLoader', 'clip_name', workflow.CLIP), ('VAELoader', 'vae_name', workflow.VAE)]:
        info[node] = {'input': {'required': {field: [[name]]}}}
    comfy = Mock(base_url='http://127.0.0.1:8190')
    comfy._get_json.return_value = info
    studio = module.ImageStudio(comfy, temp / 'images')
    studio.execute = Mock(return_value=image_bytes)
    studio.upload = Mock(return_value='reference.png')
    app = FastAPI()
    with patch.object(module, 'ImageStudio', return_value=studio):
        module.install_routes(app, Mock(_comfy=comfy))
    key = studio.keys.create('隔离联调测试')['api_key']
    @dataclass
    class FixtureJob:
        id: str = 'video-fixture'
        status: str = 'done'
        output: str = '/outputs/result.mp4'
        error: str = ''
    video = temp / 'result.mp4'
    video.write_bytes(b'fixture-video-output')
    job = FixtureJob()
    manager = Mock(create=Mock(return_value=job), get=Mock(return_value=job), queue_details=Mock(return_value={}))
    scope = {'HTTPException': HTTPException, 'FileResponse': FileResponse, 'asdict': asdict, 'jobs': manager,
             '_archive_api_reference_payload': lambda value:value, '_resolve_job_output': lambda _:video, 'mimetypes':mimetypes}
    names = {'generate', 'job_status', 'download_job_output'}
    for node in ast.parse((SOURCE / 'app/server.py').read_text(encoding='utf-8')).body:
        if isinstance(node, ast.FunctionDef) and node.name in names:
            node.decorator_list = []
            exec(compile(ast.Module(body=[node], type_ignores=[]), str(SOURCE / 'app/server.py'), 'exec'), scope)
    for route, name, methods in [('/api/generate','generate',['POST']),('/api/jobs/{job_id}','job_status',['GET']),('/api/jobs/{job_id}/download','download_job_output',['GET'])]:
        app.add_api_route(route, scope[name], methods=methods)
    transport = httpx.ASGITransport(app=app, client=('198.51.100.10', 40000))
    provider = {'id':'fixture-compute','protocol':'openai','base_url':'http://node:7860/v1','image_models':[workflow.MODEL],'video_models':['minimax-h3']}
    def factory(**kwargs):
        return client_type(transport=transport, **kwargs)
    async def run():
        with patch.object(main.httpx, 'AsyncClient', factory), patch.object(main, 'provider_env_key_value', return_value=key), patch.object(main, 'get_api_provider', return_value=provider), patch.object(main, 'output_path_for', return_value=str(temp / 'downloaded.mp4')), patch.object(main, 'output_url_for', return_value='/assets/output/fixture.mp4'), patch.object(main, 'register_internal_media_object'):
            models = await main.fetch_models_from_upstream(provider['base_url'], key)
            assert models['image_models'] == [workflow.MODEL]
            assert models['video_models'] == ['minimax-h3'] and not models['chat_models']
            for kind, expected in [('image', [workflow.MODEL]), ('video', ['minimax-h3']), ('chat', [])]:
                scoped = await main.fetch_models_from_upstream(provider['base_url'], key, model_type=kind)
                assert scoped['all'] == expected
                assert all(not scoped[f'{other}_models'] for other in ['image','video','chat'] if other != kind)
            for suffix in ['/v1','/qwen/v1']:
                provider['base_url'] = 'http://node:7860' + suffix
                result, _ = await main.generate_ai_image('红色陶瓷杯', '512x512', 'high', workflow.MODEL, provider_id=provider['id'])
                assert result['type'] == 'b64'
                with Image.open(io.BytesIO(base64.b64decode(result['value']))) as generated:
                    assert generated.convert('RGB').getpixel((0,0)) == (209,153,82)
                reference = temp / 'reference.png'
                reference.write_bytes(image_bytes)
                with patch.object(main, 'output_file_from_url', return_value=str(reference)):
                    edited, _ = await main.generate_ai_image('杯子改为蓝色', '512x512', 'high', workflow.MODEL,
                        reference_images=[{'url':'/assets/reference.png'}], provider_id=provider['id'])
                assert edited['type'] == 'b64'
            payload = main.CanvasVideoRequest(provider_id=provider['id'], model='minimax-h3', prompt='湖边镜头')
            async with factory() as client:
                result = await main.generate_minimax_h3_video(client, payload, provider)
                assert result['videos'] == ['/assets/output/fixture.mp4']
                assert (temp / 'downloaded.mp4').read_bytes() == b'fixture-video-output'
                for path in ['/v1/models','/api/jobs/video-fixture','/api/jobs/video-fixture/download']:
                    invalid = await client.get('http://node:7860'+path, headers={'Authorization':'Bearer invalid-fixture'})
                    assert invalid.status_code == 401, (path,invalid.status_code)
        return {'passed':True,'realSourceRoutes':True,'modelTypes':['image','video'],'scopedModelReads':True,'imageEndpoints':['/v1','/qwen/v1'],'h3SubmitPollAuthenticatedDownload':True,'invalidKeyRejected':True,'imageEdit':True,'gpuInvoked':False}
    try:
        report = asyncio.run(run())
        (ROOT / '.codex-tmp').mkdir(exist_ok=True)
        (ROOT / '.codex-tmp/minimax-source-check.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
        print(json.dumps(report,ensure_ascii=False))
    finally:
        studio.executor.shutdown(wait=True)
