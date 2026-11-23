from pathlib import Path
import asyncio
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
from PIL import Image
import pytest

from canvas_core.pose_replicate_color import match_reference_denim_color, requests_recolor


def fabric_photo(path, color, seed):
    rng = np.random.default_rng(seed)
    image = np.full((800, 640, 3), 248, dtype='uint8')
    image[20:180, 100:540] = (185, 132, 105)
    noise = rng.normal(0, 8, (540, 480, 1))
    image[200:740, 80:560] = np.clip(np.array(color) + noise, 0, 255).astype('uint8')
    Image.fromarray(image).save(path)
    return image


def test_color_match_preserves_non_garment_and_verifies_three_regions(tmp_path):
    source = tmp_path/'raw.png'; reference = tmp_path/'reference.png'; output = tmp_path/'matched.png'
    original = fabric_photo(source, (45, 75, 130), 1)
    fabric_photo(reference, (40, 52, 84), 2)
    audit = match_reference_denim_color(source, reference, output)
    assert audit['status'] == 'applied' and audit['color_distribution_passed']
    assert len(audit['three_region_checks']) == 3
    result = np.array(Image.open(output))
    assert np.array_equal(original[:180], result[:180])
    assert np.array_equal(original[:, :75], result[:, :75])
    assert np.std(result[300:500, 200:400, 0]) > 4
    assert source.read_bytes() != output.read_bytes()
    assert np.array_equal(np.array(Image.open(source)), original)


def test_no_reliable_fabric_leaves_original_and_creates_no_output(tmp_path):
    reference = tmp_path/'ref.png'; source = tmp_path/'raw.png'; output = tmp_path/'out.png'
    fabric_photo(source, (45, 75, 130), 1)
    Image.new('RGB', (640, 800), 'white').save(reference)
    assert match_reference_denim_color(source, reference, output)['status'] == 'skipped'
    assert not output.exists()


def test_control_mismatch_does_not_recolor_background(tmp_path):
    reference = tmp_path/'ref.png'; source = tmp_path/'raw.png'; output = tmp_path/'out.png'; control = tmp_path/'depth.png'
    fabric_photo(source, (45, 75, 130), 1); fabric_photo(reference, (40, 52, 84), 2)
    Image.new('L', (640, 800), 0).save(control)
    assert match_reference_denim_color(source, reference, output, control)['reason'] == 'control_foreground_mismatch'
    assert not output.exists()


@pytest.mark.parametrize('text,expected', [('严格保证服装参考的色彩完全一致', False), ('不要改色', False), ('颜色改为红色', True), ('把裤子换成黑色', True)])
def test_explicit_user_recolor_is_respected(text, expected):
    assert requests_recolor(text) is expected


def test_runtime_returns_independent_corrected_output_and_preserves_raw(tmp_path):
    import main
    source = tmp_path/'raw.png'; reference = tmp_path/'reference.png'
    fabric_photo(source, (45, 75, 130), 1); fabric_photo(reference, (40, 52, 84), 2)
    payload = SimpleNamespace(operation='pose_replicate', prompt_context={'prompt_source':'fixed-template'},
                              reference_images=[SimpleNamespace(role='target_image', url='/reference.png')])
    batch = {'images':['/raw.png'], 'image_items':[{'url':'/raw.png'}]}
    mapping = {'/raw.png':str(source), '/reference.png':str(reference)}
    with patch.object(main, 'OUTPUT_OUTPUT_DIR', str(tmp_path)), patch.object(main, 'output_file_from_url', side_effect=mapping.get), \
         patch.object(main, 'media_url_from_path', side_effect=lambda name:'/matched/'+Path(name).name), \
         patch.object(main, 'image_output_meta', side_effect=lambda url:{'url':url}):
        result = asyncio.run(main.apply_pose_fabric_enhancement(payload, batch))
    assert result['images'][0].startswith('/matched/garment_color_')
    assert result['original_images'] == ['/raw.png']
    assert result['garment_color_fidelity'][0]['color_distribution_passed'] is True
    assert source.exists() and source.name == 'raw.png'


def test_runtime_custom_template_keeps_literal_color_behavior():
    import main
    payload = SimpleNamespace(operation='pose_replicate', prompt_context={'prompt_source':'custom-template'})
    batch = {'images':['/raw.png']}
    assert asyncio.run(main.apply_pose_fabric_enhancement(payload, batch)) is batch
