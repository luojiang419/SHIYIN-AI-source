import os
import subprocess
import sys
from pathlib import Path


def test_public_assets_review_permissions_and_media_references(tmp_path):
    code = '''
from io import BytesIO
from PIL import Image, ImageDraw
from fastapi.testclient import TestClient
import main
from canvas_core.account_storage import account_scope
from canvas_core.sharing_snapshot import build_snapshot, collect_live

origin = 'https://platform.test'
def client():
    return TestClient(main.app, base_url=origin, headers={'Origin':origin})
def picture(index):
    stream = BytesIO()
    image = Image.new('RGB',(28,20),(index,60,80))
    ImageDraw.Draw(image).rectangle((2,2,9,10),fill=(index*2,80,110))
    image.save(stream,'PNG')
    return stream.getvalue()
def files(start,end):
    return [('files',(f'样片{index}.png',picture(index),'image/png')) for index in range(start,end)]

with client() as admin:
    token=main.SETUP_TOKEN.path.read_text().strip()
    register='/api/account/register'
    assert admin.post(register,json={'account':'Admin','password':'pw','setup_token':token}).status_code==201
    user, other = client(),client()
    owner=user.post(register,json={'account':'CreatorA','password':'pw'}).json()['account']['account_id']
    receiver=other.post(register,json={'account':'CreatorB','password':'pw'}).json()['account']['account_id']
    library='/api/asset-library'
    assert len(user.get('/api/platform/assets/categories').json()['items'])==8
    category=user.get('/api/platform/assets/categories').json()['items'][0]['id']
    merged=user.get(library).json()['library']
    assert merged['active_library_id']=='public' and merged['libraries'][0]['id']=='public'
    assert user.post(library+'/categories',json={'library_id':'public','name':'禁止创建'}).status_code==403
    uploads='/api/admin/platform/assets/upload'
    response=admin.post(uploads,files=files(20,40),data={'category_id':category})
    assert response.status_code==201,response.text
    approved=response.json()['items']
    assert len(approved)==20 and all(item['review_status']=='approved' for item in approved)
    assert sum(len(cat['items']) for cat in other.get(library).json()['library']['categories'])==20
    assert other.get(approved[0]['url']+'?w=128').headers['content-type']=='image/webp'
    assert client().get(approved[0]['url']).status_code==401
    dupe=admin.post(uploads,files=files(20,21),data={'category_id':category}).json()['items'][0]
    assert dupe['id']==approved[0]['id']
    assert admin.post(uploads,files=[('files',('script.svg',b'<svg/>','image/svg+xml'))],
                      data={'category_id':category}).status_code==415

    response=user.post(library+'/items/upload',files=files(40,45),data={
        'library_id':'public','category_id':category,'note':'试片待审核',
    })
    assert response.status_code==200,response.text
    pending=response.json()['items']
    ids=[item['id'] for item in pending]
    assert len(ids)==5 and all(item['review_status']=='pending' for item in pending)
    media=pending[0]['url']
    assert user.get(media).status_code==200 and admin.get(media).status_code==200
    assert other.get(media).status_code==404
    assert other.get(media+'?w=128').status_code==404
    assert other.delete('/api/platform/assets/'+ids[0]).status_code==403
    assert user.patch(library+'/items/'+ids[0],json={'library_id':'public','name':'禁止编辑'}).status_code==403
    assert len(user.get('/api/platform/assets/mine?status=pending').json()['items'])==5
    review='/api/admin/platform/assets/review'
    assert user.get(review).status_code==403
    queue=admin.get(review).json()['items']
    assert len(queue)==5 and queue[0]['similar']
    assert admin.post(review,json={'ids':ids[3:],'action':'reject'}).status_code==400
    assert admin.post(review,json={'ids':['a']*201,'action':'approve'}).status_code==400
    rejected=admin.post(review,json={'ids':ids[3:],'action':'reject','note':'图片不符'}).json()['items']
    assert all(item['review_status']=='rejected' for item in rejected)
    response=admin.post(review,json={'ids':ids[:3],'action':'approve','tags':['商品图']})
    assert response.status_code==200,response.text
    assert len(response.json()['items'])==3
    assert other.get(media).status_code==200
    assert other.get(pending[-1]['url']).status_code==404
    assert user.get('/api/platform/assets/mine?status=rejected').json()['items'][0]['review_note']=='图片不符'
    assert user.delete('/api/platform/assets/'+ids[-1]).status_code==403
    assert main.PLATFORM.assets.pending_count()==0

    with account_scope(receiver):
        assert main.reference_to_data_url({'url':media}).startswith('data:image/png;base64,')
        assert main.media_reference_to_url(media).startswith('data:image/png;base64,')
        assert main.output_file_from_url(pending[-1]['url']) is None
        canvas={'title':'素材引用样片','nodes':[{'id':'x','url':media}],'connections':[]}
        archive, metadata=main.build_canvas_package_archive(canvas)
        assert metadata['resources'] and len(archive)>0
        snapshot=build_snapshot(canvas,receiver,main.sharing_snapshot_host(),main.SHARING_SERVICE.media)
        assert snapshot.resources[0]['url']==media and not snapshot.shas
        _, sources=collect_live(canvas,main.sharing_snapshot_host())
        assert not sources
    with account_scope(owner):
        private={'nodes':[{'id':'x','url':pending[-1]['url']}]}
        snapshot=build_snapshot(private,owner,main.sharing_snapshot_host(),main.SHARING_SERVICE.media,rewrite=True)
        assert snapshot.canvas['nodes'][0]['url']==''

    copy=other.post(library+'/items/crop',json={'ids':[ids[0]],'library_id':'public'})
    assert copy.status_code==200,copy.text
    assert copy.json()['items'][0]['url'].startswith('/assets/library/')
    assert other.get(media).status_code==200
'''
    environment = {key: value for key, value in os.environ.items() if not key.startswith(("CANVAS_", "API_PROVIDER_"))}
    environment.update(CANVAS_RUNTIME_MODE="server", CANVAS_DATA_DIR=str(tmp_path / "data"),
                       CANVAS_DWPOSE_AUTO_DOWNLOAD="0", CANVAS_DEPTH_AUTO_DOWNLOAD="0")
    completed = subprocess.run(
        [sys.executable, "-X", "utf8", "-c", code], cwd=Path(__file__).resolve().parents[1],
        env=environment, capture_output=True, encoding="utf-8", timeout=90,
    )
    assert completed.returncode == 0, completed.stdout + completed.stderr
