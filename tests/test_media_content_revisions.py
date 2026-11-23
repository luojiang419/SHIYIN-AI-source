import copy
import os


def test_canvas_and_asset_revisions_use_stat_without_opening_or_mutating_images(tmp_path, monkeypatch):
    import main
    path=tmp_path/'sample.png';path.write_bytes(b'content')
    url='/assets/input/sample.png'
    canvas={'id':'c','nodes':[{'id':'n','type':'image','url':url}],'logs':[{'text':'unchanged'}]}
    original=copy.deepcopy(canvas)
    monkeypatch.setattr(main,'load_canvas',lambda _id:canvas)
    monkeypatch.setattr(main,'load_asset_library',lambda:{'libraries':[{'items':[{'url':url}]}]})
    monkeypatch.setattr(main,'output_file_from_url',lambda value:str(path) if value==url else None)
    monkeypatch.setattr(main.Image,'open',lambda *_a,**_k:(_ for _ in ()).throw(AssertionError('只取内容版本却打开图片')))
    response=main.load_canvas_with_media_versions('c')
    expected=f'{path.stat().st_mtime_ns:x}-{path.stat().st_size:x}'
    assert response['media_revisions']=={url:expected}
    assert main.load_asset_library_with_media_versions()['media_revisions']=={url:expected}
    assert canvas==original
    stat=path.stat();os.utime(path,ns=(stat.st_atime_ns,stat.st_mtime_ns+1000000000))
    assert main.load_canvas_with_media_versions('c')['media_revisions'][url]!=expected
