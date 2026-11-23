import copy
import importlib.util
import json
from pathlib import Path

import pytest
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from distribution.update_compatibility import assert_legacy_bridge

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('publish_modelscope', ROOT / 'tools/publish-modelscope-hot-update.py')
PUBLISH = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PUBLISH)


def bridge():
    return {'protocol_version': 3, 'version': '20261013230000', 'min_desktop_version': '2.0.0',
            'prune_roots': ['app/web', 'app/backend/canvas-backend'],
            'files': [{'path': path} for path in ('SHIYIN AI.exe', 'app/web/index.html',
                       'app/backend/canvas-backend/canvas-backend.exe')]}


@pytest.mark.parametrize('missing', ['SHIYIN AI.exe', 'app/web/index.html',
                                   'app/backend/canvas-backend/canvas-backend.exe'])
def test_bridge_rejects_incomplete_application(missing):
    manifest = bridge()
    manifest['files'] = [item for item in manifest['files'] if item['path'] != missing]
    with pytest.raises(ValueError, match='完整'):
        assert_legacy_bridge(manifest)


def test_bridge_rejects_user_data():
    manifest = bridge()
    manifest['files'].append({'path': 'data/config/app.json'})
    with pytest.raises(ValueError, match='用户数据'):
        assert_legacy_bridge(manifest)


def test_future_frontend_release_preserves_signed_legacy_bridge_and_latest_target():
    key = Ed25519PrivateKey.generate()
    legacy = PUBLISH.public_catalog(bridge(), key)
    latest = {'protocol_version': 3, 'version': '20261014090000', 'min_desktop_version': '2.0.7',
              'files': [{'path': 'app/web/index.html'}]}
    catalog = PUBLISH.public_catalog(latest, key, legacy)
    key.public_key().verify(bytes.fromhex(catalog['signature']), catalog['payload'].encode())
    key.public_key().verify(bytes.fromhex(catalog['plan_signature']), catalog['plan_payload'].encode())
    assert json.loads(catalog['payload']) == bridge()
    assert json.loads(catalog['plan_payload'])['target_version'] == latest['version']
    assert json.loads(PUBLISH.signed_envelope(latest, key, latest['version'])['payload']) == latest
    tampered = copy.deepcopy(legacy)
    tampered['payload'] = tampered['payload'].replace('2.0.0', '1.0.0')
    with pytest.raises(InvalidSignature):
        PUBLISH.public_catalog(latest, key, tampered)


def test_publication_cannot_remove_legacy_route_or_roll_back():
    key = Ed25519PrivateKey.generate()
    latest = {'version': '20261014090000', 'min_desktop_version': '2.0.7', 'files': []}
    with pytest.raises(ValueError, match='缺少'):
        PUBLISH.public_catalog(latest, key)
    legacy = PUBLISH.public_catalog(bridge(), key)
    latest['version'] = '20261013090000'
    with pytest.raises(ValueError, match='回退'):
        PUBLISH.public_catalog(latest, key, legacy)
