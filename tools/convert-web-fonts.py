"""将全部TTF字形无损转WOFF2，验证字形/排版表并更新CSS内容版本键。"""
import hashlib
import json
import re
from pathlib import Path
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parents[1]
directory = ROOT / 'static/vendor/fonts'
records = []
for path in sorted(directory.glob('*.ttf')):
    target = path.with_suffix('.woff2')
    with TTFont(path, recalcBBoxes=False, recalcTimestamp=False) as original:
        original.flavor = 'woff2'
        original.save(target, reorderTables=False)
    with TTFont(path) as original, TTFont(target) as converted:
        if original.getGlyphOrder() != converted.getGlyphOrder() or original.getBestCmap() != converted.getBestCmap():
            raise ValueError(f'{path.name}字形或字符映射发生变化')
        if original['hmtx'].metrics != converted['hmtx'].metrics:
            raise ValueError(f'{path.name}字距发生变化')
        for tag in original.keys():
            if tag not in {'GlyphOrder','head','loca','glyf'} and original.getTableData(tag) != converted.getTableData(tag):
                raise ValueError(f'{path.name}排版表发生变化: {tag}')
        for name in original.getGlyphOrder():
            first, second = original['glyf'][name], converted['glyf'][name]
            a, b = first.getCoordinates(original['glyf']), second.getCoordinates(converted['glyf'])
            if a != b or getattr(first,'program',None) != getattr(second,'program',None):
                raise ValueError(f'{path.name}轮廓或hint发生变化: {name}')
        records.append({'file':path.name,'ttf_bytes':path.stat().st_size,'woff2_bytes':target.stat().st_size,
                        'glyphs':len(original.getGlyphOrder()),'sha256':hashlib.sha256(target.read_bytes()).hexdigest()})
css_path = ROOT / 'static/vendor/css/fonts.css'
css = css_path.read_text(encoding='utf-8')
for record in records:
    stem = Path(record['file']).stem
    css = re.sub(r"url\('/static/vendor/fonts/"+re.escape(stem)+r"\.(?:ttf|woff2)(?:\?[^']*)?'\) format\('(?:truetype|woff2)'\)",
                 f"url('/static/vendor/fonts/{stem}.woff2?v={record['sha256'][:12]}') format('woff2')",css)
css_path.write_text(css,encoding='utf-8')
print(json.dumps({'fonts':records,'ttf_bytes':sum(r['ttf_bytes'] for r in records),
                  'woff2_bytes':sum(r['woff2_bytes'] for r in records)},ensure_ascii=False))
