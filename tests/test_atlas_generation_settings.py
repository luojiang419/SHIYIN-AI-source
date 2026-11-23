import base64
import io
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from PIL import Image

from canvas_core.atlas import ai_provider, edit_jobs, local_masks
from canvas_core.atlas.edit_contracts import EditDocument, EditSlot, PrepareRequest
from canvas_core.atlas.shiyin_bridge import create_router


def png_bytes():
    buffer = io.BytesIO()
    Image.new("RGB", (8, 8), "blue").save(buffer, format="PNG")
    return buffer.getvalue()


class AtlasGenerationSettingsTests(unittest.TestCase):
    def test_adaptive_resolution_uses_original_dimensions(self):
        resolve = edit_jobs.resolve_job_resolution
        self.assertEqual(resolve(2400, 1600, "4K", True), "2K")
        self.assertEqual(resolve(2500, 1900, "2K", True), "2K")
        self.assertEqual(resolve(2867, 1600, "2K", True), "2K")
        self.assertEqual(resolve(2868, 1600, "2K", True), "4K")
        self.assertEqual(resolve(3000, 1600, "2K", True), "4K")
        self.assertEqual(resolve(4000, 3000, "2K", False), "2K")

    def test_prepared_job_records_resolved_resolution_and_model_request_uses_it(self):
        prior_jobs = dict(edit_jobs._runtime)
        prior_provider = dict(ai_provider._runtime)
        try:
            with tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                reference = root / "references" / "b1b2c3d4e5f6" / "reference.png"
                reference.parent.mkdir(parents=True)
                reference.write_bytes(png_bytes())
                document = EditDocument(
                    document_id="a1b2c3d4e5f6", name="原图", width=3200, height=2400,
                    reviewed=True, slots=[EditSlot(slot_id="SLOT_01", name="区域", bbox=(0, 0, 1600, 1200))],
                )
                original = root / "documents" / document.document_id / "original.png"
                original.parent.mkdir(parents=True)
                Image.new("RGB", (3200, 2400), "white").save(original)

                def package(_document, _original, _references, _mode, output):
                    output.mkdir(parents=True)
                    (output / "original.png").write_bytes(png_bytes())
                    (output / "submission.json").write_text(
                        json.dumps({"document": document.model_dump(mode="json")}), encoding="utf-8",
                    )
                    return {"groups": [], "expected_calls": 1, "document": document.model_dump(mode="json")}

                edit_jobs.configure_runtime(
                    data_root=lambda: root,
                    artifact_url=lambda path: "/api/atlas/artifacts/" + path.relative_to(root).as_posix(),
                    validate_generation_settings=lambda provider_id, model: {"provider_id": provider_id, "model": model},
                )
                with (
                    patch.object(edit_jobs, "get_document", return_value=document),
                    patch.object(edit_jobs, "prepare_package", side_effect=package),
                    patch.object(edit_jobs.uuid, "uuid4", return_value=SimpleNamespace(hex="c1b2c3d4e5f6")),
                ):
                    job = edit_jobs.prepare_job(PrepareRequest(
                        document_id=document.document_id, version=1, mode="precise",
                        bindings={"SLOT_01": "b1b2c3d4e5f6"}, provider_id="shiying",
                        model="gemini-3-pro-image-preview", resolution="2K", adaptive_resolution=True,
                    ))
                self.assertEqual(job["resolution"], "4K")
                self.assertEqual(job["generation"]["model"], "gemini-3-pro-image-preview")
                self.assertTrue(job["generation"]["adaptive_resolution"])

                provider = {"id": "shiying", "name": "Shiying", "base_url": "https://example.test",
                            "enabled": True, "image_models": ["gemini-3-pro-image-preview"]}
                create_router(
                    data_root=lambda: root,
                    provider=lambda provider_id: provider if provider_id == "shiying" else {},
                    provider_key=lambda provider_id: "test-key" if provider_id == "shiying" else "",
                    providers=lambda: [provider],
                    image_protocol=lambda _provider, _model: "gemini",
                )
                calls = []

                def fake_post(url, **kwargs):
                    calls.append((url, kwargs))
                    return SimpleNamespace(
                        raise_for_status=lambda: None,
                        json=lambda: {"candidates": [{"content": {"parts": [{"inlineData": {
                            "data": base64.b64encode(png_bytes()).decode("ascii"), "mimeType": "image/png",
                        }}]}}]},
                    )

                with patch("canvas_core.atlas.shiyin_bridge.httpx.post", side_effect=fake_post):
                    output = ai_provider.generate(
                        "保持构图", [reference], "4:3", root / "generated", job["generation"],
                    )
                self.assertTrue(output.is_file())
                self.assertEqual(calls[0][1]["json"]["generationConfig"]["imageConfig"],
                                 {"aspectRatio": "4:3", "imageSize": "4K"})
                self.assertIn("gemini-3-pro-image-preview", calls[0][0])
                self.assertEqual(json.loads((output.parent / "manifest.json").read_text(encoding="utf-8"))["resolution"], "4K")
                locator={'box_2d':[200,100,900,800],'positive_points':[[400,500]],'negative_points':[],'confidence':.95}
                with patch('canvas_core.atlas.shiyin_bridge.httpx.post', return_value=SimpleNamespace(
                    status_code=200,
                    raise_for_status=lambda:None,
                    json=lambda:{'candidates':[{'content':{'parts':[{'text':json.dumps(locator)}]}}]},
                )) as request:
                    result=ai_provider.analyze(reference,local_masks.locator_prompt('pants'),response_schema=local_masks.locator_schema())
                self.assertEqual(local_masks.validate_locator(result)['confidence'],.95)
                body=request.call_args.kwargs['json']
                self.assertEqual(body['generationConfig']['responseSchema'],local_masks.locator_schema())
                self.assertIn('gemini-2.5-flash',request.call_args.args[0])
        finally:
            edit_jobs._runtime.clear()
            edit_jobs._runtime.update(prior_jobs)
            ai_provider._runtime.clear()
            ai_provider._runtime.update(prior_provider)


if __name__ == "__main__":
    unittest.main()
