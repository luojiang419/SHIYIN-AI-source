import json
import subprocess
import sys
import urllib.error
import urllib.request
import threading
from unittest.mock import Mock

import pytest

from distribution import launcher, service, startup
from distribution.service import Center, ExclusiveHTTPServer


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
