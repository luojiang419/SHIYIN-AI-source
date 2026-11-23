"""隔离演示复用正式画布资源，仅额外显示隔离数据说明。"""
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]

def canvas_js():
    return (ROOT / 'static/js/canvas.js').read_text(encoding='utf-8')

def canvas_html():
    source = (ROOT / 'static/canvas.html').read_text(encoding='utf-8')
    source = source.replace('</head>', '<link rel="stylesheet" href="/relight-lab/node.css"></head>')
    return source.replace('</body>', '<script defer src="/relight-lab/demo.js"></script></body>')
