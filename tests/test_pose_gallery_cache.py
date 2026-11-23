import hashlib
import json
from pathlib import Path
import time

import httpx
import pytest

from canvas_core.pose_gallery_cache import GalleryCache, fingerprint, safe_path


def blob(raw):
    return hashlib.sha1(f'blob {len(raw)}\0'.encode()+raw).hexdigest()


class Upstream:
    def __init__(self):
        self.files={'LICENSE':b'MIT'}
        self.requests=[]
        self.offline=False
        self.failed_path=None

    def row(self, kind, identity, value=b'image'):
        row={'id':identity,'标题':identity,'原图':f'img/{kind}/{identity}.webp','缩略图':f'thumbs/{kind}/{identity}.webp'}
        self.files[row['原图']]=value
        self.files[row['缩略图']]=b'thumb'+value
        return row

    def catalog(self, kind, rows):
        self.files[f'data/{kind}-zh.json']=json.dumps(rows,ensure_ascii=False).encode()

    def handle(self, request):
        self.requests.append(str(request.url))
        if self.offline:
            raise httpx.ConnectError('offline',request=request)
        if request.url.host=='api.github.com':
            tree=[{'path':path,'sha':blob(raw),'size':len(raw),'type':'blob'} for path,raw in self.files.items()]
            return httpx.Response(200,json={'sha':'current-commit','truncated':False,'tree':tree})
        path=request.url.path.split('/current-commit/',1)[1]
        if path==self.failed_path:
            return httpx.Response(503)
        return httpx.Response(200,content=self.files[path])

    def client(self):
        return httpx.Client(transport=httpx.MockTransport(self.handle))


def seed(folder, upstream):
    records=[]
    for relative, raw in upstream.files.items():
        path=folder/relative
        path.parent.mkdir(parents=True,exist_ok=True)
        path.write_bytes(raw)
        records.append({'path':relative,'size':len(raw),'sha256':hashlib.sha256(raw).hexdigest()})
    (folder/'manifest.json').write_text(json.dumps({'files':records}),encoding='utf-8')


def finish(manager,kind='all'):
    manager.start(kind)
    manager.thread.join(10)
    assert not manager.thread.is_alive()
    return manager.status()


@pytest.fixture
def gallery(tmp_path):
    upstream=Upstream()
    for kind in ('portrait','costume','pose'):
        upstream.catalog(kind,[upstream.row(kind,'old-'+kind)])
    baseline=tmp_path/'baseline'
    seed(baseline,upstream)
    manager=GalleryCache(tmp_path/'cache',baseline,client_factory=upstream.client,workers=2)
    return manager,upstream,baseline


def test_adopts_existing_offline_library_without_downloading_images(gallery):
    manager,upstream,baseline=gallery
    result=finish(manager)
    assert result['status']=='succeeded'
    assert result['downloaded_files']==0
    assert len(upstream.requests)==1
    upstream.offline=True
    assert len(manager.catalog('portrait'))==1
    assert manager.resolve('img/portrait/old-portrait.webp').read_bytes()==b'image'
    assert finish(manager)['status']=='failed'
    assert len(manager.catalog('pose'))==1


def test_only_new_and_changed_files_download_and_new_entries_sort_first(gallery):
    manager,upstream,baseline=gallery
    finish(manager)
    old=manager.catalog('portrait')[0]
    old={k:v for k,v in old.items() if not k.startswith('_gallery_')}
    new=upstream.row('portrait','new-person',b'new-image')
    upstream.catalog('portrait',[old,new])
    result=finish(manager,'portrait')
    assert result['downloaded_files']==2
    assert manager.catalog('portrait')[0]['id']=='new-person'
    assert manager.catalog('portrait')[1]['_gallery_updated_at']==0
    result=finish(manager,'portrait')
    assert result['downloaded_files']==0
    upstream.files[old['原图']]=b'changed-original'
    result=finish(manager,'portrait')
    assert result['downloaded_files']==1
    assert manager.catalog('portrait')[0]['id']==old['id']
    assert (baseline/old['原图']).read_bytes()==b'image'


def test_missing_or_corrupt_download_is_repaired_without_redownloading_others(gallery):
    manager,upstream,_=gallery
    finish(manager)
    row=upstream.row('costume','new-clothing',b'clothing')
    upstream.catalog('costume',[row])
    assert finish(manager,'costume')['downloaded_files']==2
    manager.resolve(row['原图']).write_bytes(b'broken')
    assert finish(manager,'costume')['downloaded_files']==1
    assert manager.resolve(row['原图']).read_bytes()==b'clothing'
    manager.resolve(row['缩略图']).unlink()
    assert finish(manager,'costume')['downloaded_files']==1
    assert not list((manager.root/'files').rglob('*.download'))


def test_restart_keeps_catalog_and_completed_downloads(gallery):
    manager,upstream,baseline=gallery
    finish(manager)
    row=upstream.row('pose','new-pose')
    upstream.catalog('pose',[row])
    finish(manager,'pose')
    restored=GalleryCache(manager.root,baseline,client_factory=upstream.client)
    assert restored.catalog('pose')[0]['id']=='new-pose'
    assert finish(restored,'pose')['downloaded_files']==0


def test_persistent_data_remains_usable_without_installed_baseline(gallery,tmp_path):
    manager,upstream,_=gallery
    assert finish(manager)['downloaded_files']==0
    upstream.offline=True
    restored=GalleryCache(manager.root,tmp_path/'unavailable-installed-web',client_factory=upstream.client)
    assert len(restored.catalog('portrait'))==1
    assert restored.resolve('img/portrait/old-portrait.webp').read_bytes()==b'image'
    assert restored.index['img/portrait/old-portrait.webp']['source']=='files'


def test_failed_update_keeps_existing_catalog_and_retry_only_downloads_the_missing_update(gallery):
    manager,upstream,_=gallery
    finish(manager)
    row=manager.catalog('portrait')[0]
    upstream.files[row['原图']]=b'updated-photo'
    upstream.failed_path=row['原图']
    assert finish(manager,'portrait')['status']=='failed'
    assert len(manager.catalog('portrait'))==1
    assert manager.resolve(row['原图']).read_bytes()==b'image'
    upstream.failed_path=None
    result=finish(manager,'portrait')
    assert result['status']=='succeeded' and result['downloaded_files']==1


def test_pose_depth_files_are_included(gallery):
    manager,upstream,_=gallery
    finish(manager)
    row=upstream.row('pose','depth-pose')
    upstream.files['img/depth/pose/depth-pose.webp']=b'depth'
    upstream.files['thumbs/depth/pose/depth-pose.webp']=b'depth-thumb'
    upstream.catalog('pose',[row])
    assert finish(manager,'pose')['downloaded_files']==4
    assert manager.resolve('img/depth/pose/depth-pose.webp').read_bytes()==b'depth'


@pytest.mark.parametrize('path',['../secret','/absolute','img/../../secret','img\\secret','img/C:/secret','other/private','img//x'])
def test_paths_cannot_escape_the_gallery(path):
    with pytest.raises(ValueError):safe_path(path)
