import json

import pytest

from canvas_core import database as module
from canvas_core.database import CanvasDatabase


def test_task_summary_pages_do_not_parse_full_payloads(monkeypatch, tmp_path):
    database = CanvasDatabase(tmp_path / 'canvas.db')
    database.initialize()
    for i in range(125):
        database.upsert_task('ecommerce', {'id': f'task-{i:03}', 'created_at': i + 1, 'updated_at': i + 1,
            'status': 'succeeded', 'operation': 'universal',
            'inputs': [{'url': f'/assets/input/{i}.png', 'role': 'source'}],
            'options': {'prompt_policy': 'free' if i % 5 == 0 else '', 'large_snapshot': 'x' * 40000},
            'result': {'images': [f'/assets/output/{i}.png']}})
    decode = module._payload
    def small_only(raw, default=None):
        assert len(raw or '') < 5000, '列表解码了完整任务快照'
        return decode(raw, default)
    monkeypatch.setattr(module, '_payload', small_only)
    first = database.list_task_summaries('ecommerce', limit=60, workspace='standard')
    second = database.list_task_summaries('ecommerce', limit=60, cursor=first['next_cursor'], workspace='standard')
    items = first['tasks'] + second['tasks']
    assert len(first['tasks']) == 60 and len(items) == 100
    assert len({task['id'] for task in items}) == 100
    assert not second['next_cursor']
    assert [task['created_at'] for task in items] == sorted((task['created_at'] for task in items), reverse=True)
    assert len(json.dumps(first)) < 60000
    assert all(task['_summary_only'] for task in items)
    with pytest.raises(ValueError):
        database.list_task_summaries('ecommerce', cursor='not-a-valid-cursor')


def test_legacy_rows_are_indexed_and_deletion_removes_summary(tmp_path):
    database = CanvasDatabase(tmp_path / 'canvas.db')
    database.initialize()
    with database.connect() as connection:
        connection.execute('INSERT INTO tasks(id,kind,status,updated_at,payload_json) VALUES(?,?,?,?,?)',
                           ('legacy', 'ecommerce', 'failed', 1, json.dumps({'id': 'legacy', 'created_at': 1, 'status': 'failed'})))
    assert database.list_task_summaries('ecommerce')['tasks'][0]['id'] == 'legacy'
    database.delete_task('ecommerce', 'legacy')
    assert not database.list_task_summaries('ecommerce')['tasks']


def test_canvas_meta_reads_summary_without_payload_decode(monkeypatch, tmp_path):
    database = CanvasDatabase(tmp_path / 'canvas.db')
    database.initialize()
    database.save_canvas({'id': 'meta', 'title': '摘要', 'nodes': [], 'logs': [{'text': 'x' * 1000000}]})
    monkeypatch.setattr(module, '_payload', lambda *_args, **_kwargs: (_ for _ in ()).throw(AssertionError('metadata read payload')))
    assert database.get_canvas_record('meta')['title'] == '摘要'
