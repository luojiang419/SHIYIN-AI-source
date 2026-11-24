from canvas_core.database import CanvasDatabase


def work(i, stamp=None):
    return {'id': f'w{i:04}', 'created_at': i if stamp is None else stamp, 'kind': 'online',
            'media_type': 'image', 'name': f'Name {i}', 'prompt': '蓝色裙子 red dress', 'references': []}


def test_keyset_pages_survive_newer_insertion_and_search_keeps_substrings(tmp_path):
    db = CanvasDatabase(tmp_path / 'canvas.db')
    db.initialize()
    items = [work(i) for i in range(125)]
    db.sync_work_list(items)
    first = db.query_work_list(limit=60)
    assert len(first['items']) == 60 and first['total'] == 125
    db.sync_work_list(items + [work(9999)])
    second = db.query_work_list(limit=60, cursor=first['next_cursor'])
    third = db.query_work_list(limit=60, cursor=second['next_cursor'])
    seen = [item['id'] for page in (first, second, third) for item in page['items']]
    assert len(seen) == len(set(seen)) == 125
    assert db.query_work_list(search='色裙')['total'] == 126
    assert db.query_work_list(search='d dre')['total'] == 126
    with db.connect() as c:
        assert c.execute('select count(*) from work_list_fts').fetchone()[0] == 126


def test_deep_page_decodes_full_payload_only_for_current_page(tmp_path, monkeypatch):
    from canvas_core import database as module
    db = CanvasDatabase(tmp_path / 'canvas.db')
    db.initialize()
    items = [dict(work(i), large='x' * 10000) for i in range(125)]
    db.sync_work_list(items)
    decode = module._payload
    full = []
    def counted(raw, default=None):
        if len(raw or '') > 5000:
            full.append(1)
        return decode(raw, default)
    monkeypatch.setattr(module, '_payload', counted)
    result = db.query_work_list(limit=5, cursor='works#100')
    assert len(result['items']) == 5 and len(full) == 5


def test_sql_index_does_not_keep_evicted_account_snapshot_alive(tmp_path):
    import gc
    import weakref
    from canvas_core.database import WorkListSnapshot
    db=CanvasDatabase(tmp_path/'canvas.db');db.initialize()
    snapshot=WorkListSnapshot([work(i) for i in range(125)])
    reference=weakref.ref(snapshot)
    db.sync_work_list(snapshot)
    del snapshot
    gc.collect()
    assert reference() is None
    assert db.query_work_list(limit=5)['total']==125


def test_bulk_refresh_preserves_search_and_rolls_back_on_failure(tmp_path):
    import sqlite3
    import pytest
    db = CanvasDatabase(tmp_path / 'canvas.db')
    db.initialize()
    original = [work(i) for i in range(180)]
    updated = [dict(work(i), prompt='new collection') for i in range(1, 185)]
    db.sync_work_list(original)
    with db.connect() as connection:
        connection.execute("""CREATE TRIGGER interrupt_refresh BEFORE INSERT ON work_list_entries
                              WHEN new.id='w0080' BEGIN SELECT RAISE(ABORT,'interrupted'); END""")
    with pytest.raises(sqlite3.IntegrityError, match='interrupted'):
        db.sync_work_list(updated)
    assert db.query_work_list(search='red dress')['total'] == len(original)
    with db.connect() as connection:
        connection.execute('DROP TRIGGER interrupt_refresh')
    db.sync_work_list(updated)
    assert db.query_work_list(search='red dress')['total'] == 0
    assert db.query_work_list(search='collection')['total'] == len(updated)


def test_indexed_first_page_uses_committed_account_rows_without_rebuilding(tmp_path, monkeypatch):
    import main
    first = CanvasDatabase(tmp_path / 'first.db')
    second = CanvasDatabase(tmp_path / 'second.db')
    for db in (first, second):
        db.initialize()
    first.sync_work_list([dict(work(1), favorite=True), work(2)])
    monkeypatch.setattr(main, 'works_list_snapshot', lambda: 1 / 0)
    monkeypatch.setattr(main, 'DATABASE', first)
    page = main.get_indexed_work_first_page(favorite=True)
    assert [item['id'] for item in page['works']] == ['w0001']
    assert page['revision'] == ''
    monkeypatch.setattr(main, 'DATABASE', second)
    assert main.get_indexed_work_first_page()['works'] == []
