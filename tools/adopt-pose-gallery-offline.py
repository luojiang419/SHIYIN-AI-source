"""将已安装图库保存为独立的持久文件入口；优先硬链接，不联网、不覆盖已有缓存。"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--baseline',type=Path,default=Path('D:/Program Files/SHIYIN AI/app/web/assets/pose-gallery/library'))
parser.add_argument('--target',type=Path,default=Path('D:/Program Files/SHIYIN AI/data/reference-gallery/ai-pose-gallery/files'))
args=parser.parse_args()
baseline,target=args.baseline.resolve(),args.target.resolve()
manifest=json.loads((baseline/'manifest.json').read_text(encoding='utf-8'))
linked=copied=existing=0
for row in manifest['files']:
    relative=Path(row['path'])
    assert not relative.is_absolute() and '..' not in relative.parts
    source=(baseline/relative).resolve();destination=(target/relative).resolve()
    assert source.is_relative_to(baseline) and destination.is_relative_to(target)
    if destination.exists():existing+=1;continue
    assert source.is_file() and hashlib.sha256(source.read_bytes()).hexdigest()==row['sha256']
    destination.parent.mkdir(parents=True,exist_ok=True)
    try:os.link(source,destination);linked+=1
    except OSError:
        temporary=destination.with_name(destination.name+'.adopt-tmp')
        shutil.copy2(source,temporary);temporary.replace(destination);copied+=1
print(json.dumps({'linked':linked,'copied':copied,'existing':existing,'network_downloads':0,'target':str(target)},ensure_ascii=False))
