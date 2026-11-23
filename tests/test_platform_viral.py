from io import BytesIO
from types import SimpleNamespace
from zipfile import ZipFile

from PIL import Image
from fastapi import HTTPException
import pytest

from canvas_core.platform.config import PlatformConfig
from canvas_core.platform.case_import import CaseImporter
from canvas_core.platform.media import PlatformMedia
from canvas_core.platform.scoring import ScoringSpec
from canvas_core.platform.store import PlatformStore
from canvas_core.platform.viral import CaseDraft, LabelRule, VersionDraft, ViralDatabase


def test_case_access_and_rule_labels_restore_existing_model(tmp_path):
    store = PlatformStore(tmp_path)
    store.initialize()
    media = PlatformMedia(store, PlatformConfig(enabled=True))
    viral = ViralDatabase(store, media, None)
    viral.seed(["服装"])
    file = BytesIO()
    Image.new("RGB", (18, 18), "blue").save(file, "PNG")
    file.seek(0)
    blob = media.store_image(file, "image/png")
    assert viral.model()["version"] == 1
    draft = VersionDraft(spec=ScoringSpec(alpha=.7, beta=.3))
    model = viral.create_model(draft, "admin")
    assert model["status"] == "draft" and model["version"] == 2
    assert model["feature_version"] == viral.model()["feature_version"]
    viral.activate("default", 2)
    viral.seed(["服装"])
    assert viral.model()["version"] == 2 and viral.model("default", 1)["status"] == "retired"
    for index in range(10):
        payload = CaseDraft(title=f"案例{index}", sku=str(index), category="服装", channel="淘宝",
                            metrics={"sales": index}, label="potential", label_source="manual" if index == 9 else "rule")
        viral.save_case(payload, "admin", [blob])
    result = viral.apply_rules(LabelRule())
    assert result == {"updated": 10, "small_groups": 0}
    rows = {int(item["sku"]): item for item in viral.list_cases()["items"]}
    assert rows[0]["label"] == "poor"
    assert rows[9]["label"] == "potential" and rows[9]["sales_percentile"] == 1
    assert media.resolve(blob.url, account_id="ordinary") is None
    assert media.resolve(blob.url, admin=True).is_file()
    with pytest.raises(HTTPException) as conflict:
        viral.save_case(payload, "admin", [blob])
    assert conflict.value.status_code == 409
    viral.remove_case(rows[0]["id"])
    assert viral.apply_rules(LabelRule())["small_groups"] == 1


def test_csv_import_preview_reports_bad_rows_and_commit_is_idempotent(tmp_path):
    store=PlatformStore(tmp_path)
    store.initialize()
    config=PlatformConfig(enabled=True)
    media=PlatformMedia(store,config)
    viral=ViralDatabase(store,media,None)
    viral.seed(["服装"])
    calls=[]
    def enqueue(*args,**kwargs):
        calls.append(args)
        return "解析任务"
    runtime=SimpleNamespace(store=store,config=config,media=media,viral=viral,jobs=SimpleNamespace(enqueue=enqueue))
    importer=CaseImporter(runtime)
    photo=BytesIO()
    Image.new("RGB",(16,18),"brown").save(photo,"PNG")
    images=BytesIO()
    with ZipFile(images,"w") as archive:
        archive.writestr("sample.png",photo.getvalue())
    images.seek(0)
    sheet="标题,SKU,品类,渠道,参考文件,转化率\n正确行,A,服装,淘宝,sample.png,5%\n缺图行,B,服装,淘宝,missing.png,4%\n"
    preview=importer.preview(BytesIO(sheet.encode("gbk")),images,{"image":"参考文件"},"案例.csv","admin")
    assert preview["ready"]==1 and preview["invalid"]==1
    assert "缺少对应图片" in preview["rows"][1]["message"]
    job=SimpleNamespace(account_id="admin",actor="account:admin",progress=lambda *args:None)
    result=importer.commit_job(job,{"id":preview["id"]})
    assert result["ok"]==1 and result["failed"]==1
    assert viral.list_cases()["items"][0]["metrics"]["conversion"]==.05
    assert importer.report(preview["id"])["status"]=="committed"
    importer.commit_job(job,{"id":preview["id"]})
    assert len(calls)==1
