"""真实本机HTTP服务与代理；不调用收费API。"""
import asyncio
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
import threading
import unittest
from unittest.mock import patch

import httpx
from canvas_core import api_network as network


class Handler(BaseHTTPRequestHandler):
    def answer(self):
        self.server.calls.append((self.command, self.path, dict(self.headers)))
        if self.command == 'POST':
            self.rfile.read(int(self.headers.get('Content-Length', 0)))
        if self.path.endswith('/disconnect'):
            self.connection.close()
            return
        self.send_response(401 if self.command == 'HEAD' else 200)
        self.send_header('Content-Length', '2')
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(b'{}')
    do_HEAD = do_GET = do_POST = answer
    def log_message(self, *args):
        pass


class NetworkTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.direct = self.server()
        self.proxy = self.server()
        self.base = f'http://127.0.0.1:{self.direct.server_port}'
        self.proxy_url = f'http://127.0.0.1:{self.proxy.server_port}'
        self.provider = {'id': 'test', 'base_url': self.base, 'connection_mode': 'auto'}
        self.stack.enter_context(patch.object(network, '_providers', lambda: [self.provider]))
        self.stack.enter_context(patch.object(network, '_key', lambda _: 'test-key'))
        self.stack.enter_context(patch.dict(os.environ, {'HTTP_PROXY': self.proxy_url, 'HTTPS_PROXY': self.proxy_url, 'ALL_PROXY': self.proxy_url, 'NO_PROXY': ''}))
        self.stack.enter_context(patch.object(network, 'proxy_bypass', lambda _: False))
        network.invalidate()

    def server(self):
        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        server.calls = []
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.stack.callback(server.server_close)
        self.stack.callback(server.shutdown)
        return server

    def tearDown(self):
        self.stack.close()

    def test_auto_private_bypasses_broken_proxy_without_probe(self):
        with patch.object(network, 'system_proxy', return_value='http://127.0.0.1:1'):
            with network.Client() as client:
                self.assertEqual(client.post(self.base + '/submit', json={'n': 1}).status_code, 200)
        self.assertEqual([c[0] for c in self.direct.calls], ['POST'])
        self.assertFalse(self.proxy.calls)

    def test_forced_direct_and_forced_proxy(self):
        self.provider['connection_mode'] = 'direct'
        with network.Client() as client:
            client.get(self.base + '/models')
        self.provider['connection_mode'] = 'proxy'
        with network.Client() as client:
            client.post(self.base + '/submit', json={'n': 1})
        self.assertEqual(len(self.direct.calls), 1)
        self.assertEqual(self.proxy.calls[0][1], self.base + '/submit')

    def test_direct_ignores_even_malformed_system_proxy(self):
        self.provider['connection_mode'] = 'direct'
        with patch.dict(os.environ, {'HTTP_PROXY': 'http://127.0.0.1:bad-port', 'HTTPS_PROXY': 'bad-scheme://invalid'}):
            with network.Client() as client:
                self.assertEqual(client.get(self.base).status_code, 200)
        self.assertFalse(self.proxy.calls)

    def test_auto_public_prefers_direct_probes_without_credentials(self):
        with patch.object(network, 'local_host', return_value=False):
            with network.Client() as client:
                for _ in range(2):
                    client.post(self.base + '/submit?secret=query', headers={'Authorization': 'Bearer test-key'}, json={'n': 1})
        self.assertEqual([c[0] for c in self.direct.calls], ['HEAD', 'POST', 'POST'])
        self.assertEqual(self.direct.calls[0][1], '/submit')
        self.assertNotIn('Authorization', self.direct.calls[0][2])
        self.assertFalse(self.proxy.calls)

    def test_auto_falls_back_before_single_submission(self):
        self.provider['base_url'] = 'http://127.0.0.1:1'
        with patch.object(network, 'local_host', return_value=False):
            with network.Client(timeout=2) as client:
                self.assertEqual(client.post('http://127.0.0.1:1/submit', json={'n': 1}).status_code, 200)
        self.assertEqual([c[0] for c in self.proxy.calls], ['HEAD', 'POST'])

    def test_no_resubmit_after_server_accepts_post_then_disconnects(self):
        self.provider['connection_mode'] = 'direct'
        with network.Client(timeout=2) as client:
            with self.assertRaises(httpx.TransportError):
                client.post(self.base + '/disconnect', json={'n': 1})
        self.assertEqual([c[0] for c in self.direct.calls], ['POST'])
        self.assertFalse(self.proxy.calls)

    def test_proxy_missing_has_clear_error(self):
        self.provider['connection_mode'] = 'proxy'
        with patch.object(network, 'system_proxy', return_value=None):
            with network.Client() as client:
                with self.assertRaisesRegex(httpx.ConnectError, '未找到'):
                    client.get(self.base)

    def test_explicit_proxy_overrides_no_proxy_bypass(self):
        self.provider['connection_mode'] = 'proxy'
        with patch.object(network, 'proxy_bypass', return_value=True):
            with network.Client() as client:
                client.get(self.base)
        self.assertEqual(len(self.proxy.calls), 1)
        self.assertFalse(self.direct.calls)

    def test_same_origin_different_provider_modes_and_custom_endpoint(self):
        other = {'id': 'second', 'base_url': self.base, 'connection_mode': 'proxy'}
        self.provider['connection_mode'] = 'direct'
        with patch.object(network, '_providers', lambda: [self.provider, other]):
            token = network._scope.set({'provider_id': 'second'})
            try:
                with network.Client() as client:
                    client.get(self.base + '/models')
            finally:
                network._scope.reset(token)
        self.assertEqual(len(self.proxy.calls), 1)
        self.assertFalse(self.direct.calls)

    def test_async_stream_and_multipart_body(self):
        async def run():
            self.provider['connection_mode'] = 'direct'
            async with network.AsyncClient() as client:
                async with client.stream('POST', self.base + '/edit', files={'image': ('test.png', b'local-image', 'image/png')}) as response:
                    self.assertEqual(await response.aread(), b'{}')
        asyncio.run(run())
        self.assertEqual(len(self.direct.calls), 1)
        self.assertIn('multipart/form-data', self.direct.calls[0][2]['Content-Type'])

    def test_async_and_temporary_scope_same_host(self):
        async def run():
            token = network._scope.set({'temporary': True, 'base_url': self.base, 'connection_mode': 'proxy', 'provider_id': 'test'})
            try:
                async with network.AsyncClient() as client:
                    response = await client.post(self.base + '/chat', json={'message': 'test'})
                    self.assertEqual(response.status_code, 200)
            finally:
                network._scope.reset(token)
        asyncio.run(run())
        self.assertFalse(self.direct.calls)
        self.assertEqual(self.proxy.calls[0][0], 'POST')

    def test_unrelated_client_preserves_original_environment_routing(self):
        self.provider['base_url'] = 'http://different.invalid'
        with network.Client() as client:
            client.get(self.base + '/other')
        self.assertEqual(len(self.proxy.calls), 1)

    def test_local_hosts_and_normalization(self):
        for host in ['localhost', '127.0.0.1', '192.168.0.121', '10.0.0.5', '::1', 'fe80::1', 'service.lan']:
            self.assertTrue(network.local_host(host))
        self.assertFalse(network.local_host('api.example.com'))
        self.assertEqual(network.normalize_mode(None), 'auto')
        with self.assertRaises(ValueError):
            network.normalize_mode('invalid')


if __name__ == '__main__':
    unittest.main()
