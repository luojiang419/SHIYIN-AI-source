import json
import subprocess
import sys
import urllib.error
import urllib.request
import threading
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from distribution import launcher, service, startup
from distribution.service import Center, ExclusiveHTTPServer


@pytest.mark.parametrize('address', ['127.0.0.1', '0.0.0.0'])
def test_http_binding_does_not_wait_for_reverse_dns(monkeypatch, address):
    monkeypatch.setattr(service.socket, 'getfqdn',
        Mock(side_effect=AssertionError('HTTP binding must not resolve a hostname')))
    server = ExclusiveHTTPServer((address, 0), service.BaseHTTPRequestHandler)
    try:
        assert server.server_name == address
        assert server.server_port > 0
    finally:
        server.server_close()


def test_offline_address_detection_does_not_wait_for_dns(monkeypatch):
    probe = Mock()
    probe.__enter__ = Mock(return_value=probe)
    probe.__exit__ = Mock(return_value=False)
    probe.connect.side_effect = OSError('network not ready')
    monkeypatch.setattr(service.socket, 'socket', Mock(return_value=probe))
    monkeypatch.setattr(service.socket, 'gethostbyname',
        Mock(side_effect=AssertionError('startup must not wait for DNS')))
    assert service.local_ip() == '127.0.0.1'


def test_saved_address_does_not_require_network_detection(tmp_path, monkeypatch):
    service.atomic_json(tmp_path / 'settings.json', {'address': '192.168.0.24'})
    monkeypatch.setattr(service, 'local_ip',
        Mock(side_effect=AssertionError('saved address should be reused')))
    assert Center(tmp_path).config['address'] == '192.168.0.24'


@pytest.mark.parametrize('blocked_stage', ['constructor', 'register'])
@pytest.mark.parametrize('stop_while_pending', [False, True])
def test_slow_mdns_does_not_block_http_and_late_registration_is_closed(
        tmp_path, monkeypatch, blocked_stage, stop_while_pending):
    entered, release, registered, closed = (threading.Event() for _ in range(4))

    def block():
        entered.set()
        assert release.wait(10), 'test did not release simulated network initialization'

    class SlowZeroconf:
        def __init__(self):
            if blocked_stage == 'constructor':
                block()

        def register_service(self, info):
            if blocked_stage == 'register':
                block()
            registered.set()

        def close(self):
            closed.set()

    monkeypatch.setitem(sys.modules, 'zeroconf', SimpleNamespace(
        Zeroconf=SlowZeroconf, ServiceInfo=lambda *a, **kw: None))
    center = Center(tmp_path, port=0)
    admin = ExclusiveHTTPServer(('127.0.0.1', 0), center.handler(True))

    def run():
        # 与 main 相同的启动顺序：先启动分发，再响应管理请求。
        center.start()
        admin.serve_forever(poll_interval=.05)

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        assert entered.wait(2)
        request = urllib.request.Request(f'http://127.0.0.1:{admin.server_port}/api/health',
            headers={'Authorization': 'Bearer ' + center.token})
        with opener.open(request, timeout=2) as response:
            assert json.load(response) == {'ok': True}
        if stop_while_pending:
            center.stop()
            release.set()
            assert closed.wait(2)
            assert center.zeroconf is None
        else:
            release.set()
            assert registered.wait(2)
    finally:
        release.set()
        admin.shutdown()
        admin.server_close()
        thread.join(timeout=3)
        center.stop()
    assert closed.wait(2)
    assert not thread.is_alive()


def test_startup_detects_exited_child_without_waiting():
    request = Mock(side_effect=ConnectionRefusedError('refused'))
    process = Mock()
    process.poll.return_value = 7
    with pytest.raises(RuntimeError, match='代码 7.*service-startup.log'):
        launcher.wait_for_service(request, process)


def test_clean_duplicate_exit_waits_for_first_service(monkeypatch):
    request = Mock(side_effect=[ConnectionRefusedError('starting'), {'ok': True}])
    process = Mock()
    process.poll.return_value = 0
    monkeypatch.setattr(launcher.time, 'sleep', lambda _: None)
    launcher.wait_for_service(request, process, timeout=2)
    assert request.call_count == 2


def test_frozen_service_gets_fresh_bootloader_environment(monkeypatch):
    monkeypatch.setattr(launcher.sys, 'frozen', True, raising=False)
    spawn = Mock()
    monkeypatch.setattr(launcher.subprocess, 'Popen', spawn)
    launcher.launch_service()
    assert spawn.call_args.kwargs['env']['PYINSTALLER_RESET_ENVIRONMENT'] == '1'
    assert spawn.call_args.args[0] == [launcher.sys.executable, '--service']


def test_startup_accepts_legacy_status():
    request = Mock(side_effect=[urllib.error.HTTPError('url', 404, '', {}, None), {}])
    launcher.wait_for_service(request, Mock())
    assert [call.args[0] for call in request.call_args_list] == ['health', 'status']


def test_startup_does_not_treat_auth_failure_as_ready():
    process = Mock()
    process.poll.return_value = 1
    with pytest.raises(RuntimeError):
        launcher.wait_for_service(Mock(side_effect=urllib.error.HTTPError('url', 403, '', {}, None)), process)


def test_startup_failure_is_saved_before_reraising(tmp_path, monkeypatch):
    monkeypatch.setenv('SHIYIN_DISTRIBUTION_DATA', str(tmp_path))
    monkeypatch.setattr('distribution.service.main', Mock(side_effect=OSError('startup sentinel')))
    with pytest.raises(OSError, match='startup sentinel'):
        startup.run_service()
    assert 'OSError: startup sentinel' in (tmp_path / 'service-startup.log').read_text('utf-8')


def test_health_is_lightweight_authenticated_and_icon_is_served(tmp_path):
    center = Center(tmp_path)
    center.status = Mock(side_effect=AssertionError('health must not enumerate releases'))
    server = ExclusiveHTTPServer(('127.0.0.1', 0), center.handler(True))
    center.admin_port = server.server_port
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    url = f'http://127.0.0.1:{server.server_port}'
    try:
        with pytest.raises(OSError):
            other = ExclusiveHTTPServer(server.server_address, center.handler(True))
            other.server_close()
        with pytest.raises(urllib.error.HTTPError) as error:
            opener.open(url + '/api/health')
        assert error.value.code == 403
        req = urllib.request.Request(url + '/api/health', headers={'Authorization': 'Bearer ' + center.token})
        with opener.open(req) as response:
            assert json.load(response) == {'ok': True}
        with pytest.raises(urllib.error.HTTPError) as error:
            opener.open(url + '/api/desktop-status')
        assert error.value.code == 403
        req = urllib.request.Request(url + '/api/desktop-status', headers={'Authorization': 'Bearer ' + center.token})
        with opener.open(req) as response:
            assert json.load(response) == center.desktop_status()
        for path in ('/api/bug-reports', '/api/bug-reports/old', '/api/bug-devices/admin/old'):
            req = urllib.request.Request(url + path, headers={'Authorization': 'Bearer ' + center.token})
            with pytest.raises(urllib.error.HTTPError) as error:
                opener.open(req)
            assert error.value.code == 404
        with opener.open(url + '/distribution.png') as response:
            assert response.read(8) == b'\x89PNG\r\n\x1a\n'
        assert service.existing_service_healthy(center)
        assert not service.existing_service_healthy(Center(tmp_path / 'other-data', admin_port=server.server_port))
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def test_duplicate_service_start_exits_cleanly_when_same_service_is_running(tmp_path, monkeypatch):
    center = Center(tmp_path)
    server = ExclusiveHTTPServer(('127.0.0.1', 0), center.handler(True))
    center.admin_port = server.server_port
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        monkeypatch.setattr(sys, 'argv', ['service', '--data', str(tmp_path),
            '--admin-port', str(server.server_port)])
        service.main()
        assert service.existing_service_healthy(center)
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def test_service_instance_lock_blocks_other_process_and_releases(tmp_path, monkeypatch):
    code = ('from distribution.service import service_instance_lock\n'
            'import sys\n'
            'with service_instance_lock(sys.argv[1]) as acquired: print(acquired)\n')

    def child():
        result = subprocess.run([sys.executable, '-c', code, str(tmp_path)],
            capture_output=True, text=True, timeout=10, check=True)
        return result.stdout.strip()

    with service.service_instance_lock(tmp_path) as acquired:
        assert acquired
        assert child() == 'False'
        monkeypatch.setattr(sys, 'argv', ['service', '--data', str(tmp_path)])
        monkeypatch.setattr(service, 'Center', Mock(side_effect=AssertionError('Center must not initialize')))
        service.main()
    assert child() == 'True'
