from canvas_core.platform.feedback import dna
from canvas_core.platform.scoring import ScoredCase, ScoringSpec
from tests.test_platform_scoring import features


def test_brand_dna_detects_high_lift_and_skips_small_cohorts():
    spec=ScoringSpec()
    rows=[
        ScoredCase(f"case-{i}","服装","淘宝","hit" if i<12 else "normal",
                   features(spec,4,"暖色" if i<12 or i==12 else "冷色"))
        for i in range(24)
    ]
    assert dna(rows[:7])==[]
    result=dna(rows)
    hit=next(row for row in result if row["kind"]=="色温" and row["value"]=="暖色")
    assert hit["lift"]==12 and hit["p_value"]<.05 and hit["direction"]=="positive"
