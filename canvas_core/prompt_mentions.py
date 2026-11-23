"""在最终图片附件顺序确定后，将编辑器的稳定素材标记编译为模型图号。"""
from __future__ import annotations

import re
from typing import Any

MARKER = re.compile(r"⟦ref:([a-zA-Z0-9_-]{1,96})⟧")
MAX_REFERENCES = 20


def active_mentions(instruction: str, values: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    source = values or []
    if not isinstance(source, list) or len(source) > MAX_REFERENCES:
        raise ValueError("提示词最多引用20个不同素材")
    by_id = {}
    for value in source:
        if not isinstance(value, dict):
            raise ValueError("素材引用数据无效")
        key = str(value.get("id") or "")
        if not re.fullmatch(r"[a-zA-Z0-9_-]{1,96}", key):
            raise ValueError("素材引用标识无效")
        if str(value.get("kind") or "image") != "image":
            raise ValueError("当前电商图片模型仅支持图片素材引用")
        url = str(value.get("url") or "").strip()
        if not url or url.startswith(("blob:", "data:", "javascript:")):
            raise ValueError("引用素材尚未上传或已失效，请重新选择")
        if key in by_id and by_id[key]["url"] != url:
            raise ValueError("素材引用标识存在冲突")
        by_id[key] = {"id": key, "url": url, "kind": "image", "name": str(value.get("name") or "引用素材")[:240]}
    result, seen = [], set()
    for match in MARKER.finditer(str(instruction or "")):
        key = match[1]
        if key not in by_id:
            raise ValueError("提示词包含失效素材引用，请删除后重新选择")
        if key not in seen:
            result.append(by_id[key])
            seen.add(key)
    return result


def compile_mentions(prompt: str, references: list[dict[str, Any]], mentions: list[dict[str, Any]] | None,
                     instruction: str = "") -> tuple[str, list[dict[str, Any]]]:
    """保持业务附件顺序；额外引用在末尾去重追加，绝不把深度图当作用户图编号。"""
    active = active_mentions(instruction or prompt, mentions)
    if not active:
        return prompt, references
    refs = [dict(item) for item in references]
    indices = {}
    for index, item in enumerate(refs, 1):
        if item.get("url"):
            indices.setdefault(item["url"], index)
    labels = {}
    for item in active:
        if item["url"] not in indices:
            refs.append({"url": item["url"], "name": item["name"], "kind": "image", "role": "prompt_reference"})
            indices[item["url"]] = len(refs)
        labels[item["id"]] = f"Image {indices[item['url']]}"
    if len(refs) > MAX_REFERENCES:
        raise ValueError("业务图片与提示词引用合计不能超过20张，请减少素材")
    def replace(match):
        if match[1] not in labels:
            raise ValueError("最终提示词包含未登记的素材引用")
        return labels[match[1]]
    output = MARKER.sub(replace, str(prompt))
    # 分阶段生成可以重建整段提示词；丢失原用户要求时补入准确的引用语境。
    if instruction and any(f"⟦ref:{item['id']}⟧" not in prompt for item in active):
        output += "\n用户素材引用要求：" + MARKER.sub(replace, instruction)
    output += "\n素材引用对应关系：" + "；".join(f"{labels[item['id']]}：{item['name']}" for item in active)
    return output, refs
