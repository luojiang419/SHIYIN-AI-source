import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest

import numpy as np
from PIL import Image

from canvas_core.atlas.local_masks import LocatorError, automatic_edit_mask, candidate_mask, component_runtime_root, inward_alpha, resolve_target, validate_locator
from unittest.mock import patch


class LocalMaskTests(unittest.TestCase):
    def test_sam_outline_survives_imprecise_locator_box_within_user_region(self):
        from contextlib import nullcontext
        from unittest.mock import Mock
        from canvas_core.atlas import local_masks
        # SAM 已找齐腰头和裤脚，语言模型的紧框偏小不应再次截断轮廓。
        candidates=np.zeros((1,20,20),np.float32)
        candidates[0,2:18,4:16]=1
        candidates[0,0,0]=1  # 不含正点的独立区域仍应剔除。
        engine=Mock(); engine._device='cpu'
        engine._processor.return_value={k:Mock() for k in ('input_points','input_labels','input_boxes','original_sizes','reshaped_input_sizes')}
        scores=Mock();scores.float.return_value.cpu.return_value.numpy.return_value=np.array([.9])
        from unittest.mock import MagicMock
        outputs=MagicMock();outputs.iou_scores.__getitem__.return_value=scores
        engine._model.return_value=outputs
        engine._processor.image_processor.post_process_masks.return_value=[[Mock()]]
        torch=Mock();torch.inference_mode.return_value=nullcontext()
        torch.sigmoid.return_value.float.return_value.cpu.return_value.numpy.return_value=candidates
        locator={'box_2d':[300,300,700,700],'positive_points':[[500,500]],'negative_points':[],'confidence':.9}
        with patch.object(local_masks,'_model',engine), patch.object(local_masks,'model_path',return_value=Path('fixture')), \
                patch.object(local_masks.importlib,'import_module',return_value=torch):
            mask=local_masks.segment(Image.new('RGB',(40,40)),(10,10,20,20),locator)
        self.assertEqual(mask[12,14],255)
        self.assertEqual(mask[27,25],255)
        self.assertEqual(mask[10,10],0)
        self.assertFalse(mask[:10].any())
        self.assertFalse(mask[:,30:].any())

    def test_model_load_reused_without_any_synthetic_inference(self):
        from canvas_core.atlas import local_masks
        from unittest.mock import Mock
        engine=Mock()
        phases=[]
        with patch.object(local_masks,'model_path',return_value=Path('fixture')) as path, \
                patch.object(local_masks,'_model',None), \
                patch('canvas_core.cutout_engine.SamSegmenter',return_value=engine) as factory:
            local_masks.prepare_model(progress=phases.append)
            local_masks.prepare_model(progress=phases.append)
            factory.assert_called_once_with('fixture')
            engine._load.assert_called_once()
            engine.segment.assert_not_called()
            engine.prepare.assert_not_called()
            path.assert_called_once()
            self.assertEqual(phases,[])
        engine._load.side_effect=RuntimeError('无法读取模型')
        with patch.object(local_masks,'model_path',return_value=Path('fixture')), \
                patch.object(local_masks,'_model',None), \
                patch('canvas_core.cutout_engine.SamSegmenter',return_value=engine):
            with self.assertRaisesRegex(ValueError,'加载失败.*无法读取模型.*尚未提交生图'):
                local_masks.prepare_model()
            self.assertIsNone(local_masks._model)

    def test_frozen_missing_runtime_installs_only_on_demand_and_reuses_ready(self):
        from canvas_core.atlas import local_masks
        from unittest.mock import Mock
        import sys
        with tempfile.TemporaryDirectory() as tmp:
            runtime = Path(tmp)
            model = runtime / 'models' / 'sam-vit-base'
            model.mkdir(parents=True)
            for name in ('config.json', 'model.safetensors', 'preprocessor_config.json'):
                (model / name).write_bytes(b'fixture')
            manager = Mock()
            manager.ensure_now.return_value = True
            bootstrap = SimpleNamespace(CUTOUT_RUNTIME_MANAGER=manager)
            with patch.dict(sys.modules, {'canvas_core.storage_bootstrap': bootstrap}), \
                    patch.object(sys, 'frozen', True, create=True), \
                    patch.object(local_masks, 'component_runtime_root', side_effect=FileNotFoundError):
                self.assertFalse(local_masks.availability()['available'])
                manager.ensure_now.assert_not_called()
            with patch.dict(sys.modules, {'canvas_core.storage_bootstrap': bootstrap}), \
                    patch.object(sys, 'frozen', True, create=True), \
                    patch.object(local_masks, 'component_runtime_root', side_effect=[FileNotFoundError(), runtime, runtime]), \
                    patch.dict('os.environ', {'ATLAS_SAM_MODEL': ''}), patch.object(sys, 'path', list(sys.path)):
                phases=[]
                self.assertEqual(local_masks.model_path(download=True,progress=phases.append), model)
                self.assertEqual(local_masks.model_path(download=True,progress=phases.append), model)
                manager.ensure_now.assert_called_once()
                self.assertEqual(phases,['preparing_component'])

    def test_failed_component_install_preserves_actionable_cause(self):
        from canvas_core.atlas import local_masks
        from unittest.mock import Mock
        import sys
        manager = Mock()
        manager.ensure_now.return_value = False
        manager.status.return_value = {'error': '磁盘空间不足'}
        with patch.dict(sys.modules, {'canvas_core.storage_bootstrap': SimpleNamespace(CUTOUT_RUNTIME_MANAGER=manager)}), \
                patch.object(sys, 'frozen', True, create=True), \
                patch.object(local_masks, 'component_runtime_root', side_effect=FileNotFoundError):
            with self.assertRaisesRegex(ValueError, '磁盘空间不足.*尚未提交生图'):
                local_masks.model_path(download=True)

    def test_incomplete_legacy_runtime_is_repaired_before_model_loading(self):
        from canvas_core.atlas import local_masks
        from canvas_core.person_depth_components import PersonDepthComponentManager
        import sys
        with tempfile.TemporaryDirectory() as tmp:
            manager = PersonDepthComponentManager(Path(tmp),
                manifest_path=Path('canvas_core/cutout_runtime_manifest.json'),
                component_name='cutout-runtime', display_name='test', lan_path='cutout-runtime',
                smoke_runner=lambda *args: None)
            runtime = manager.installations_root / 'legacy-2.0.3'
            runtime.mkdir(parents=True)
            manager.current_path.write_bytes(json.dumps({
                'version': manager.manifest['version'], 'installation': runtime.name,
                'source_label': '旧版安装包迁移'}, ensure_ascii=False).encode('gb18030'))
            # 使用真实旧编码注册文件及真实校验，避免模拟 FileNotFoundError 漏掉组件异常类型。
            def repair():
                for name in manager.manifest['required_paths']:
                    path = runtime / name
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.touch()
                return True
            with patch.dict(sys.modules, {'canvas_core.storage_bootstrap': SimpleNamespace(CUTOUT_RUNTIME_MANAGER=manager)}), \
                    patch.object(sys, 'frozen', True, create=True), \
                    patch.object(sys, 'path', list(sys.path)), \
                    patch.object(manager, 'ensure_now', side_effect=repair) as ensure:
                self.assertFalse(local_masks.availability()['available'])
                ensure.assert_not_called()
                self.assertEqual(local_masks._runtime(download=True), runtime.resolve())
                self.assertEqual(local_masks._runtime(download=True), runtime.resolve())
                ensure.assert_called_once()

    def test_auto_target_does_not_edit_preserved_clothing(self):
        self.assertEqual(resolve_target('auto','只将上衣改为红色，裤子保持原样'),'top')
        self.assertEqual(resolve_target('auto','将裤子改成棕色，保持人物、上衣、手、鞋原样'),'pants')
        self.assertEqual(resolve_target('auto','Keep the shirt, change the jeans to brown'),'pants')
        self.assertEqual(resolve_target('auto','仅改变背景，保持人物和裤子原样'),'region')
        with self.assertRaises(ValueError):resolve_target('auto','将裤子和上衣改成红色')
        self.assertEqual(resolve_target('region','将裤子和上衣改成红色'),'region')

    def test_feather_never_leaks_outside_or_fills_protected_hole(self):
        mask=np.zeros((25,30),np.uint8);mask[:20,:20]=255;mask[6:12,7:13]=0
        alpha=np.asarray(inward_alpha(Image.fromarray(mask),4))
        self.assertTrue(np.all(alpha[mask==0]==0))
        self.assertGreater(int(alpha[0,0]),0)
        self.assertLess(int(alpha[0,0]),255)
        self.assertEqual(int(alpha[16,16]),255)
        with self.assertRaises(ValueError):inward_alpha(Image.new('L',(10,10)),2)

    def test_locator_rejects_ambiguous_invalid_and_outside_positive(self):
        valid={'box_2d':[300,200,900,800],'positive_points':[[400,500],[600,700]],'negative_points':[[400,200]],'confidence':.9}
        self.assertEqual(validate_locator(valid)['positive_points'],[[400.,500.],[600.,700.]])
        for change in [{'confidence':.3},{'box_2d':[800,100,200,900]},{'positive_points':[[50,50]]},{'negative_points':[[float('nan'),200]]},{'box_2d':[0,0,1001,900]}]:
            with self.assertRaises(ValueError):validate_locator({**valid,**change})

    def test_legacy_component_label_encoding_read_only_and_path_guard(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);current=root/'current.json';installations=root/'installations';runtime=installations/'legacy-2.0.3';runtime.mkdir(parents=True)
            record={'version':'1.0.0','installation':'legacy-2.0.3','source_label':'旧安装包迁移'}
            current.write_bytes(json.dumps(record,ensure_ascii=False).encode('gb18030'))
            before=current.read_bytes()
            manager=SimpleNamespace(installation_path=lambda:None,verify_installed=lambda **_:False,current_path=current,
                                    installations_root=installations,manifest={'version':'1.0.0'},selected_variant_id='',
                                    _validate_required_paths=lambda path:None)
            self.assertEqual(component_runtime_root(manager),runtime.resolve())
            self.assertEqual(current.read_bytes(),before)
            record['installation']='../outside';current.write_text(json.dumps(record),encoding='utf8')
            with self.assertRaises(ValueError):component_runtime_root(manager)

    def test_locator_reports_recoverable_failure_for_missing_target_and_bad_schema(self):
        for value in (None, [], {'confidence':.9}, {'box_2d':[0,0,0,0], 'positive_points':[], 'confidence':0}):
            with self.assertRaises(LocatorError) as caught:
                validate_locator(value)
            self.assertEqual(caught.exception.code, 'locator_invalid')
            self.assertIn('尚未提交生图', str(caught.exception))

    def test_automatic_coverage_removes_dark_rim_and_clips_to_user_limits(self):
        # 分割漏了2px黑裤边；仅向内羽化会把原黑色混回，边缘补偿应完整覆盖。
        source=Image.new('RGB',(40,40),'#dddddd')
        pixels=np.asarray(source).copy();pixels[8:32,10:25]=[10,20,30];source=Image.fromarray(pixels)
        model=Image.new('RGB',(40,40),'white')
        outline=np.zeros((40,40),np.uint8);outline[10:30,12:23]=255
        allowed=automatic_edit_mask(Image.fromarray(outline),(8,6,20,30),[(17,17,3,4)])
        alpha=inward_alpha(allowed,2)
        result=np.asarray(Image.composite(model,source,alpha))
        np.testing.assert_array_equal(result[12:28,10],np.full((16,3),255))
        np.testing.assert_array_equal(result[12:28,24],np.full((16,3),255))
        np.testing.assert_array_equal(result[17:21,17:20],pixels[17:21,17:20])
        mask=np.asarray(allowed)>0;outside=mask.copy();outside[6:36,8:28]=False
        self.assertFalse(outside.any())
        np.testing.assert_array_equal(result[~mask],pixels[~mask])

    def test_candidate_shape_check_does_not_expand_preapproved_mask(self):
        outline=np.zeros((40,40),np.uint8);outline[10:30,12:23]=255
        mask=automatic_edit_mask(Image.fromarray(outline),(0,0,40,40),[])
        slightly_wider=outline.copy();slightly_wider[10:30,23]=255
        image=Image.new('RGB',(40,40))
        with patch('canvas_core.atlas.local_masks.segment',return_value=slightly_wider):
            checked=candidate_mask(image,image,(0,0,40,40),mask,{},'pants',[],False,Image.fromarray(outline))
        np.testing.assert_array_equal(np.asarray(checked),np.asarray(mask))
        # 手绘蒙版原样返回，包括孔洞，不应用自动补偿。
        manual=Image.fromarray(outline)
        self.assertIs(candidate_mask(image,image,(0,0,40,40),manual,{},'pants',[],True),manual)


if __name__=='__main__':unittest.main()
