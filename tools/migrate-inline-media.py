"""离线迁移历史内联图片与画布日志；必须先备份并在独立副本演练。"""
import argparse
import base64
import hashlib
import json
import shutil
import sqlite3
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from canvas_core.database import CanvasDatabase


def business_counts(connection):
    tables = {r[0] for r in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    return {table: connection.execute(f'SELECT COUNT(*) FROM {table}').fetchone()[0]
            for table in ('canvases', 'tasks', 'generation_history', 'work_items', 'local_asset_items', 'conversations')
            if table in tables}


def verify_against(path, original_path):
    """逐字段比较备份；唯一允许的语义变化是data图片替换为字节一致的本地引用。"""
    references = 0
    media = path.parent.parent / 'media/input/persisted-inline'
    def equivalent(before, after):
        nonlocal references
        if before == after:
            return
        if isinstance(before, str) and before.lower().startswith('data:') and isinstance(after, str) and after.startswith('/assets/input/persisted-inline/'):
            raw = base64.b64decode(''.join(before.split(',', 1)[1].split()), validate=True)
            target = media / Path(after).name
            if not target.is_file() or target.read_bytes() != raw:
                raise ValueError('迁移媒体与原始字节不一致')
            references += 1
            return
        if isinstance(before, dict) and isinstance(after, dict) and before.keys() == after.keys():
            for key in before:
                equivalent(before[key], after[key])
            return
        if isinstance(before, list) and isinstance(after, list) and len(before) == len(after):
            for a, b in zip(before, after):
                equivalent(a, b)
            return
        raise ValueError('迁移改变了非图片字段')
    db = CanvasDatabase(path)
    checked = 0
    with sqlite3.connect(original_path.as_uri()+'?mode=ro', uri=True) as original, db.connect() as current:
        original.row_factory = sqlite3.Row
        for table, json_columns in (('tasks', {'payload_json'}), ('generation_history', {'payload_json'}),
                                    ('work_items', {'references_json'}), ('canvases', {'payload_json'})):
            for row in original.execute(f'SELECT * FROM {table}'):
                after = current.execute(f'SELECT * FROM {table} WHERE id=?', (row['id'],)).fetchone()
                if after is None:
                    raise ValueError('迁移丢失业务行')
                for column in row.keys():
                    a, b = row[column], after[column]
                    if column in json_columns:
                        a = json.loads(a)
                        b = db.get_canvas(row['id']) if table == 'canvases' else json.loads(b)
                    equivalent(a, b)
                checked += 1
    return {'checked_rows': checked, 'byte_verified_references': references}


def migrate_database(path, vacuum=False, compact_only=False):
    started = time.perf_counter()
    with sqlite3.connect(path) as c:
        before = business_counts(c)
        assert c.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    old_size = path.stat().st_size
    db = CanvasDatabase(path)
    db.initialize()
    result = {'rows_changed':0,'batches':0} if compact_only else db.migrate_inline_images()
    logs = 0 if compact_only else db.migrate_canvas_logs()
    media = path.parent.parent / 'media/input/persisted-inline'
    files = []
    if media.exists():
        for item in media.iterdir():
            if item.is_file() and not item.is_symlink():
                digest = hashlib.sha256(item.read_bytes()).hexdigest()
                if item.stem != digest:
                    raise ValueError(f'内容摘要不一致: {item.name}')
                files.append({'name': item.name, 'bytes': item.stat().st_size, 'sha256': digest})
    with db.connect() as c:
        if business_counts(c) != before:
            raise ValueError('迁移前后业务行数不一致')
        if c.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
            raise ValueError('迁移后数据库完整性检查失败')
        if c.execute("SELECT 1 FROM sqlite_master WHERE name='work_items_fts'").fetchone():
            if c.execute('SELECT COUNT(*) FROM work_items_fts').fetchone()[0] != before.get('work_items', 0):
                raise ValueError('作品与FTS行数不一致')
        c.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchall()
        if vacuum:
            required = max(old_size * 2, 64 * 1024 * 1024)
            if shutil.disk_usage(path.parent).free < required:
                raise RuntimeError(f'VACUUM空间不足，需要至少{required}字节')
            for table in ('work_items_fts','work_list_fts'):
                if c.execute('SELECT 1 FROM sqlite_master WHERE name=?',(table,)).fetchone():
                    c.execute(f"INSERT INTO {table}({table}) VALUES('optimize')")
            c.execute('VACUUM')
            c.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchall()
    db.close_connections()
    return {'database': str(path), 'before_bytes': old_size, 'after_bytes': path.stat().st_size,
            **result, 'canvases_split': logs, 'counts': before, 'media': files,
            'elapsed_ms': round((time.perf_counter() - started) * 1000), 'integrity': 'ok'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data-root', type=Path, required=True)
    parser.add_argument('--report', type=Path, required=True)
    parser.add_argument('--vacuum', action='store_true')
    parser.add_argument('--compact-only',action='store_true',help='仅核对、合并FTS并VACUUM，不再次迁移图片或日志')
    parser.add_argument('--verify-against', type=Path, help='完整备份的数据根目录，逐行比对迁移语义')
    args = parser.parse_args()
    root = args.data_root.resolve(strict=True)
    paths = list((root / 'database').glob('*.db'))
    paths += list((root / 'accounts').glob('*/database/*.db'))
    records = []
    for path in paths:
        resolved = path.resolve(strict=True)
        if root not in resolved.parents or path.is_symlink() or path.parent.parent.is_junction():
            raise RuntimeError(f'数据库路径离开指定数据根目录: {path}')
        records.append(migrate_database(path, args.vacuum or args.compact_only, args.compact_only))
        if args.verify_against:
            records[-1]['verification'] = verify_against(path, (args.verify_against / path.relative_to(root)).resolve(strict=True))
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps({'data_root': str(root), 'databases': records}, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps({key: value for key, value in records[-1].items() if key not in {'media', 'counts'}}, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
