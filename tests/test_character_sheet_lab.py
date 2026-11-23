"""验证上游编译器到图片 API 的编号、布局与输入边界，不调用付费 API。"""
import base64
import importlib.util
import io
from pathlib import Path
import unittest
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
import asyncio

from fastapi import HTTPException
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('character_sheet_lab', ROOT / 'tools/character-sheet-lab/server.py')
lab = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lab)


@unittest.skipUnless(lab.SOURCE.is_dir(), '需按演示 README 拉取上游源代码')
class CharacterSheetContractTests(unittest.TestCase):
    def test_guide_toggle_reindexes_dedicated_references(self):
        refs = [{'url': 'unused', 'role': 'character'}, {'url': 'unused', 'role': 'face'},
                {'url': 'unused', 'role': 'clothing'}]
        off = lab.compile_sheet(lab.SheetRequest(references=refs))
        on = lab.compile_sheet(lab.SheetRequest(references=refs, use_layout=True))
        self.assertEqual([r['role'] for r in off['reference_plan']], ['character', 'face', 'clothing'])
        self.assertEqual([r['role'] for r in on['reference_plan']], ['character', 'layout', 'face', 'clothing'])
        self.assertEqual(on['reference_plan'][-1]['picture_number'], 4)
        self.assertEqual(off['layout'], on['layout'])
        self.assertNotIn('<Picture ', on['prompt'])
        self.assertIn('Reference image 4', on['prompt'])
        self.assertIn('Never convert a photograph to anime', on['prompt'])
        self.assertNotIn('remains unchanged through', on['prompt'])

    def test_all_presets_have_valid_crop_rectangles(self):
        presets = dict(lab.upstream()[2], seven=['face_front','face_left','body_front','body_left','body_back','hands','feet'])
        for name, views in presets.items():
            with self.subTest(preset=name):
                result = lab.compile_sheet(lab.SheetRequest(views=list(views), use_layout=True))
                self.assertEqual(len(result['layout']['panels']), len(views))
                self.assertEqual(lab.render_guide(result).size, tuple(result['layout']['canvas']))
                for panel in result['layout']['panels']:
                    x, y, w, h = panel['rect']
                    self.assertGreater(w, 0)
                    self.assertGreater(h, 0)
                    self.assertGreaterEqual(min(x, y), 0)
                    self.assertLessEqual(x+w, 1.00001)
                    self.assertLessEqual(y+h, 1.00001)

    def test_invalid_views_and_roles_are_rejected_before_generation(self):
        for kwargs in ({'views': []}, {'views': ['unknown']},
                       {'references': [{'url':'unused'}, {'url':'unused', 'role':'identity_swap'}]}):
            with self.subTest(kwargs=kwargs), self.assertRaises(HTTPException):
                lab.compile_sheet(lab.SheetRequest(**kwargs))

    def test_part_requirements_and_garment_only_policy_survive_adapter(self):
        result = lab.compile_sheet(lab.SheetRequest(views=['clothing_front', 'clothing_back'],
                                                   part_prompts={'upper_clothing': 'Keep the mustard patch.'}))
        self.assertIn('Keep the mustard patch.', result['prompt'])
        self.assertEqual(result['state']['clothing_mode'], 'garment')
        self.assertIn('No human', result['prompt'])

    def test_reference_is_validated_without_remote_or_arbitrary_file_access(self):
        for url in ('https://example.com/a.png', 'file:///C:/private.png', '/files/../../private.png'):
            with self.assertRaises((ValueError, OSError)):
                lab.decode_reference(url)
        buffer = io.BytesIO()
        Image.new('RGB', (24, 32), 'white').save(buffer, format='PNG')
        image = lab.decode_reference('data:image/png;base64,' + base64.b64encode(buffer.getvalue()).decode())
        self.assertEqual(image.size, (24, 32))


class PaidTaskRecoveryTests(unittest.IsolatedAsyncioTestCase):
    async def test_same_request_is_not_resubmitted_and_conflicts_are_rejected(self):
        product = SimpleNamespace(get_api_provider=lambda _: {'image_models': ['gemini-3-pro-image-preview']})
        payload = lab.SheetRequest(request_id='a'*32)
        generation = AsyncMock()
        with TemporaryDirectory() as folder, patch.object(lab, 'OUT', Path(folder)), \
                patch.object(lab, 'JOBS', {}), patch.object(lab, 'engine', return_value=product), \
                patch.object(lab, 'generate', generation):
            first = await lab.enqueue(payload.request_id, payload.model, payload)
            second = await lab.enqueue(payload.request_id, payload.model, payload)
            self.assertEqual(first['id'], second['id'])
            conflicting = payload.model_copy(update={'style': 'photo'})
            with self.assertRaises(HTTPException) as error:
                await lab.enqueue(payload.request_id, payload.model, conflicting)
            self.assertEqual(error.exception.status_code, 409)
            with self.assertRaises(HTTPException) as error:
                await lab.enqueue('b'*32, payload.model, payload)
            self.assertEqual(error.exception.status_code, 409)
            await asyncio.sleep(0)
            self.assertEqual(generation.await_count, 1)

    async def test_restart_keeps_request_without_automatic_paid_replay(self):
        product = SimpleNamespace(get_api_provider=lambda _: {'image_models': ['gemini-3-pro-image-preview']})
        payload = lab.SheetRequest(request_id='c'*32)
        generation = AsyncMock()
        with TemporaryDirectory() as folder, patch.object(lab, 'OUT', Path(folder)), \
                patch.object(lab, 'JOBS', {}), patch.object(lab, 'engine', return_value=product), \
                patch.object(lab, 'generate', generation):
            await lab.enqueue(payload.request_id, payload.model, payload)
            await asyncio.sleep(0)
            lab.JOBS.clear()
            recovered = await lab.enqueue(payload.request_id, payload.model, payload)
            self.assertEqual(recovered['status'], 'interrupted')
            self.assertEqual(generation.await_count, 1)


if __name__ == '__main__':
    unittest.main()
