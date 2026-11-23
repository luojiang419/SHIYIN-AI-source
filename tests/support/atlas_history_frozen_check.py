"""冻结后端真实 HTTP 冒烟，使用隔离账号与临时目录，不请求模型。"""
import argparse
import io
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import time

import httpx
from PIL import Image


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('backend',type=Path);parser.add_argument('output',type=Path)
    args=parser.parse_args();out=args.output.resolve();out.mkdir(parents=True,exist_ok=True)
    with socket.socket() as probe:
        probe.bind(('127.0.0.1',0));port=probe.getsockname()[1]
    log=(out/'backend.log').open('wb')
    data=out/('data-'+secrets.token_hex(4))
    process=subprocess.Popen([str(args.backend.resolve()),'--app-root','D:/Program Files/SHIYIN AI/app',
        '--data-dir',str(data),'--host','127.0.0.1','--port',str(port),'--runtime-mode','desktop'],
        stdout=log,stderr=log,creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
    try:
        with httpx.Client(base_url=f'http://127.0.0.1:{port}',trust_env=False,timeout=30) as client:
            for _ in range(120):
                if process.poll() is not None:raise RuntimeError('冻结进程启动失败，查看隔离 backend.log')
                try:
                    if client.get('/api/health').status_code==200:break
                except httpx.TransportError:pass
                time.sleep(.25)
            else:raise RuntimeError('冻结后端启动超时')
            client.post('/api/account/register',json={'account':'atlasHistory'+secrets.token_hex(4),'password':secrets.token_urlsafe(24)}).raise_for_status()
            image=io.BytesIO();Image.new('RGB',(60,90),'#3399bb').save(image,'PNG')
            ids=[]
            for name in ['A项目','B项目']:
                response=client.post('/api/atlas/documents',files={'image':(name+'.png',image.getvalue(),'image/png')});response.raise_for_status();ids.append(response.json()['document_id'])
            # 模拟已保存作品，只写隔离账号目录，验证回收缓存后仍可列出及下载。
            record=next(path for path in data.rglob('document.json') if path.parent.name==ids[1])
            job_id='123456abcdef';folder=record.parents[2]/'jobs'/job_id;folder.mkdir(parents=True)
            for name in ('original.png','final.png'):(folder/name).write_bytes(image.getvalue())
            (folder/'submission.json').write_text(json.dumps({'document':json.loads(record.read_text(encoding='utf-8'))}),encoding='utf-8')
            (folder/'job.json').write_text(json.dumps({'job_id':job_id,'document_id':ids[1],'status':'succeeded','groups':[],
                'created_at':time.time(),'mode':'precise','favorite':True}),encoding='utf-8')
            settings=client.get('/api/atlas/history/settings').raise_for_status().json();assert settings['retention']=='7d'
            assert len(client.get('/api/atlas/history/tasks').raise_for_status().json()['tasks'])==2
            client.post('/api/atlas/history/lease',json={'client_id':'frozen-history-active','document_ids':[ids[0]]}).raise_for_status()
            for value in ['30d','forever','7d']:
                assert client.put('/api/atlas/history/settings',json={'retention':value}).raise_for_status().json()['retention']==value
            result=client.post('/api/atlas/history/cleanup').raise_for_status().json();assert result['cleanup']['deleted_tasks']==1
            assert client.get('/api/atlas/documents/'+ids[0]).status_code==200
            assert client.get('/api/atlas/documents/'+ids[1]).status_code==404
            works=client.get('/api/atlas/jobs?include_trashed=true&include_archived=true').raise_for_status().json()
            assert len(works)==1 and works[0]['favorite'] and works[0]['history_archived']
            assert client.get(works[0]['result_download_url']).raise_for_status().content==image.getvalue()
            assert client.get('/api/atlas/history/cache').raise_for_status().json()['task_count']==1
            client.put('/api/atlas/history/settings',json={'retention':'none'}).raise_for_status()
            assert client.get('/api/atlas/history/tasks').json()['tasks']==[]
            client.post('/api/atlas/history/lease',json={'client_id':'frozen-history-active','document_ids':[]}).raise_for_status()
            assert client.get('/api/atlas/documents/'+ids[0]).status_code==404
            result={'status':'passed','frozenHttp':True,'accountIsolation':True,'defaultSevenDays':True,'retentionOptions':True,'recentTasks':True,'cacheSummary':True,'cleanupProtectsOpenTask':True,'noneRemovesClosedTask':True,'archivedWorksListAndDownload':True,'modelRequests':0}
            (out/'result.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(result))
    finally:
        process.terminate()
        try:process.wait(timeout=15)
        except subprocess.TimeoutExpired:process.kill();process.wait(timeout=10)
        log.close()


if __name__=='__main__':main()
