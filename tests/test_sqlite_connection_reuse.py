import sqlite3
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import pytest

from canvas_core.account_storage import AccountStorageRegistry
from canvas_core.data_layout import DataLayout
from canvas_core.database import CanvasDatabase


def test_repeated_queries_reuse_connection_and_keep_wal(tmp_path):
    database = CanvasDatabase(tmp_path / 'cached.db', reuse_connections=True)
    try:
        database.initialize()
        physical = []
        for _ in range(100):
            with database.connect() as connection:
                physical.append(connection.execute('SELECT 1').connection)
        assert len({id(connection) for connection in physical}) == 1
        assert database.path.with_name(database.path.name + '-wal').exists()
    finally:
        database.close_connections()
    with pytest.raises(sqlite3.ProgrammingError):
        physical[0].execute('SELECT 1')


def test_rollback_and_nested_leases_are_isolated(tmp_path):
    database = CanvasDatabase(tmp_path / 'transactions.db', reuse_connections=True)
    try:
        database.initialize()
        with database.connect() as connection:
            connection.execute('CREATE TABLE lease_test(value INTEGER)')
        with pytest.raises(ValueError):
            with database.connect() as connection:
                connection.execute('BEGIN')
                connection.execute('INSERT INTO lease_test VALUES(1)')
                raise ValueError('rollback')
        with database.transaction(immediate=True) as outer:
            with database.connect() as inner:
                assert outer.execute('SELECT 1').connection is not inner.execute('SELECT 1').connection
                assert inner.execute('SELECT COUNT(*) FROM lease_test').fetchone()[0] == 0
        with pytest.raises(sqlite3.ProgrammingError):
            inner.execute('SELECT 1')
    finally:
        database.close_connections()


def test_idle_cache_is_bounded_and_forget_closes_it(tmp_path):
    layout = DataLayout.from_root(tmp_path / 'account')
    layout.ensure()
    admin = CanvasDatabase(tmp_path / 'admin.db')
    registry = AccountStorageRegistry(SimpleNamespace(account_layout=lambda _identifier: layout), layout, admin, reuse_connections=True)
    database = registry.database_for('user')
    barrier = threading.Barrier(24)

    def query(_index):
        with database.connect() as connection:
            physical = connection.execute('SELECT 1').connection
            barrier.wait(timeout=10)
            return physical

    with ThreadPoolExecutor(max_workers=24) as pool:
        physical = list(pool.map(query, range(24)))
    assert database.connection_cache_stats()['idle'] <= database.connection_cache_stats()['limit']
    registry.forget('user')
    for connection in physical:
        with pytest.raises(sqlite3.ProgrammingError):
            connection.execute('SELECT 1')


def test_account_initialization_does_not_block_other_cached_layouts(monkeypatch, tmp_path):
    layout = DataLayout.from_root(tmp_path / 'account')
    layout.ensure()
    registry = AccountStorageRegistry(SimpleNamespace(account_layout=lambda _identifier: layout), layout,
                                      CanvasDatabase(tmp_path / 'admin.db'))
    initialize = CanvasDatabase.initialize
    started = threading.Event()
    def slow(database):
        started.set(); time.sleep(0.2); return initialize(database)
    monkeypatch.setattr(CanvasDatabase, 'initialize', slow)
    with ThreadPoolExecutor(max_workers=1) as pool:
        pending = pool.submit(registry.database_for, 'new-user')
        assert started.wait(timeout=2)
        began = time.perf_counter(); registry.layout_for('admin'); latency = time.perf_counter() - began
        pending.result(timeout=3)
    assert latency < 0.05, f'新账号初始化阻塞已有账号 {latency * 1000:.1f}ms'
