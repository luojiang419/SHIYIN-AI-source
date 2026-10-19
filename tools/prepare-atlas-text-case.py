"""把当前牛仔裤原图的真实 GRSAI 去字结果限制到顶部标题区域，保留原图其余像素。"""
import hashlib
import json
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / '输出/重构视界文本替换-当前牛仔裤-GRSAI-GPT25-20261019'


def main():
    report = json.loads((OUTPUT / 'generation.json').read_text(encoding='utf-8'))
    if report.get('status') != 'succeeded' or report.get('actual_provider_id') != 'grsai' or report.get('actual_model') != 'gpt-image-2.5':
        raise RuntimeError('缺少已确认的真实GRSAI结果')
    source = OUTPUT / 'original.png'
    if hashlib.sha256(source.read_bytes()).hexdigest() != report['source_sha256']:
        raise RuntimeError('原图与真实请求不一致，不采用该输出')
    original = Image.open(source).convert('RGB')
    raw = Image.open(OUTPUT / 'ai-erased.png').convert('RGB')
    model = raw.resize(original.size, Image.Resampling.LANCZOS)
    box = (30, 12, 740, 93)
    before = original.crop(box)
    patch = model.crop(box)
    old, new = before.load(), patch.load()
    # 只在标题与主模特头发交叉的小区域保留原有暖色头发/肤色；原蓝色标题仍被去除。
    for y in range(56 - box[1], before.height):
        for x in range(370 - box[0], 490 - box[0]):
            r, g, b = old[x, y]
            if r >= g * .98 and g >= b * .98:
                new[x, y] = old[x, y]
            else:
                r, g, b = new[x, y]
                if r > g * 1.05 and g > b * 1.05 and r < 210:
                    new[x, y] = model.getpixel((x + box[0], 46))
    edge = Image.new('L', before.size, 255)
    alpha = edge.load()
    for y in range(before.height):
        for x in range(before.width):
            distance = min(x, y, before.width - 1 - x, before.height - 1 - y)
            if distance < 2:
                alpha[x, y] = int(255 * distance / 2)
    patch = Image.composite(patch, before, edge)
    patch.save(OUTPUT / 'background-patch.png')
    restored = original.copy()
    restored.paste(patch, (box[0], box[1]))
    restored.save(OUTPUT / 'title-erased-composite.png')
    case = {'id': 'grsai-gpt25-jeans-20261019', 'name': '当前牛仔裤拼贴 · GRSAI真实去字案例',
            'provider': 'grsai', 'model': 'gpt-image-2.5', 'region': {'x': 30, 'y': 12, 'w': 710, 'h': 81},
            'original_text': 'Wide Leg Jeans Women', 'replacement_text': '自在阔腿牛仔裤', 'font': 'kaiti',
            'text_color': '#285f81', 'repair': 'ai', 'reuse_document_name': 'Collage-03',
            'generation_task_id': report['task_id'], 'source_size': list(original.size), 'returned_size': list(raw.size)}
    (OUTPUT / 'case.json').write_text(json.dumps(case, ensure_ascii=False, indent=2), encoding='utf-8')
    print('当前原图标题补底已保存；其余区域沿用原图。')


if __name__ == '__main__':
    main()
