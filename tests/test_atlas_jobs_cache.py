import json
import os

from canvas_core.atlas import edit_jobs as jobs


def test_job_list_cache_tracks_nested_files_and_keeps_results_independent(monkeypatch, tmp_path):
    monkeypatch.setattr(jobs, 'data_root', lambda: tmp_path)
    folder = tmp_path / 'jobs' / ('a' * 12)
    folder.mkdir(parents=True)
    path = folder / 'job.json'
    value = {'job_id': 'a' * 12, 'status': 'prepared', 'groups': [], 'source_image_id': 'source', 'document_id': 'doc'}
    path.write_text(json.dumps(value), encoding='utf-8')
    calls = []
    def status(_identifier):
        calls.append(1)
        return json.loads(path.read_text(encoding='utf-8'))
    monkeypatch.setattr(jobs, 'job_status', status)
    first = jobs.jobs_list()
    first[0]['status'] = 'caller mutation'
    assert jobs.jobs_list(document_id='doc')[0]['status'] == 'prepared'
    assert len(calls) == 1, '未变化的任务反复读取并构建public_job'
    value['status'] = 'succeeded'
    path.write_text(json.dumps(value), encoding='utf-8')
    stat = path.stat()
    os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000_000))
    assert jobs.jobs_list()[0]['status'] == 'succeeded'
    assert len(calls) == 2
    original = folder / 'original.png'
    original.write_bytes(b'first')
    jobs.jobs_list()
    original.write_bytes(b'second')
    stat = original.stat()
    os.utime(original, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000_000))
    jobs.jobs_list()
    assert len(calls) == 4, '仅按父目录mtime缓存会漏掉图片原地更新'
