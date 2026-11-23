import copy
import shutil
from pathlib import Path
import threading

from fastapi import FastAPI
from fastapi.testclient import TestClient
from canvas_core.database import CanvasDatabase
from canvas_core.fullscreen_preview import register_fullscreen_preview


def test_preferences_and_complete_favorites(tmp_path):
    database=CanvasDatabase(tmp_path/'db.sqlite');database.initialize()
    account=['alice'];library={'libraries':[]}
    images=tmp_path/'images';images.mkdir();(images/'source.png').write_bytes(b'image');(images/'ref.png').write_bytes(b'reference')
    def local(url):
        path=images/str(url).split('/')[-1]
        return str(path) if str(url).startswith('/assets/') and path.is_file() else None
    def store(src,name,subdir):
        dest=images/f'copy-{len(list(images.iterdir()))}.png';shutil.copyfile(src,dest)
        return dest.name,{'id':dest.stem,'url':'/assets/'+dest.name,'name':name,'kind':'image'}
    def save(value):library.clear();library.update(copy.deepcopy(value))
    app=FastAPI();register_fullscreen_preview(app,{'current_account_id':lambda:account[0],'DATABASE':database,'load_asset_library':lambda:copy.deepcopy(library),'save_asset_library':save,'output_file_from_url':local,'asset_library_media_kind':lambda p:'image','make_asset_library_item':store})
    client=TestClient(app)
    assert client.get('/api/canvas-preview/settings').json()['mode']=='detailed'
    assert client.put('/api/canvas-preview/settings',json={'mode':'compact'}).status_code==200
    assert client.put('/api/canvas-preview/settings',json={'mode':'other'}).status_code==422
    account[0]='bob';assert client.get('/api/canvas-preview/settings').json()['mode']=='detailed';account[0]='alice'
    payload={'url':'/assets/source.png','source_key':'canvas:image1','name':'结果.png','generation':{'run':{'prompt':'侧面细节','node':{'model':'private-model','api_key':'never-store'},'refs':[{'url':'/assets/ref.png','role':'side-detail'}],'image_request':{'model':'private-model','reference_images':[{'url':'/assets/ref.png'}]}}}}
    response=client.post('/api/canvas-preview/favorites',json=payload);assert response.status_code==200,response.text
    item=response.json()['item'];assert item['generation']['run']['prompt']=='侧面细节'
    assert 'api_key' not in item['generation']['run']['node']
    assert item['generation']['run']['refs'][0]['role']=='side-detail'
    assert item['generation']['run']['image_request']['reference_images']==item['generation']['run']['refs']
    assert Path(local(item['url'])).read_bytes()==b'image'
    assert Path(local(item['generation']['run']['refs'][0]['url'])).read_bytes()==b'reference'
    count=len(list(images.iterdir()));assert client.post('/api/canvas-preview/favorites',json=payload).json()['existing']
    assert len(list(images.iterdir()))==count
    (images/'source.png').unlink();(images/'ref.png').unlink()
    assert Path(local(item['url'])).is_file()
    assert len(client.get('/api/canvas-preview/favorites').json()['items'])==1
    account[0]='bob';assert client.get('/api/canvas-preview/favorites').json()['items']==[]
    assert client.post('/api/canvas-preview/favorites',json={**payload,'generation':{'run':[]}}).status_code==422


def test_startup_migration_cannot_overwrite_new_favorite(tmp_path):
    database=CanvasDatabase(tmp_path/'db.sqlite');database.initialize()
    library={'libraries':[]};loaded=threading.Event();release=threading.Event()
    image=tmp_path/'source.png';image.write_bytes(b'image')
    def save(value):library.clear();library.update(copy.deepcopy(value))
    def migration():
        before=ctx['load_asset_library']();loaded.set();release.wait(2);ctx['save_asset_library'](before)
    def store(src,name,subdir):
        dest=tmp_path/'copy.png';shutil.copyfile(src,dest)
        return dest.name,{'id':'favorite','url':'/assets/copy.png','name':name,'kind':'image'}
    ctx={'current_account_id':lambda:'alice','DATABASE':database,'load_asset_library':lambda:copy.deepcopy(library),'save_asset_library':save,
         'migrate_asset_library_into_dirs':migration,'output_file_from_url':lambda url:str(tmp_path/Path(url).name),
         'asset_library_media_kind':lambda p:'image','make_asset_library_item':store}
    app=FastAPI();register_fullscreen_preview(app,ctx);client=TestClient(app)
    thread=threading.Thread(target=ctx['migrate_asset_library_into_dirs']);thread.start();assert loaded.wait(1)
    timer=threading.Timer(.3,release.set);timer.start()
    try:
        response=client.post('/api/canvas-preview/favorites',json={'url':'/assets/source.png','generation':{}})
        assert response.status_code==200,response.text
        thread.join(2);assert not thread.is_alive()
        assert len(client.get('/api/canvas-preview/favorites').json()['items'])==1
    finally:
        release.set();thread.join(2);timer.join()
