"""独立技能的更新事务、任务恢复与渲染因果验证；不调用收费接口。"""
from __future__ import annotations

import argparse
import base64
import hashlib
import io
import json
from pathlib import Path
import sys
import zipfile

import numpy as np
from PIL import Image
import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

SCRIPTS = Path(__file__).resolve().parents[1] / 'skills/creative-video/scripts'
sys.path.insert(0, str(SCRIPTS))
import common
import creative_video as cli
import updater
import shiyin_client
from render import SandRenderer, WhiteboardRenderer, SandTimeline


@pytest.fixture(autouse=True)
def external_state(tmp_path, monkeypatch):
    monkeypatch.setenv('CREATIVE_VIDEO_STATE_DIR', str(tmp_path / 'state'))


def make_release(tmp_path, version='1.1.0'):
    key = Ed25519PrivateKey.generate()
    public = key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw).hex()
    root = tmp_path / 'creative-video'
    root.mkdir()
    common.write_json(root / 'version.json', {'version': '1.0.0', 'update_public_key': public, 'manifest_url': 'https://modelscope.cn/latest'})
    (root / 'SKILL.md').write_text('---\nname: creative-video\n---\n旧版', encoding='utf-8')
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w') as z:
        z.writestr('creative-video/version.json', json.dumps({'version': version, 'update_public_key': public}))
        z.writestr('creative-video/SKILL.md', '---\nname: creative-video\n---\n新版')
        z.writestr('creative-video/scripts/run.py', 'print("new")')
    content = buffer.getvalue()
    payload = {'skill': 'creative-video', 'version': version, 'size': len(content), 'sha256': hashlib.sha256(content).hexdigest(),
               'download_url': 'https://modelscope.cn/api/v1/models/jiangjiang419/creative-video-skill/repo?FilePath=release.zip', 'changes': ['测试新版']}
    envelope = {'payload': payload, 'signature': base64.b64encode(key.sign(updater.canonical(payload))).decode()}
    return root, public, content, envelope


def network(monkeypatch, envelope, content):
    class Response:
        def __init__(self, data, raw=False):
            self.content = data if raw else json.dumps(data).encode()
        def json(self): return json.loads(self.content)
        def raise_for_status(self): pass
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def iter_content(self, size): yield self.content
    monkeypatch.setattr(updater.requests, 'get', lambda url, **kw: Response(content, True) if kw.get('stream') else Response(envelope))


def test_signed_update_and_rollback_preserve_old_version(tmp_path, monkeypatch):
    root, public, data, envelope = make_release(tmp_path)
    network(monkeypatch, envelope, data)
    result = updater.apply_update(root)
    assert result['status'] == 'updated'
    assert common.read_json(root / 'version.json')['version'] == '1.1.0'
    assert '旧版' in (Path(result['backup']) / 'SKILL.md').read_text(encoding='utf-8')
    assert updater.rollback(root)['version'] == '1.0.0'


def test_tampered_download_never_replaces_installed_skill(tmp_path, monkeypatch):
    root, public, data, envelope = make_release(tmp_path)
    network(monkeypatch, envelope, data[:-1] + b'X')
    with pytest.raises(ValueError, match='SHA-256'):
        updater.apply_update(root)
    assert common.read_json(root / 'version.json')['version'] == '1.0.0'
    assert '旧版' in (root / 'SKILL.md').read_text(encoding='utf-8')


def test_manifest_wrong_signature_is_nonblocking(tmp_path, monkeypatch):
    root, public, data, envelope = make_release(tmp_path)
    envelope['payload']['version'] = '9.0.0'
    network(monkeypatch, envelope, data)
    assert updater.check_update(True, root)['status'] == 'unavailable'
    assert updater.apply_update(root)['status'] == 'unavailable'


def test_same_version_does_not_replace_files(tmp_path, monkeypatch):
    root, public, data, envelope = make_release(tmp_path, '1.0.0')
    network(monkeypatch, envelope, data)
    assert updater.apply_update(root)['status'] == 'up_to_date'
    assert '旧版' in (root / 'SKILL.md').read_text(encoding='utf-8')


def test_update_is_blocked_while_generation_lock_is_held(tmp_path):
    root, *_ = make_release(tmp_path)
    with common.operation_lock(root):
        with pytest.raises(RuntimeError, match='正在执行'):
            updater.apply_update(root)


@pytest.mark.parametrize('name', ['../outside.txt', '/outside.txt', 'creative-video/../../outside.txt', 'creative-video/..\\outside.txt', 'creative-video/C:evil'])
def test_archive_paths_cannot_escape(tmp_path, name):
    archive = tmp_path / 'bad.zip'
    with zipfile.ZipFile(archive, 'w') as z:
        z.writestr(name, 'bad')
    stage = tmp_path / 'stage'
    stage.mkdir()
    with pytest.raises(ValueError, match='不安全路径'):
        updater.extract_verified(archive, stage, '1.0.0', '00' * 32)
    assert not (tmp_path / 'outside.txt').exists()


def test_archive_rejects_symlink(tmp_path):
    archive = tmp_path / 'bad.zip'
    info = zipfile.ZipInfo('creative-video/link')
    info.create_system = 3
    info.external_attr = 0o120777 << 16
    with zipfile.ZipFile(archive, 'w') as z:
        z.writestr(info, '/outside')
    with pytest.raises(ValueError, match='符号链接'):
        updater.extract_verified(archive, tmp_path / 'stage', '1.0.0', '00' * 32)


@pytest.mark.parametrize('url', ['http://192.168.1.1:3000', 'https://example.com', 'file:///x', 'http://user:password@127.0.0.1:3000'])
def test_desktop_credentials_never_target_nonlocal_url(url):
    with pytest.raises(ValueError):
        shiyin_client.loopback_url(url)


def test_sand_particles_require_release_and_leave_empty_table():
    target = np.full((180, 320, 3), 225, np.uint8)
    target[45:140, 110:210] = 45
    renderer = SandRenderer(target, seed=41)
    blank = renderer.background
    assert np.array_equal(renderer.frame(.8, show_hands=False, emit=False), blank)
    assert np.array_equal(renderer.frame(.01, show_hands=False), blank)
    assert np.count_nonzero(renderer.frame(.8, show_hands=False) != blank) > 1500
    assert np.array_equal(renderer.frame(.99, show_hands=False), blank)
    # 指划后的移沙在手离开后持续存在，不能只是叠加手图。
    assert np.any(renderer.finger_push != 0)
    assert not np.array_equal(renderer.frame(.58, False), renderer.frame(.79, False))


def test_whiteboard_draws_then_restores_empty_paper():
    target = np.full((180, 320, 3), [215, 235, 245], np.uint8)
    target[40:140, 100:220] = [70, 90, 130]
    renderer = WhiteboardRenderer(target)
    assert np.array_equal(renderer.frame(0, False), renderer.paper)
    assert np.count_nonzero(renderer.frame(.8, False) != renderer.paper) > 2000
    assert np.array_equal(renderer.frame(1, False), renderer.paper)


def test_review_hash_changes_for_image_and_user_parameters_only(tmp_path):
    image = tmp_path / 'image.png'
    Image.new('RGB', (32, 32), 'red').save(image)
    plan = {'style': 'sand', 'shots': [{'id': 's1', 'image': 'image.png', 'narration': '你好', 'duration': 5}]}
    initial = cli.creative_hash(plan, tmp_path)
    plan['shots'][0]['voice_metadata'] = {'duration': 3}
    assert cli.creative_hash(plan, tmp_path) == initial
    Image.new('RGB', (32, 32), 'blue').save(image)
    assert cli.creative_hash(plan, tmp_path) != initial


def image_args(project, **kwargs):
    defaults = dict(project=str(project), shot=None, regenerate=False, retry_failed=False, retry_unknown=False,
                    backend='shiyin', shiyin_root='', start_app=False, provider='', model='', api_base='', timeout=5)
    return argparse.Namespace(**(defaults | kwargs))


def test_saved_image_task_resumes_query_without_resubmission(tmp_path, monkeypatch):
    common.write_json(tmp_path / 'project.json', {'style': 'sand', 'width': 320, 'height': 180,
                     'shots': [{'id': 's1', 'prompt': 'a leaf', 'references': [], 'image_job': {'task_id': 'canvas_img_saved', 'status': 'queued'}}]})
    class Client:
        def __init__(self, *a, **kw): pass
        def submit(self, *a, **kw): raise AssertionError('must not resubmit')
        def poll(self, task):
            assert task == 'canvas_img_saved'
            return {'status': 'succeeded', 'result': {'images': ['data:image/png;base64,ignored']}}
        def download(self, url, target): Image.new('RGB', (32, 32), 'green').save(target)
    monkeypatch.setattr(shiyin_client, 'ShiyinClient', Client)
    assert cli.generate_images(image_args(tmp_path))['status'] == 'assets_ready'
    assert (tmp_path / 'assets/s1.png').is_file()


def test_unknown_submission_is_not_repeated(tmp_path, monkeypatch):
    common.write_json(tmp_path / 'project.json', {'style': 'sand', 'width': 320, 'height': 180,
                     'shots': [{'id': 's1', 'prompt': 'a leaf', 'image_job': {'status': 'unknown'}}]})
    monkeypatch.setattr(shiyin_client, 'ShiyinClient', lambda *a, **kw: pytest.fail('must not connect before resolving unknown submission'))
    with pytest.raises(ValueError, match='状态未知'):
        cli.generate_images(image_args(tmp_path))


def test_regenerating_imported_image_preserves_original(tmp_path, monkeypatch):
    original = tmp_path / 'original.png'
    Image.new('RGB', (32, 32), 'red').save(original)
    before = original.read_bytes()
    common.write_json(tmp_path / 'project.json', {'style': 'sand', 'width': 320, 'height': 180,
                     'shots': [{'id': 's1', 'image': 'original.png', 'prompt': 'a leaf', 'references': []}]})
    monkeypatch.setattr(shiyin_client, 'direct_image', lambda prompt, target, *a: Image.new('RGB', (32, 32), 'blue').save(target))
    cli.generate_images(image_args(tmp_path, backend='direct', regenerate=True))
    assert original.read_bytes() == before
    current = common.read_json(tmp_path / 'project.json')['shots'][0]['image']
    assert current != 'original.png'
    assert (tmp_path / current).is_file()


def test_reference_roles_are_sent_without_requesting_provider_secrets(tmp_path):
    path = tmp_path / 'product.png'
    Image.new('RGB', (12, 12), 'red').save(path)
    client = shiyin_client.ShiyinClient.__new__(shiyin_client.ShiyinClient)
    seen = []
    class Reply:
        def json(self): return {'task_id': 'canvas_img_role'}
    def request(method, endpoint, **kwargs):
        seen.append((method, endpoint, kwargs['json']))
        return Reply()
    client.request = request
    client.submit('保留产品', [{'path': path, 'role': 'product', 'instruction': '只保留衣服'}], '640x360')
    assert len(seen) == 1 and seen[0][1] == '/api/canvas-image-tasks'
    reference = seen[0][2]['reference_images'][0]
    assert reference['role'] == 'product' and reference['locked'] is True
    assert reference['instruction'] == '只保留衣服'
    assert 'api_key' not in seen[0][2]


def test_changing_reference_role_invalidates_approval(tmp_path):
    Image.new('RGB', (12, 12), 'red').save(tmp_path / 'ref.png')
    plan = {'shots': [{'id': 's1', 'references': [{'path': 'ref.png', 'role': 'style'}]}]}
    before = cli.creative_hash(plan, tmp_path)
    plan['shots'][0]['references'][0]['role'] = 'product'
    assert cli.creative_hash(plan, tmp_path) != before


def test_overlap_has_no_empty_frame_and_preserves_global_timing(tmp_path):
    paths = []
    for index, x in enumerate([100, 180, 140]):
        image = Image.new('RGB', (320, 180), '#e2d2ad')
        pixels = np.array(image)
        pixels[30:150, x-45:x+45] = [55, 65, 80]
        path = tmp_path / f'scene-{index}.png'
        Image.fromarray(pixels).save(path)
        paths.append(path)
    timeline = SandTimeline(paths, [5, 5, 5], 320, 180, 1.6)
    assert timeline.starts.tolist() == [0, 5, 10]
    for boundary in [5, 10]:
        overlapping = 0
        for t in np.arange(boundary - 1.4, boundary + .25, 1/24):
            layers = timeline.layers(float(t))
            visible = 0
            for layer in layers:
                renderer = timeline.renderer(layer['scene'])
                frame = renderer.frame(layer['progress'], False, wind_progress=layer['wind'])
                if layer['opacity'] > .01 and np.count_nonzero(frame != renderer.background) > 10:
                    visible += 1
            assert visible > 0, f'Unexpected empty table at {t}'
            overlapping += visible == 2
        assert overlapping >= 8
    assert len(timeline.cache) <= 3


@pytest.mark.parametrize('duration', [2., 5., 10., 60.])
def test_incoming_action_clock_never_rewinds(duration):
    timeline = SandTimeline([Path('a'), Path('b')], [duration, duration], 320, 180, 1.6)
    lead = timeline.leads[1]
    times = np.linspace(-lead, duration, 1000)
    clocks = np.array([timeline.action_time(1, float(t)) for t in times])
    assert np.all(np.diff(clocks) > 0)
    assert timeline.action_time(1, 0) == pytest.approx(lead)
    assert timeline.action_time(1, duration) == pytest.approx(duration)
