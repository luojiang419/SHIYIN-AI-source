import os
import io

from PIL import Image

from canvas_core.database import CanvasDatabase


def test_metadata_survives_restart_and_new_file_version_is_detected(tmp_path, monkeypatch):
    import main
    db = CanvasDatabase(tmp_path / 'database/canvas.db')
    db.initialize()
    output = tmp_path / 'out'
    output.mkdir()
    path = output / 'test.png'
    Image.new('RGB', (21, 13), 'red').save(path)
    monkeypatch.setattr(main, 'DATABASE', db)
    monkeypatch.setattr(main, 'OUTPUT_OUTPUT_DIR', str(output))
    db.prepend_history({'id': 'h', 'images': ['/assets/output/test.png']})
    row = db.list_work_items()['items'][0]
    first = main.finalize_work_items([row])[0]
    with db.connect() as c:
        saved = dict(c.execute('select format,mtime,file_size,asset_state from work_items').fetchone())
    assert saved['format'] == '.png' and saved['mtime'] == path.stat().st_mtime_ns
    assert saved['file_size'] == path.stat().st_size and saved['asset_state'] == 'local'
    restarted = CanvasDatabase(db.path)
    restarted.initialize()
    monkeypatch.setattr(main, 'DATABASE', restarted)
    real_probe = main.probe_media_file
    monkeypatch.setattr(main, 'probe_media_file', lambda *_: (_ for _ in ()).throw(AssertionError('重新打开了图片')))
    second = main.finalize_work_items(restarted.list_work_items()['items'])[0]
    assert first == second
    monkeypatch.setattr(main, 'probe_media_file', real_probe)
    Image.new('RGB', (31, 17), 'green').save(path)
    stat = path.stat()
    os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1000000000))
    updated = main.finalize_work_items(restarted.list_work_items()['items'])[0]
    assert updated['media_revision'] != first['media_revision']
    assert updated['width'] == 31 and updated['height'] == 17


def test_canvas_work_metadata_is_reused_from_persistent_list_index(tmp_path, monkeypatch):
    import main
    db = CanvasDatabase(tmp_path / 'canvas.db')
    db.initialize()
    output = tmp_path / 'out'
    output.mkdir()
    Image.new('RGB', (23, 19), 'blue').save(output / 'test.png')
    monkeypatch.setattr(main, 'DATABASE', db)
    monkeypatch.setattr(main, 'OUTPUT_OUTPUT_DIR', str(output))
    item = {'id':'canvas-c1', 'url':'/assets/output/test.png', 'created_at':1, 'original_name':'test.png'}
    first = main.finalize_work_items([item])[0]
    db.sync_work_list([first])
    restarted = CanvasDatabase(db.path)
    restarted.initialize()
    monkeypatch.setattr(main, 'DATABASE', restarted)
    monkeypatch.setattr(main, 'probe_media_file', lambda *_: (_ for _ in ()).throw(AssertionError('冷重启重读了画布作品原图')))
    assert main.finalize_work_items([item])[0] == first


def test_remote_work_thumbnail_downloads_once_and_keeps_original(tmp_path, monkeypatch):
    import main
    db = CanvasDatabase(tmp_path / 'canvas.db')
    db.initialize()
    original = 'https://cdn.example.test/original.png'
    item = {'id': 'remote', 'url': original, 'created_at': 1, 'media_type': 'image', 'kind': 'online'}
    db.sync_work_list([item])
    monkeypatch.setattr(main, 'DATABASE', db)
    monkeypatch.setattr(main, 'MEDIA_PREVIEW_DIR', str(tmp_path / 'previews'))
    buffer = io.BytesIO()
    Image.new('RGB', (2400, 1600), 'blue').save(buffer, format='PNG')
    calls = []
    def download(url, **kwargs):
        calls.append(url)
        return buffer.getvalue(), 'image/png'
    monkeypatch.setattr(main, 'fetch_remote_media_bytes', download)
    first = main.remote_work_preview_sync('remote')
    assert main.remote_work_preview_sync('remote') == first
    assert calls == [original]
    with Image.open(first) as image:
        assert image.size == (512, 341)
    assert db.query_work_list()['items'][0]['url'] == original


def test_background_metadata_backfills_all_accounts_and_restores_context(monkeypatch):
    import main
    from canvas_core.account_storage import account_scope, current_account_id
    monkeypatch.setattr(main.ACCOUNT_STORE,'list_accounts',lambda:[{'id':'admin-id','role':'admin'},
        {'id':'ordinary-a','role':'user'},{'id':'ordinary-b','role':'user'}])
    seen=[]
    def backfill():seen.append(current_account_id());return 1
    monkeypatch.setattr(main,'backfill_work_media_metadata',backfill)
    with account_scope('caller'):
        assert main.backfill_all_work_media_metadata()==3
        assert current_account_id()=='caller'
    assert seen==['admin','ordinary-a','ordinary-b']
