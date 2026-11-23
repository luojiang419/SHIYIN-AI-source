"""隔离演示的本地生成替身；不读取凭据、不访问网络。"""
from PIL import Image, ImageEnhance
from io import BytesIO
import base64
import time


class DemoFailure(ValueError):
    pass


def generate_image(data):
    regions = data['regions']
    if not 1 <= len(regions) <= 6 or any(not 0 <= r['references'] <= 6 for r in regions) or sum(r['references'] for r in regions) > 6:
        raise ValueError('每请求最多六框、六张替换参考')
    started = time.time()
    time.sleep(0.9 + (5 - int(data['group'])) % 4 * 0.45)
    if data.get('fail'):
        raise DemoFailure('演示故障：此组失败，其他组继续完成')
    raw = base64.b64decode(data['source'].split(',', 1)[1], validate=True)
    original = Image.open(BytesIO(raw)).convert('RGBA')
    if original.width * original.height > 16_000_000:
        raise ValueError('演示限 1600 万像素')
    candidate = original.copy()
    for r in regions:
        x,y,w,h = map(int, r['box'])
        if min(x,y) < 0 or min(w,h) < 1 or x+w > original.width or y+h > original.height:
            raise ValueError('标定框超出原图')
        crop = original.crop((x,y,x+w,y+h))
        effect = r.get('effect', 'sage')
        color = {'sage': (163,190,141,95), 'rose': (223,145,150,100), 'blue': (97,152,211,115)}.get(effect)
        if effect == 'mono':
            crop = ImageEnhance.Color(crop).enhance(0)
        elif color:
            crop = Image.alpha_composite(crop, Image.new('RGBA', crop.size, color))
        candidate.paste(crop, (x,y))
    out = BytesIO()
    candidate.save(out, format='PNG')
    return {'image':'data:image/png;base64,'+base64.b64encode(out.getvalue()).decode(),
            'started':started,'finished':time.time(),'group':data['group'],'local_demo':True}
