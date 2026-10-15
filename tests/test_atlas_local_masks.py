import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest

import numpy as np
from PIL import Image

from canvas_core.atlas.local_masks import LocatorError, component_runtime_root, inward_alpha, resolve_target, validate_locator


class LocalMaskTests(unittest.TestCase):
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


if __name__=='__main__':unittest.main()
