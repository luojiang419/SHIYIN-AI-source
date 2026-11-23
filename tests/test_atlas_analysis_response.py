import json

import httpx
import pytest

from canvas_core.atlas.ai_provider import ProviderError
from canvas_core.atlas.analysis_response import parse_analysis_response

LOCATOR = {"box_2d": [100, 100, 900, 900], "positive_points": [[500, 500]], "negative_points": [], "confidence": .95}


def response(text):
    return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": text}]}}]})


@pytest.mark.parametrize("text", [json.dumps(LOCATOR), "\n```JSON\n"+json.dumps(LOCATOR)+"\n```\n", json.dumps([LOCATOR]), "识别结果：\n"+json.dumps(LOCATOR)+"\n以上是定位坐标。"])
def test_legitimate_json_wrappers_are_data(text):
    assert parse_analysis_response(response(text)) == LOCATOR


def test_thought_parts_and_later_candidates_cannot_corrupt_result():
    payload={"candidates":[{"content":{"parts":[{"text":"内部推理非JSON", "thought":True},{"text":json.dumps(LOCATOR)}]}},
                           {"content":{"parts":[{"text":"另一候选"}]}}]}
    assert parse_analysis_response(httpx.Response(200,json=payload)) == LOCATOR


def test_openai_compatible_gateway_and_structured_content():
    for content in (json.dumps(LOCATOR), [{"type":"text","text":json.dumps(LOCATOR)}]):
        assert parse_analysis_response(httpx.Response(200,json={"choices":[{"message":{"content":content}}]})) == LOCATOR


@pytest.mark.parametrize("status,code", [(401,"analysis_auth"),(403,"analysis_auth"),(429,"analysis_busy"),(500,"analysis_unavailable"),(503,"analysis_unavailable"),(404,"analysis_rejected")])
def test_http_failure_is_not_misreported_as_json(status,code):
    with pytest.raises(ProviderError) as caught:
        parse_analysis_response(httpx.Response(status,json={"error":{"message":"upstream saturated"}}))
    assert caught.value.code == code
    assert "JSON" not in str(caught.value)
    assert "尚未提交生图" in str(caught.value)


@pytest.mark.parametrize("text", ["", "```json\n{\"broken\":", "null", "[]", "[{},{}]", "true", "{} {}"])
def test_empty_truncated_and_ambiguous_results_are_recoverable(text):
    with pytest.raises(ProviderError) as caught:
        parse_analysis_response(response(text))
    assert caught.value.code in ("analysis_empty","analysis_invalid")
    assert "尚未提交生图" in str(caught.value)


@pytest.mark.parametrize("payload", [[], None, {"error": "failure"}, {"candidates": [None]}, {"candidates": [{"finishReason":"SAFETY"}]}, {"candidates": [{"finishReason": []}]}])
def test_malformed_envelope_never_raises_an_unhandled_type_error(payload):
    with pytest.raises(ProviderError):
        parse_analysis_response(httpx.Response(200,json=payload))


def test_non_json_gateway_error_is_distinct():
    with pytest.raises(ProviderError,match="非 JSON"):
        parse_analysis_response(httpx.Response(200,text="<html>Bad Gateway</html>"))
