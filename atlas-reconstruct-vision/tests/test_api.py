import io
import json
import shutil
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from atlas import api
from atlas.scene import load_scene

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture
def client(tmp_path, monkeypatch):
    template = tmp_path / 'template'
    shutil.copytree(ROOT / 'templates/collage-03', template)
    outputs = tmp_path / 'outputs'
    uploads = outputs / 'uploads'
    uploads.mkdir(parents=True)
    monkeypatch.setattr(api, 'SCENE_PATH', template / 'scene.json')
    monkeypatch.setattr(api, 'OUTPUTS', outputs)
    monkeypatch.setattr(api, 'UPLOADS', uploads)
    return TestClient(api.app)


def png(color, size=(40, 40)):
    data = io.BytesIO()
    Image.new('RGB', size, color).save(data, format='PNG')
    return data.getvalue()


def batch(client, pairs):
    return client.post('/api/render-batch', files=[('candidates', (f'{slot}.png', data, 'image/png')) for slot, data in pairs], data={'slot_ids': [slot for slot, _ in pairs]})


def sync_payload(client):
    return {'slots': [dict(id=s['slot_id'][5:], key=s['element_id'], name=s['name'], x=s['bbox'][0], y=s['bbox'][1], w=s['bbox'][2], h=s['bbox'][3], anchor=s['anchor'], z=s['z_index'], fit=s['fit']) for s in client.get('/api/template').json()['slots']]}


def test_batch_retains_both_replacements_and_aggregate_qa(client):
    pairs = [('SLOT_07', png('red')), ('SLOT_09', png('blue'))]
    first = batch(client, pairs)
    assert first.status_code == 200, first.text
    result = first.json()
    out = Image.open(api.OUTPUTS / Path(result['output_url']).name)
    assert out.size == (770, 884)
    assert out.getpixel((320, 790)) == (255, 0, 0)
    assert out.getpixel((650, 790)) == (0, 0, 255)
    base = Image.open(load_scene(api.SCENE_PATH).resolve('reference.png')).convert('RGB')
    actual_changed = int(np.any(np.asarray(base) != np.asarray(out), axis=2).sum())
    assert actual_changed == result['qa']['changed_pixels']
    assert result['qa']['changed_outside_mask'] == 0
    assert result['qa']['all_steps_outside_mask_zero']
    repeat = batch(client, pairs).json()
    assert repeat['qa']['output_sha256'] == result['qa']['output_sha256']
    assert result['qa']['changed_pixels'] > result['steps'][-1]['qa']['changed_pixels']


def test_batch_sorts_overlaps_by_z_not_upload_order(client):
    payload = sync_payload(client)
    payload['slots'][8].update(x=300, y=750, w=100, h=100, z=99)
    assert client.post('/api/template/sync', json=payload).status_code == 200
    result = batch(client, [('SLOT_09', png('blue')), ('SLOT_07', png('red'))]).json()
    assert [s['slot_id'] for s in result['steps']] == ['SLOT_07', 'SLOT_09']
    out = Image.open(api.OUTPUTS / Path(result['output_url']).name)
    assert out.getpixel((320, 790)) == (0, 0, 255)


def test_sync_noop_and_immutable_masks(client):
    payload = sync_payload(client)
    before = client.get('/api/template').json()
    old_mask = load_scene(api.SCENE_PATH).resolve(before['slots'][6]['mask_path'])
    old_bytes = old_mask.read_bytes()
    same = client.post('/api/template/sync', json=payload)
    assert same.status_code == 200
    assert same.json()['version'] == before['version']
    payload['slots'][6]['x'] += 1
    saved = client.post('/api/template/sync', json=payload)
    assert saved.status_code == 200, saved.text
    assert saved.json()['version'] == before['version'] + 1
    assert old_mask.read_bytes() == old_bytes
    snapshot = api.SCENE_PATH.parent / 'versions' / f"scene-v{saved.json()['version']:04d}.json"
    assert load_scene(snapshot).scene.version == saved.json()['version']


@pytest.mark.parametrize('payload', [{}, {'slots':[{}]}, {'slots':[{'id':'01','x':900,'y':0,'w':50,'h':50}]}])
def test_invalid_sync_is_400_without_modifying_template(client, payload):
    before = api.SCENE_PATH.read_bytes()
    assert client.post('/api/template/sync', json=payload).status_code == 400
    assert api.SCENE_PATH.read_bytes() == before


@pytest.mark.parametrize('pairs', [[('SLOT_99', png('red'))], [('SLOT_07', b'not an image')], [('SLOT_07', png('red')), ('SLOT_07', png('blue'))]])
def test_bad_batch_is_400(client, pairs):
    assert batch(client, pairs).status_code == 400


def test_single_bad_image_is_400(client):
    response = client.post('/api/render', files={'candidate':('bad.png', b'not image', 'image/png')})
    assert response.status_code == 400
