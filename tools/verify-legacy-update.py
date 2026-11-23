"""在隔离目录运行真实旧版宿主，验证签名包下载/解包及原用户数据保留。"""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import threading
from http.server import ThreadingHTTPServer

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from distribution.service import Center, DEFAULT_DATA, atomic_json, digest
from distribution.update_compatibility import assert_legacy_bridge


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('snapshot', type=Path)
    parser.add_argument('--desktop-exe', action='append', type=Path, required=True)
    parser.add_argument('--public', action='store_true', help='禁用局域网，验证旧客户端真实公网目录和包下载')
    args = parser.parse_args()
    snapshot = args.snapshot.resolve(strict=True)
    manifest = json.loads((snapshot/'manifest.json').read_text('utf-8-sig'))
    assert_legacy_bridge(manifest)
    scratch = ROOT/'.codex-tmp'/('legacy-update-'+manifest['version']+('-public' if args.public else ''))
    scratch.mkdir(parents=True, exist_ok=False)
    center_data = scratch/'center'
    center_data.mkdir()
    shutil.copy2(DEFAULT_DATA/'signing-key', center_data/'signing-key')
    center = Center(center_data)
    center.import_release(snapshot, 'hot')
    server = ThreadingHTTPServer(('127.0.0.1', 0), center.handler(False))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    results = []
    try:
        for index, executable in enumerate(args.desktop_exe):
            install = scratch/str(index)
            install.mkdir()
            desktop = install/'SHIYIN AI.exe'
            shutil.copy2(executable.resolve(strict=True), desktop)
            data = install/'data'
            preserved = {'database/project-sentinel.bin': b'project-must-remain',
                         'outputs/media-sentinel.bin': b'media-must-remain',
                         'config/user-sentinel.json': b'{"user":"keep"}'}
            for path, content in preserved.items():
                target = data/path
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(content)
            atomic_json(data/'config/update.json', {'updatePolicy': 'manual', 'networkMode': 'direct',
                'lanUpdateEnabled': not args.public, 'lanUpdateUrl': f'http://127.0.0.1:{server.server_port}'})
            subprocess.run([str(desktop), '--prepare-hot-update', f'--root={install}'],
                           cwd=install, check=True, timeout=180,
                           creationflags=subprocess.CREATE_NO_WINDOW)
            result = json.loads((data/'update/hot-cli-result.json').read_text('utf-8'))
            assert result.get('ok') and result['version'] == manifest['version'], result
            staged = data/'update/hot'/manifest['version']/'files'
            reused = 0
            for item in manifest['files']:
                target = staged/item['path']
                # 新版宿主按哈希跳过已有相同文件；缺少暂存文件时必须核对安装原件，
                # 不能把正常复用误报为漏包，也不能跳过实际缺失或内容不同的文件。
                if not target.is_file():
                    target = install/item['path']
                    reused += 1
                assert target.is_file() and target.stat().st_size == item['size'] and digest(target) == item['sha256'], item['path']
            assert all((data/path).read_bytes() == content for path, content in preserved.items())
            assert digest(desktop) == digest(executable), 'prepare阶段不应改写旧程序'
            results.append({'exe': str(executable), 'prepared': True, 'files_verified': len(manifest['files']),
                            'existing_files_verified': reused, 'user_data_preserved': True, 'applied': False})
            print(json.dumps(results[-1], ensure_ascii=False), flush=True)
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
        (center_data/'signing-key').unlink(missing_ok=True)
    report = 'legacy-public-executable-verification.json' if args.public else 'legacy-executable-verification.json'
    atomic_json(snapshot/report, {'passed': True, 'version': manifest['version'],
               'results': results, 'scope': '真实旧版下载、签名验证与逐文件解包；未应用到安装版'})


if __name__ == '__main__':
    main()
