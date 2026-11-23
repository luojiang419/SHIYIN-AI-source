"""浏览器交互结束后，对实际保存的打光图与下游结果做像素和尺寸验证。"""
from io import BytesIO
import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image
import requests

ROOT=Path(__file__).resolve().parents[2]
BASE='http://127.0.0.1:3026'


def image(url):
    r=requests.get(BASE+url,timeout=10);r.raise_for_status()
    return np.array(Image.open(BytesIO(r.content)).convert('RGB'))


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--expected-color',help='取消编辑检查前保存的颜色；未传入时允许用户在演示中自行改色')
    args=parser.parse_args()
    report=json.loads((ROOT/'本地资料/产出/验证输出/relight-lab-verification/api-verification.json').read_text(encoding='utf-8'))
    test_id=report['canvas_url'].split('id=')[1]
    checks=[]
    for canvas_id in ['relight-demo',test_id]:
        project=requests.get(BASE+'/api/canvases/'+canvas_id,timeout=10).json()['canvas']
        for node in project['nodes']:
            if node['type']!='relight' or not node.get('outputUrl'):continue
            source=image(node['relightSourceUrl']);output=image(node['outputUrl'])
            assert source.shape==output.shape
            assert float(output.std())>15 and float(output.mean())>10
            difference=float(np.abs(output.astype(float)-source.astype(float)).mean())
            assert difference>1, '输出必须是真实打光后的像素，不能只返回原图'
            assert node['outputWidth']==source.shape[1] and node['outputHeight']==source.shape[0]
            checks.append({'canvas':canvas_id,'size':[source.shape[1],source.shape[0]],'mean_pixel_difference':difference})
            for connection in project['connections']:
                if connection['from']!=node['id']:continue
                downstream=next(n for n in project['nodes'] if n['id']==connection['to'])
                if downstream['type']=='output':
                    owned=[x for x in downstream['images'] if x.get('relightSourceId')==node['id']]
                    assert len(owned)==1 and owned[0]['url']==node['outputUrl']
    assert {tuple(x['size']) for x in checks}>={(896,896),(480,720)}, '先完成真实浏览器的方图和竖图保存验证'
    main_project=requests.get(BASE+'/api/canvases/relight-demo',timeout=10).json()['canvas']
    saved=next(n for n in main_project['nodes'] if n['type']=='relight')
    assert saved.get('relightSettings') and len(saved['relightSettings']['lightPosition'])==2
    if args.expected_color:
        assert saved['relightSettings']['color']==args.expected_color, '取消编辑后应保留指定颜色'
    result={'outputs':checks,'original_resolution':True,'rendered_pixels_differ':True,'downstream_matches':True,'saved_settings_present':True}
    (ROOT/'本地资料/产出/验证输出/relight-lab-verification/output-verification.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(result,ensure_ascii=False,indent=2))


if __name__=='__main__':main()
