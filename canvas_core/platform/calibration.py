from __future__ import annotations

import math

from .scoring import ScoringSpec, auc, spearman


def sigmoid(values):
    import numpy as np
    return 1 / (1 + np.exp(-np.clip(values,-50,50)))


def fit_logit(features, labels, *, penalty=.02, positive=False):
    import numpy as np
    matrix=np.asarray(features,dtype=float)
    expected=np.asarray(labels,dtype=float)
    if matrix.ndim!=2 or matrix.shape[0]!=expected.size or np.unique(expected).size!=2:
        raise ValueError("拟合需要同时包含爆款与非爆款")
    if not (np.isfinite(matrix).all() and set(expected.tolist())=={0.0,1.0}):
        raise ValueError("拟合数据包含无效数值")
    design=np.column_stack((matrix,np.ones(expected.size)))
    regularization=np.asarray([penalty]*matrix.shape[1]+[0.0])
    coefficients=np.zeros(design.shape[1],dtype=float)
    bound=np.linalg.norm(design,ord=2)**2/(4*expected.size)+penalty
    for _ in range(1500):
        gradient=design.T@(sigmoid(design@coefficients)-expected)/expected.size+regularization*coefficients
        update=coefficients-gradient/bound
        if positive:
            update[:-1]=np.maximum(update[:-1],0)
        if np.max(np.abs(update-coefficients))<1e-7:
            coefficients=update
            break
        coefficients=update
    return coefficients[:-1],float(coefficients[-1])


def platt(scores: list[float], labels: list[bool]) -> dict:
    import numpy as np
    coefficients, intercept=fit_logit(np.asarray(scores)[:,None]/100,labels,penalty=.005,positive=True)
    return {"kind":"platt","slope":float(coefficients[0]),"intercept":intercept}


def probability(score: float, settings: dict) -> float | None:
    if settings.get("kind")!="platt":
        return None
    return float(sigmoid(settings["slope"]*score/100+settings["intercept"]))


def adjusted_weights(matrix, labels, current: list[float]) -> list[float]:
    import numpy as np
    baseline=np.asarray(current,dtype=float)
    baseline/=baseline.sum()
    coefficients,_=fit_logit(np.asarray(matrix)/100,labels)
    coefficients=np.maximum(coefficients,0)
    if coefficients.sum()<=1e-12:
        return baseline.tolist()
    target=coefficients/coefficients.sum()
    low,high=baseline*.5,baseline*1.5
    left,right=-2.0,2.0
    for _ in range(60):
        mid=(left+right)/2
        if np.clip(target+mid,low,high).sum()<1:
            left=mid
        else:
            right=mid
    bounded=np.clip(target+(left+right)/2,low,high)
    return ((bounded+baseline)/2).tolist()


def tune_parameters(rows: list[dict], spec: ScoringSpec) -> tuple[float,float,float]:
    candidates=[(spec.alpha,spec.k),*((alpha,k) for alpha in (.45,.55,.65,.75) for k in (4,8,12))]
    labels=[item["hit"] for item in rows]
    best=(-1,spec.alpha,spec.k)
    for alpha,k in candidates:
        predictions=[]
        for item in rows:
            rule=item.get("rule_score",item["score"])
            position=min(.99999,max(.00001,item.get("relative_position",50)/100))
            scaled=float(sigmoid(k/spec.k*math.log(position/(1-position))))*100
            predictions.append(alpha*rule+(1-alpha)*scaled)
        value=auc(predictions,labels)
        if value is not None and value>best[0]:
            best=(value,alpha,k)
    _,alpha,k=best
    return alpha,1-alpha,k


def performance(rows: list[dict]) -> dict:
    scores=[row["score"] for row in rows]
    labels=[row["hit"] for row in rows]
    ranked=[row for row in rows if row.get("sales_percentile") is not None]
    high=[row["hit"] for row in rows if row.get("grade") in {"S","A"}]
    dimensions={key for row in rows for key in row["dimensions"]}
    return {
        "sample_count":len(rows),"auc":auc(scores,labels),
        "spearman":spearman([row["score"] for row in ranked],[row["sales_percentile"] for row in ranked]),
        "top_grade_precision":sum(high)/len(high) if high else None,
        "dimension_correlations":{
            key:spearman([row["dimensions"][key]["score"] for row in ranked if key in row["dimensions"]],
                         [row["sales_percentile"] for row in ranked if key in row["dimensions"]])
            for key in sorted(dimensions)
        },
        "points":[{key:row[key] for key in ("id","score","sales_percentile","hit")} for row in ranked],
    }
