import numpy as np
from PIL import Image, ImageDraw

from canvas_core.pose_replicate_alignment import align_denim_reference


def test_alignment_uses_garment_pixels_and_preserves_skin_and_background(tmp_path):
    target = Image.new('RGB', (400, 600), '#d8ad92')
    draw = ImageDraw.Draw(target)
    draw.rectangle((0, 0, 60, 599), fill='#2359ac')  # 背景蓝物体不属于人物。
    draw.rectangle((100, 230, 300, 430), fill='#194c9c')
    source = Image.new('RGB', (400, 600), '#ddd')
    draw = ImageDraw.Draw(source)
    draw.rectangle((95, 205, 305, 415), fill='#245dba')
    draw.ellipse((255, 218, 266, 229), fill='white')
    draw.ellipse((280, 218, 291, 229), fill='white')
    depth = Image.new('L', (400, 600))
    ImageDraw.Draw(depth).rectangle((80, 30, 320, 560), fill=220)
    for name, image in [('target', target), ('source', source), ('depth', depth)]:
        image.save(tmp_path/f'{name}.png')
    result = align_denim_reference(tmp_path/'target.png', tmp_path/'source.png', tmp_path/'depth.png', tmp_path/'out.png')
    assert result['status'] == 'applied'
    before, after = np.array(target), np.array(Image.open(tmp_path/'out.png'))
    outside = np.ones(before.shape[:2], bool)
    outside[230:431, 100:301] = False
    assert np.array_equal(before[outside], after[outside])
    assert not np.array_equal(before[250:400, 110:290], after[250:400, 110:290])
    # 两枚真实商品扣件仍是分离的两块白色区域。
    import cv2
    count, _ = cv2.connectedComponents((np.min(after[230:270, 200:301], axis=2)>240).astype('uint8'))
    assert count-1 == 2
    from concurrent.futures import ThreadPoolExecutor
    def run(_):
        return align_denim_reference(tmp_path/'target.png', tmp_path/'source.png', tmp_path/'depth.png', tmp_path/'concurrent.png')
    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes=list(pool.map(run, range(2)))
    assert all(item['status']=='applied' for item in outcomes)
    assert sum(item['cache_hit'] for item in outcomes)==1
    assert np.array_equal(np.array(Image.open(tmp_path/'concurrent.png')),after)


def test_alignment_skips_nonisolated_depth_without_writing_output(tmp_path):
    image = Image.new('RGB', (300, 400), '#245dba')
    image.save(tmp_path/'source.png')
    Image.new('L', (300, 400), 200).save(tmp_path/'depth.png')
    result = align_denim_reference(tmp_path/'source.png', tmp_path/'source.png', tmp_path/'depth.png', tmp_path/'out.png')
    assert result == {'status':'skipped', 'reason':'person_depth_not_isolated'}
    assert not (tmp_path/'out.png').exists()
