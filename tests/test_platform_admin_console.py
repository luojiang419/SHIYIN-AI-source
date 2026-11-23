import os
import subprocess
import sys
from pathlib import Path


def test_admin_console_statistics_settings_and_job_actions(tmp_path):
    code = '''
from fastapi.testclient import TestClient
import main
from canvas_core.account_storage import account_scope

site = 'https://platform.test'
console = TestClient(main.app, base_url=site, headers={'Origin':site})
with console:
    setup = main.SETUP_TOKEN.path.read_text().strip()
    assert console.post('/api/account/register',json={'account':'Admin','password':'pw','setup_token':setup}).status_code==201
    creator=TestClient(main.app,base_url=site,headers={'Origin':site})
    creator.post('/api/account/register',json={'account':'Creator','password':'pw'})
    account_id=creator.get('/api/account/me').json()['account']['account_id']
    assert creator.get('/static/admin-console.html').status_code==403
    assert creator.get('/api/admin/platform/overview').status_code==403
    assert console.get('/admin',follow_redirects=False).headers['location']=='/static/admin-console.html#/users'
    assert console.get('/static/admin-console.html').status_code==200
    with account_scope(account_id):
        main.PLATFORM.usage.record('image','sample','Demo',3,'succeeded')
    jobs=main.PLATFORM.jobs
    job_id=jobs.enqueue('testing',{},'account:admin',account_id)
    assert creator.get('/api/platform/jobs/'+job_id).status_code==200
    overview=console.get('/api/admin/platform/overview').json()
    assert overview['registered_users']==2
    assert overview['queued_jobs']==1
    assert overview['today']['image']==3
    with main.PLATFORM.store.write() as db:
        db.execute("UPDATE jobs SET status='failed' WHERE id=?", (job_id,))
    assert console.post(f'/api/admin/platform/jobs/{job_id}/retry').status_code==200
    assert console.post(f'/api/admin/platform/jobs/{job_id}/cancel').status_code==200
    assert creator.get('/api/platform/jobs/'+job_id).json()['job']['status']=='cancelled'
    settings='/api/admin/platform/settings'
    assert console.put(settings,json={'analysis_concurrency':0}).status_code==422
    assert creator.put(settings,json={'analysis_concurrency':2}).status_code==403
    saved=console.put(settings,json={'platform_name':'测试创作平台','default_quotas':{'image_daily':0}})
    assert saved.status_code==200, saved.text
    assert creator.get('/api/runtime/capabilities').json()['platform_name']=='测试创作平台'
    assert main.PLATFORM_CONFIG.load(main.ACCOUNT_STORE.system_root,server=True).default_quotas['image_daily']==0
    with account_scope(account_id):
        try:
            main.PLATFORM.usage.check('image')
        except Exception as error:
            assert error.status_code==429
        else:
            raise AssertionError('quota was not applied')
'''
    environment = {key: value for key, value in os.environ.items() if not key.startswith(("CANVAS_", "API_PROVIDER_"))}
    environment.update(CANVAS_RUNTIME_MODE="server", CANVAS_DATA_DIR=str(tmp_path / "data"),
                       CANVAS_DWPOSE_AUTO_DOWNLOAD="0", CANVAS_DEPTH_AUTO_DOWNLOAD="0")
    result = subprocess.run([sys.executable, "-X", "utf8", "-c", code], env=environment,
                            cwd=Path(__file__).resolve().parents[1], capture_output=True, encoding="utf8", timeout=90)
    assert result.returncode == 0, result.stdout + result.stderr
