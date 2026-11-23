"""复用本机 SHIYIN AI 已登录账号与图片配置，不读取或导出图片 API Key。"""
from __future__ import annotations

import base64
import getpass
import ipaddress
import json
import mimetypes
import os
from pathlib import Path
import subprocess
import time
from urllib.parse import urljoin, urlparse

import psutil
import requests


def loopback_url(value: str) -> str:
    parsed = urlparse(value)
    try:
        local = parsed.hostname == 'localhost' or ipaddress.ip_address(parsed.hostname or '').is_loopback
    except ValueError:
        local = False
    if not local or parsed.scheme not in {'http', 'https'} or parsed.username or parsed.password:
        raise ValueError('SHIYIN 自动接入仅允许本机 loopback 地址。')
    return value.rstrip('/')


def installed_roots(explicit: str = '') -> list[Path]:
    roots = [Path(explicit)] if explicit else []
    if os.getenv('SHIYIN_AI_HOME'):
        roots.append(Path(os.environ['SHIYIN_AI_HOME']))
    for proc in psutil.process_iter(['name', 'exe']):
        if str(proc.info.get('name') or '').casefold() == 'shiyin ai.exe' and proc.info.get('exe'):
            roots.append(Path(proc.info['exe']).parent)
    if os.name == 'nt':
        import winreg
        for hive in [winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE]:
            for prefix in [r'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall', r'SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall']:
                try:
                    with winreg.OpenKey(hive, prefix) as key:
                        for index in range(winreg.QueryInfoKey(key)[0]):
                            with winreg.OpenKey(key, winreg.EnumKey(key, index)) as item:
                                try:
                                    name = winreg.QueryValueEx(item, 'DisplayName')[0]
                                    if 'shiyin ai' in name.casefold():
                                        roots.append(Path(winreg.QueryValueEx(item, 'InstallLocation')[0]))
                                except OSError:
                                    pass
                except OSError:
                    pass
        for drive in ['C', 'D', 'E', 'F', 'G']:
            roots.append(Path(f'{drive}:/Program Files/SHIYIN AI'))
    return list(dict.fromkeys(p.expanduser().resolve() for p in roots if p.exists()))


class ShiyinClient:
    def __init__(self, root: str = '', base_url: str = '', start_app: bool = False):
        self.session = requests.Session()
        self.session.trust_env = False  # loopback 凭据不得流经网络代理
        self.base = loopback_url(base_url) if base_url else ''
        self.root = None
        self.runtime = None
        for candidate in installed_roots(root):
            descriptor = candidate / 'data/run/backend.json'
            def runtime_alive():
                try:
                    saved = json.loads(descriptor.read_text(encoding='utf-8-sig'))
                    args = psutil.Process(int(saved['pid'])).cmdline()
                    return Path(args[args.index('--portable-root') + 1]).resolve() == candidate
                except (OSError, ValueError, KeyError, psutil.Error):
                    return False
            if start_app and not runtime_alive() and (candidate / 'SHIYIN AI.exe').is_file():
                subprocess.Popen([str(candidate / 'SHIYIN AI.exe')], cwd=candidate,
                                 creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
                deadline = time.monotonic() + 30
                while time.monotonic() < deadline and not runtime_alive():
                    time.sleep(.5)
            try:
                runtime = json.loads(descriptor.read_text(encoding='utf-8-sig'))
                proc = psutil.Process(int(runtime['pid']))
                if proc.username().split('\\')[-1].casefold() != getpass.getuser().casefold():
                    continue
                args = proc.cmdline()
                actual_root = Path(args[args.index('--portable-root') + 1]).resolve()
                if actual_root != candidate:
                    continue
                self.base = self.base or f'http://127.0.0.1:{int(runtime["port"])}'
                loopback_url(self.base)
                self.root, self.runtime = candidate, runtime
                token = args[args.index('--desktop-token') + 1]
                # 启动凭据只在内存中通过本机原有 bootstrap 交换会话。
                self.session.get(self.base + '/api/auth/bootstrap', params={'token': token}, timeout=10, allow_redirects=False)
                del token
                self.get('/api/auth/status')
                break
            except (OSError, ValueError, KeyError, psutil.Error, requests.RequestException, RuntimeError):
                self.session.cookies.clear()
                self.root, self.runtime = None, None
        if self.root is None:
            raise RuntimeError('未连接到已登录的本机 SHIYIN AI。请启动并登录软件；可用 --shiyin-root 指定安装目录。不会读取用户密码或导出 API Key。')

    def request(self, method: str, path: str, **kwargs):
        url = urljoin(self.base + '/', path)
        if urlparse(url).netloc != urlparse(self.base).netloc:
            raise ValueError('禁止将本机会话发送到其他地址。')
        response = self.session.request(method, url, timeout=kwargs.pop('timeout', 45), allow_redirects=False, **kwargs)
        if not response.ok or response.is_redirect:
            try:
                detail = response.json().get('detail', '接口调用失败')
            except ValueError:
                detail = '接口调用失败'
            raise RuntimeError(f'SHIYIN API HTTP {response.status_code}: {detail}')
        return response

    def get(self, path: str):
        return self.request('GET', path).json()

    def catalog(self):
        providers = self.get('/api/runtime/providers').get('providers', [])
        return [{'id': p['id'], 'name': p.get('name', p['id']), 'image_models': p.get('image_models', [])}
                for p in providers if p.get('image_models')]

    def submit(self, prompt: str, refs: list, size: str, provider: str = '', model: str = ''):
        references = []
        for reference in refs:
            reference = reference if isinstance(reference, dict) else {'path': reference}
            path = reference['path']
            mime = mimetypes.guess_type(path.name)[0] or 'image/png'
            references.append({'url': f'data:{mime};base64,' + base64.b64encode(path.read_bytes()).decode(), 'name': path.name,
                               'role': reference.get('role', 'reference'), 'instruction': reference.get('instruction', ''),
                               'locked': reference.get('role') in {'identity', 'product'}})
        # 空 provider_id 交由软件按已配置的用户偏好选择；不固定平台。
        return self.request('POST', '/api/canvas-image-tasks', json={
            'prompt': prompt, 'provider_id': provider, 'model': model, 'size': size, 'n': 1,
            'reference_images': references, 'auto_optimize_prompt': False,
            'prompt_context': {'source': 'creative-video-skill'},
        }).json()

    def poll(self, task_id: str):
        if not task_id.startswith('canvas_img_') or not all(c.isalnum() or c in '_-' for c in task_id):
            raise ValueError('无效图片任务 ID')
        return self.get('/api/canvas-image-tasks/' + task_id)

    def download(self, url: str, target: Path):
        if url.startswith('data:'):
            target.write_bytes(base64.b64decode(url.split(',', 1)[1]))
        else:
            target.write_bytes(self.request('GET', url, timeout=90).content)


def direct_image(prompt: str, target: Path, base: str, model: str, refs: list[Path]):
    """未安装软件时可显式使用用户自行配置的 OpenAI 兼容图片服务。"""
    key = os.getenv('CREATIVE_VIDEO_IMAGE_API_KEY', '')
    if not key:
        raise RuntimeError('未设置 CREATIVE_VIDEO_IMAGE_API_KEY；推荐安装并登录 SHIYIN AI 复用本机图片配置。')
    if refs:
        raise ValueError('直接接口首版只支持文生图；参考图转绘请使用 SHIYIN 适配器。')
    parsed = urlparse(base)
    if parsed.scheme != 'https' and parsed.hostname not in {'localhost', '127.0.0.1', '::1'}:
        raise ValueError('远程图片接口必须使用 HTTPS。')
    response = requests.post(base.rstrip('/') + '/images/generations', headers={'Authorization': 'Bearer ' + key},
                             json={'model': model, 'prompt': prompt, 'n': 1, 'size': '1024x1024'}, timeout=180)
    if not response.ok:
        raise RuntimeError(f'图片服务 HTTP {response.status_code}，请检查模型、余额和网络。')
    data = response.json()['data'][0]
    if data.get('b64_json'):
        target.write_bytes(base64.b64decode(data['b64_json']))
    else:
        url = data['url']
        if urlparse(url).scheme != 'https':
            raise ValueError('图片下载地址必须使用 HTTPS。')
        download = requests.get(url, timeout=90)
        download.raise_for_status()
        target.write_bytes(download.content)
