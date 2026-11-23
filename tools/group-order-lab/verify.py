"""检查正在运行的隔离服务；测试数据仅写入独立演示目录。"""
import argparse
import base64
import json
from pathlib import Path
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--url', default='http://127.0.0.1:3027')
    args = parser.parse_args()
    checks = []

    def request(path, method='GET', body=None, mime='application/json'):
        if isinstance(body, dict): body = json.dumps(body).encode()
        req = Request(args.url + path, data=body, method=method, headers={'Content-Type': mime})
        try:
            with urlopen(req, timeout=15) as response: return response.status, response.read()
        except HTTPError as exc: return exc.code, exc.read()

    status, body = request('/api/group-order-lab/status')
    info = json.loads(body)
    assert status == 200 and info['isolated'] and not info['generation_enabled']
    checks.append('独立数据目录与在线生成禁用')
    canvas_id = 'api-verify-' + str(time.time_ns())
    path = '/api/canvases/' + canvas_id
    first = json.loads(request(path)[1])['canvas']
    second = json.loads(request(path + '/meta')[1])
    assert first['updated_at'] == second['updated_at']
    checks.append('首次读取持久化且meta时间戳稳定')
    first['title'] = '隔离API往返验证'
    first['nodes'][0]['images'].reverse()
    assert request(path, 'PUT', first)[0] == 200
    restored = json.loads(request(path)[1])['canvas']
    assert restored['title'] == first['title'] and restored['nodes'][0]['images'] == first['nodes'][0]['images']
    disk = json.loads((Path(info['data_dir']) / 'canvases' / (canvas_id + '.json')).read_text(encoding='utf-8'))
    assert disk['nodes'] == restored['nodes']
    checks.append('重排数据磁盘写入与API回读一致')
    png = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jEOsAAAAASUVORK5CYII=')
    boundary = 'GroupOrderLabBoundary'
    upload = (f'--{boundary}\r\nContent-Disposition: form-data; name="files"; filename="check.png"\r\nContent-Type: image/png\r\n\r\n').encode() + png + f'\r\n--{boundary}--\r\n'.encode()
    status, body = request('/api/ai/upload', 'POST', upload, 'multipart/form-data; boundary=' + boundary)
    url = json.loads(body)['files'][0]['url']
    assert status == 200 and url.startswith('/group-media/') and request(url)[1] == png
    checks.append('上传图片只进入隔离媒体目录且内容可回读')
    assert request('/api/ai/generate', 'POST', {})[0] == 503
    assert request('/api/app-settings', 'PUT', {})[0] == 403
    checks.append('生成与正式配置写入明确拒绝')
    assert request('/api/canvases/%2e%2e')[0] == 400
    checks.append('画布标识不能越界访问')
    source = request('/static/js/canvas.js')[1].decode()
    html = request('/static/canvas.html')[1].decode()
    assert 'CanvasPlatformGroups.prepare();' in source and 'CanvasPlatformGroups.live();' in source
    assert 'group-order-lab=' in html and 'group-order-lab/demo.css' in html
    checks.append('正式画布资源与内容版本参数正确')
    report = {'passed': len(checks), 'checks': checks, 'status': info}
    output = Path(__file__).resolve().parents[2] / '本地资料/产出/验证输出/group-order-lab-verification/api-result.json'
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == '__main__': main()
