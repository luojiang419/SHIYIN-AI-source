from io import BytesIO
from types import SimpleNamespace

from PIL import Image

from canvas_core.accounts import AccountStore
from canvas_core.platform.config import PlatformConfig
from canvas_core.platform.feedback import FeedbackEntry
from canvas_core.platform.runtime import PlatformRuntime


def test_feedback_updates_the_same_work_channel_and_period(tmp_path):
    accounts=AccountStore(tmp_path)
    accounts.initialize()
    admin=accounts.register("Admin","pw")
    user=accounts.register("Artist","pw")
    runtime=PlatformRuntime(PlatformConfig(enabled=True),accounts,None,lambda: [],
                            resolve_analysis=None,call_analysis=None,model_traits=None,resolve_work=None)
    runtime.store.initialize()
    runtime.viral.seed(["服装"])
    stream=BytesIO()
    Image.new("RGB",(13,16),"yellow").save(stream,"PNG")
    stream.seek(0)
    blob=runtime.media.store_image(stream)
    with runtime.store.write() as db:
        db.execute(
            "INSERT INTO assessments(id,account_id,work_id,media_sha,media_ext,cache_key,context_json,model_id,model_version,"
            "trigger,status,overall,grade,created_at) VALUES('report',?,'work',?,?,'demo','{}','default',1,'manual','succeeded',88,'S',1)",
            (user.account_id,blob.sha,blob.ext),
        )
        runtime.media.add_reference(db,"assessment:report",blob,user.account_id,"private")
    runtime.feedback.mark(user.account_id,"work",admin.account_id,"report")
    assert runtime.feedback.pending()[0]["work_id"]=="work"
    input=FeedbackEntry(assessment_id="report",category="服装",channel="淘宝",period_start="2026-10-01",
                        period_end="2026-10-20",metrics={"sales":30},label="hit")
    first=runtime.feedback.submit(input,admin.account_id)
    job=SimpleNamespace(account_id=admin.account_id,actor="account:admin",progress=lambda *args:None)
    output=runtime.feedback.ingest_job(job,{"id":first["id"]})
    assert runtime.feedback.pending()==[]
    case=runtime.viral.case(output["case_id"])
    assert case["source"]=="platform_work" and case["metrics"]["sales"]==30
    updated=FeedbackEntry.model_validate({**input.model_dump(),"metrics":{"sales":45}})
    second=runtime.feedback.submit(updated,admin.account_id)
    assert first["id"]==second["id"]
    result=runtime.feedback.ingest_job(job,{"id":second["id"]})
    assert output["case_id"]==result["case_id"]
    assert runtime.viral.case(output["case_id"])["metrics"]["sales"]==45
    assert runtime.feedback.performance("default",1)["sample_count"]==1
