"""通过本机假上游验证正式提交结构、去重、冻结与未知结果不补发。"""
import copy
import io
import json
import os
from pathlib import Path
import tempfile
import threading
import time
import unittest
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

from PIL import Image
from server import Lab


class Upstream(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def send(self, data, status=200, mime='application/json'):
        raw = data if isinstance(data, bytes) else json.dumps(data).encode()
        self.send_response(status)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path.startswith('/api/auth/bootstrap'):
            return self.send({})
        if self.path == '/api/providers':
            return self.send({'providers': [{'id': 'shiying', 'image_models': ['gemini-3-pro-image-preview'],
                                              'image_generation_ready': True, 'has_key': True}]})
        if self.path == '/api/preferences':
            return self.send({'values': {'theme': 'dark', 'language': 'zh-CN'}})
        if self.path.startswith('/api/canvas-image-tasks/'):
            if self.server.missing:
                return self.send({'detail': 'missing'}, 404)
            return self.send({'status': 'succeeded', 'result': {'provider_id': 'shiying',
                              'model': 'gemini-3-pro-image-preview', 'images': ['/generated.png']}})
        if self.path == '/generated.png':
            return self.send(self.server.png, mime='image/png')
        self.send({}, 404)

    def do_POST(self):
        content = self.rfile.read(int(self.headers['Content-Length']))
        if self.path == '/api/ai/upload':
            self.server.uploads += 1
            return self.send({'files': [{'url': '/input/' + str(self.server.uploads) + '.jpg'}]})
        if self.path == '/api/canvas-image-tasks':
            payload = json.loads(content)
            self.server.submissions.append(payload)
            # 提交时即可读到已落盘的 intent，不依赖提交响应。
            run = self.server.lab.get_run(self.server.run_key)
            self.server.intent_saved = bool(run['tasks'][0]['submitted'])
            return self.send({'provider_id': 'shiying', 'fallback_used': False})
        self.send({}, 404)


class ServerTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        image = Image.new('RGB', (100, 140), '#807060')
        buffer = io.BytesIO()
        image.save(buffer, 'PNG')
        self.png = buffer.getvalue()
        self.upstream = ThreadingHTTPServer(('127.0.0.1', 0), Upstream)
        self.upstream.png = self.png
        self.upstream.uploads = 0
        self.upstream.submissions = []
        self.upstream.missing = False
        threading.Thread(target=self.upstream.serve_forever, daemon=True).start()
        with patch.dict(os.environ, {'OUTFIT_DEMO_DESKTOP_TOKEN': 'fixture-only'}):
            self.lab = Lab(Path(self.temp.name), 'http://127.0.0.1:' + str(self.upstream.server_port), None)
        self.upstream.lab = self.lab
        for role in ['target', 'pose', 'background', 'top', 'bottom']:
            self.lab.asset(role, role, self.png)
        self.state = self.lab.initial_state()
        self.state['groups']['background']['selected'] = self.state['groups']['background']['items'][:1]
        self.state['groups']['background']['connected'] = True

    def tearDown(self):
        self.upstream.shutdown()
        self.upstream.server_close()
        self.temp.cleanup()

    def create(self):
        key = uuid.uuid4().hex
        self.upstream.run_key = key
        payload = {'mode': 'live', 'requestId': key, 'state': copy.deepcopy(self.state)}
        self.lab.create_run(payload)
        return key, payload

    def completed(self, key):
        deadline = time.monotonic() + 4
        while time.monotonic() < deadline:
            run = self.lab.get_run(key)
            if run['status'] != 'running':
                return run
            time.sleep(.025)
        self.fail('run did not finish')

    def test_one_real_request_uses_ordered_refs_and_frozen_prompt(self):
        key, payload = self.create()
        self.state['settings']['instruction'] = '提交后修改不能影响正在执行项'
        run = self.completed(key)
        self.assertEqual('succeeded', run['tasks'][0]['status'])
        self.assertTrue(self.upstream.intent_saved)
        request = self.upstream.submissions[0]
        self.assertEqual(1, request['n'])
        self.assertFalse(request['auto_optimize_prompt'])
        self.assertEqual('shiying', request['provider_id'])
        self.assertEqual(['target', 'pose', 'background', 'top', 'bottom'], [r['name'] for r in request['reference_images']])
        self.assertNotIn('提交后修改', request['prompt'])
        self.lab.create_run(payload)
        self.assertEqual(1, len(self.upstream.submissions))

    def test_missing_submitted_task_is_unknown_and_not_reposted(self):
        self.upstream.missing = True
        key, _ = self.create()
        run = self.completed(key)
        self.assertEqual('unknown', run['tasks'][0]['status'])
        self.lab.work(key, resume=True)
        self.assertEqual(1, len(self.upstream.submissions))

    def test_request_id_cannot_be_reused_with_changed_parameters(self):
        key, payload = self.create()
        self.completed(key)
        payload['state']['settings']['instruction'] = 'different'
        with self.assertRaises(ValueError):
            self.lab.create_run(payload)

    def test_theme_reads_only_installed_theme_and_excludes_other_preferences(self):
        self.assertEqual({'mode': 'dark', 'source': 'installed'}, self.lab.theme())
        self.assertEqual([], self.upstream.submissions)
        self.assertEqual(0, self.upstream.uploads)


if __name__ == '__main__':
    unittest.main()
