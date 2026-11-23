"""可回退地更新磁盘后端，保留旧归档前缀供当前进程继续导入；不关闭或重启软件。"""
import argparse
from datetime import datetime
from zoneinfo import ZoneInfo
import hashlib
import json
from pathlib import Path

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('candidate',type=Path)
parser.add_argument('--installed',type=Path,default=Path('D:/Program Files/SHIYIN AI'))
parser.add_argument('--report',type=Path,required=True)
parser.add_argument('--apply',action='store_true')
args=parser.parse_args()
installed=args.installed.resolve()
target=installed/'app/backend/canvas-backend/canvas-backend.exe'
before=target.read_bytes();after=args.candidate.read_bytes()
assert target.resolve().is_relative_to(installed)
assert after.startswith(before), '候选文件未保留当前安装前缀，拒绝热替换'
report={'installed':False,'restart_required':True,'running_archive_prefix_preserved':True,
        'before_sha256':hashlib.sha256(before).hexdigest(),'after_sha256':hashlib.sha256(after).hexdigest(),'backup':''}
if args.apply and before!=after:
    backup=installed/'data/hotfix-backups'/(datetime.now(ZoneInfo('Asia/Shanghai')).strftime('%Y%m%d-%H%M%S')+'-pose-gallery-offline')
    backup.mkdir(parents=True)
    saved=backup/'canvas-backend.exe'
    assert saved.resolve().is_relative_to(installed)
    temporary=target.with_name('canvas-backend.gallery-sync.next')
    temporary.write_bytes(after)
    assert hashlib.sha256(temporary.read_bytes()).hexdigest()==report['after_sha256']
    target.rename(saved)
    try:temporary.replace(target)
    except Exception:
        saved.replace(target)
        raise
    report.update(installed=True,backup=str(backup))
    (backup/'manifest.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
args.report.parent.mkdir(parents=True,exist_ok=True)
args.report.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(report,ensure_ascii=False))
