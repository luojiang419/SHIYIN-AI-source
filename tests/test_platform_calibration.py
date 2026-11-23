from types import SimpleNamespace

from canvas_core.accounts import AccountStore
from canvas_core.platform.calibration import adjusted_weights, platt, probability
from canvas_core.platform.config import PlatformConfig
from canvas_core.platform.runtime import PlatformRuntime


def test_platt_and_weight_changes_stay_monotonic_and_bounded():
    labels=[False]*20+[True]*20
    scores=list(range(40,80))
    settings=platt(scores,labels)
    assert probability(20,settings)<probability(85,settings)
    matrix=[[100 if label else 0,50,index%3] for index,label in enumerate(labels)]
    prior=[.25,.4,.35]
    adjusted=adjusted_weights(matrix,labels,prior)
    assert adjusted[0]>prior[0]
    assert abs(sum(adjusted)-1)<1e-9
    assert all(.5*old<=new<=1.5*old for old,new in zip(prior,adjusted))


def test_calibration_saves_a_draft_without_switching_active_version(tmp_path):
    accounts=AccountStore(tmp_path)
    accounts.initialize()
    runtime=PlatformRuntime(PlatformConfig(enabled=True),accounts,None,lambda: [],
                            resolve_analysis=None,call_analysis=None,model_traits=None,resolve_work=None)
    runtime.store.initialize()
    runtime.viral.seed(["服装"])
    model=runtime.viral.model()
    dims=[dim["id"] for dim in model["config"]["dimensions"]]
    def examples(*args):
        return [{"id":str(index),"score":40+index,"hit":index>=20,
                 "dimensions":{dim:{"score":(100 if index>=20 else 0) if dim=="impact" else 50} for dim in dims}}
                for index in range(40)]
    runtime.feedback.performance_rows=examples
    job=SimpleNamespace(progress=lambda *args:None,account_id="admin",check_cancelled=lambda:None)
    result=runtime.feedback.calibrate_job(job,{"id":"default","version":1})
    assert result=={"model_id":"default","version":2,"status":"draft"}
    assert runtime.viral.model()["version"]==1
    draft=runtime.viral.model("default",2)
    assert draft["calibration"]["sample_count"]==40
    assert draft["config"]["dimensions"][0]["weight"]>model["config"]["dimensions"][0]["weight"]
