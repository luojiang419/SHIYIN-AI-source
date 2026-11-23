import base64
import hashlib
import io
import json

from PIL import Image

from canvas_core.database import CanvasDatabase


def inline_image():
    out = io.BytesIO()
    Image.new('RGB', (12, 9), 'blue').save(out, format='PNG')
    raw = out.getvalue()
    return 'data:image/png;base64,' + base64.b64encode(raw).decode(), raw


def test_new_writes_externalize_images_without_changing_bytes(tmp_path):
    db = CanvasDatabase(tmp_path / 'database/canvas.db')
    db.initialize()
    inline, raw = inline_image()
    db.prepend_history({'id': 'h', 'images': ['/assets/output/a.png'], 'inputs': [{'url': inline}]})
    octet = inline.replace('data:image/png', 'data:application/octet-stream')
    db.upsert_task('ecommerce', {'id': 't', 'inputs': [{'url': octet}], 'options': {'nested': [inline]}})
    history = db.list_history()[0]
    task = db.get_task('ecommerce', 't')
    url = history['inputs'][0]['url']
    assert url == task['inputs'][0]['url'] == task['options']['nested'][0]
    files = list((tmp_path / 'media/input/persisted-inline').iterdir())
    assert len(files) == 1 and files[0].read_bytes() == raw
    assert hashlib.sha256(raw).hexdigest() in url
    with db.connect() as c:
        assert 'data:image' not in c.execute('select references_json from work_items').fetchone()[0]


def test_history_migration_resumes_and_preserves_rows_and_invalid_data(tmp_path):
    db = CanvasDatabase(tmp_path / 'database/canvas.db')
    db.initialize()
    inline, raw = inline_image()
    with db.connect() as c:
        for i in range(205):
            c.execute('insert into tasks(id,kind,status,updated_at,payload_json) values(?,?,?,?,?)',
                      (str(i), 'test', '', i, json.dumps({'id': str(i), 'image': inline, 'invalid': 'data:image/png;base64,broken'})))
    result = db.migrate_inline_images(batch_size=200, max_batches=1)
    assert result['rows_changed'] == 200
    assert db.migrate_inline_images()['rows_changed'] == 5
    assert db.migrate_inline_images()['rows_changed'] == 0
    with db.connect() as c:
        assert c.execute('select count(*) from tasks').fetchone()[0] == 205
        values = [json.loads(r[0]) for r in c.execute('select payload_json from tasks')]
        assert all(v['image'].startswith('/assets/input/') and v['invalid'].endswith('broken') for v in values)
        assert c.execute('pragma integrity_check').fetchone()[0] == 'ok'
    assert list((tmp_path / 'media/input/persisted-inline').iterdir())[0].read_bytes() == raw


def test_canvas_logs_round_trip_and_unchanged_logs_are_not_rewritten(tmp_path):
    db = CanvasDatabase(tmp_path / 'canvas.db')
    db.initialize()
    value = {'id': 'c', 'nodes': [], 'logs': [{'id': 'one', 'text': 'x' * 20000}]}
    db.save_canvas(value)
    with db.connect() as c:
        assert 'logs' not in json.loads(c.execute('select payload_json from canvases').fetchone()[0])
        c.execute('create table log_writes(n integer)')
        c.execute('create trigger writes after update of payload_json on canvas_logs begin insert into log_writes values(1); end')
    db.save_canvas(value)
    assert db.get_canvas('c')['logs'] == value['logs']
    assert db.list_canvases()[0]['logs'] == value['logs']
    with db.connect() as c:
        assert c.execute('select count(*) from log_writes').fetchone()[0] == 0
    value['logs'].insert(0, {'id': 'two', 'text': 'new'})
    db.save_canvas(value)
    with db.connect() as c:
        assert c.execute('select count(*) from log_writes').fetchone()[0] == 0
    value['logs'][0]['text'] = 'changed'
    db.save_canvas(value)
    with db.connect() as c:
        assert c.execute('select count(*) from log_writes').fetchone()[0] == 1
    db.purge_canvas('c')
    with db.connect() as c:
        assert c.execute('select count(*) from canvas_logs').fetchone()[0] == 0


def test_legacy_canvas_logs_migrate_without_revision_change(tmp_path):
    db = CanvasDatabase(tmp_path / 'canvas.db')
    db.initialize()
    value = {'id': 'legacy', 'logs': [{'id': 'old'}], 'revision': 4}
    with db.connect() as c:
        c.execute('insert into canvases(id,updated_at,revision,payload_json) values(?,?,?,?)', ('legacy', 123, 4, json.dumps(value)))
    assert db.get_canvas('legacy') == value
    assert db.migrate_canvas_logs() == 1
    assert db.migrate_canvas_logs() == 0
    assert db.get_canvas('legacy') == value
    assert db.get_canvas_record('legacy')['revision'] == 4
