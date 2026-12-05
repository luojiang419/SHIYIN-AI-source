import importlib.util
import io
import re
from pathlib import Path

import pytest

spec=importlib.util.spec_from_file_location('modelscope_publisher',Path(__file__).parents[1]/'tools/publish-modelscope-hot-update.py')
publisher=importlib.util.module_from_spec(spec);spec.loader.exec_module(publisher)


def test_readback_resumes_premature_eof_and_checks_complete_sha(tmp_path,monkeypatch):
    data=b'0123456789abcdef'*100000
    path=tmp_path/'update.lwcanvas-update';path.write_bytes(data)
    positions=[]
    class Response(io.BytesIO):
        status=206
        def __init__(self,start,end):
            positions.append(start)
            self.headers={'Content-Range':f'bytes {start}-{end}/{len(data)}'}
            super().__init__(data[start:min(end+1,start+300000)])
    class Opener:
        def open(self,request,timeout):
            start,end=map(int,re.fullmatch(r'bytes=(\d+)-(\d+)',request.get_header('Range')).groups())
            return Response(start,end)
    monkeypatch.setattr(publisher.urllib.request,'build_opener',lambda *_args:Opener())
    publisher.read_public('fixture',path)
    assert len(positions)>1 and positions[1]==300000
    assert not path.with_suffix(path.suffix+'.remote-check').exists()


def test_readback_rejects_server_ignoring_range(tmp_path,monkeypatch):
    path=tmp_path/'update.lwcanvas-update';path.write_bytes(b'payload')
    class Response(io.BytesIO):
        status=200
        headers={}
    class Opener:
        def open(self,*_args,**_kwargs):return Response(b'payload')
    monkeypatch.setattr(publisher.urllib.request,'build_opener',lambda *_args:Opener())
    with pytest.raises(ValueError,match='Range'):
        publisher.read_public('fixture',path)
