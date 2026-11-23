import asyncio

import main
from canvas_core.database import CanvasDatabase


def isolated(monkeypatch, tmp_path):
    database = CanvasDatabase(tmp_path / 'canvas.db')
    database.initialize()
    monkeypatch.setattr(main, 'DATABASE', database)
    monkeypatch.setattr(main, 'ECOMMERCE_TASKS', {})
    monkeypatch.setattr(main, 'ECOMMERCE_TASKS_LOADED_ACCOUNTS', set())
    monkeypatch.setattr(main, 'ECOMMERCE_ACTIVE_RECOVERY_ACCOUNTS', set())
    monkeypatch.setattr(main, 'publish_entity_changed', lambda *_args, **_kwargs: None)
    monkeypatch.setattr(main, 'ensure_ecommerce_tasks_loaded', lambda: (_ for _ in ()).throw(AssertionError('读取了所有任务')))
    return database


def test_single_task_and_batch_status_load_only_requested_rows(monkeypatch, tmp_path):
    database = isolated(monkeypatch, tmp_path)
    for i in range(10):
        database.upsert_task('ecommerce', {'id': str(i), 'status': 'succeeded', 'created_at': i, 'options': {'detail': 'x' * 50000}})
    assert main.get_ecommerce_task_sync('1')['options']['detail'] == 'x' * 50000
    result = asyncio.run(main.ecommerce_task_status(main.EcommerceTaskStatusRequest(ids=['1', '2'])))
    assert not result['missing']
    assert {task['id'] for task in result['tasks']} == {'1', '2'}
    assert set(main.ECOMMERCE_TASKS) == {'1', '2'}


def test_startup_recovery_reads_only_unfinished_tasks(monkeypatch, tmp_path):
    database = isolated(monkeypatch, tmp_path)
    database.upsert_task('ecommerce', {'id': 'complete', 'status': 'succeeded'})
    database.upsert_task('ecommerce', {'id': 'old-running', 'status': 'running'})
    main.recover_ecommerce_active_tasks()
    assert set(main.ECOMMERCE_TASKS) == {'old-running'}
    assert database.get_task('ecommerce', 'old-running')['status'] == 'interrupted'
    assert not main.ECOMMERCE_TASKS_LOADED_ACCOUNTS
