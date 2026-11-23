import copy
import unittest

from planner import ROLES, build


class PlannerTest(unittest.TestCase):
    def setUp(self):
        self.assets = {}
        self.state = {'groups': {}, 'settings': {'instruction': ''}}
        for role, label in ROLES:
            keys = []
            for i in range({'target': 2, 'top': 2, 'bottom': 3}.get(role, 1)):
                key = role + str(i)
                self.assets[key] = {'id': key, 'name': label + str(i), 'role': role, 'url': '/assets/' + key + '.jpg'}
                keys.append(key)
            self.state['groups'][role] = {'items': keys, 'selected': keys, 'connected': role in {'target', 'top', 'bottom'}}

    def test_cartesian_product_and_deterministic_order(self):
        plan = build(self.state, self.assets)
        self.assertTrue(plan['valid'])
        self.assertEqual(12, plan['taskCount'])
        self.assertEqual(12, len({t['key'] for t in plan['tasks']}))
        self.assertEqual(['target0'] * 6 + ['target1'] * 6, [t['target']['id'] for t in plan['tasks']])

    def test_common_pose_and_background_do_not_multiply(self):
        for role in ['pose', 'background']:
            self.state['groups'][role]['connected'] = True
        plan = build(self.state, self.assets)
        self.assertEqual(12, plan['taskCount'])
        for task in plan['tasks']:
            self.assertEqual(['target', 'pose', 'background', 'top', 'bottom'], [r['role'] for r in task['refs']])
            self.assertIn('图3的环境', task['prompt'])
            self.assertNotIn('保留图1原背景', task['prompt'])

    def test_background_number_without_pose(self):
        self.state['groups']['background']['connected'] = True
        task = build(self.state, self.assets)['tasks'][0]
        self.assertIn('图2的环境', task['prompt'])
        self.assertIn('原有姿态', task['prompt'])

    def test_disconnect_retains_materials_but_reduces_product(self):
        self.state['groups']['bottom']['connected'] = False
        plan = build(self.state, self.assets)
        self.assertEqual(4, plan['taskCount'])
        self.assertTrue(all('bottom' not in [r['role'] for r in t['refs']] for t in plan['tasks']))
        self.assertEqual(3, len(self.state['groups']['bottom']['items']))

    def test_single_role_rejects_multiple_images(self):
        self.assets['background1'] = dict(self.assets['background0'], id='background1')
        self.state['groups']['background'] = {'items': ['background0', 'background1'], 'selected': ['background0', 'background1'], 'connected': True}
        self.assertFalse(build(self.state, self.assets)['valid'])

    def test_missing_or_misclassified_assets_block_submission(self):
        self.state['groups']['top']['selected'] = ['target0']
        self.assertFalse(build(self.state, self.assets)['valid'])

    def test_no_target_or_clothing_blocks_submission(self):
        self.state['groups']['target']['connected'] = False
        self.assertFalse(build(self.state, self.assets)['valid'])
        self.state['groups']['target']['connected'] = True
        for role in ['top', 'bottom']:
            self.state['groups'][role]['connected'] = False
        self.assertFalse(build(self.state, self.assets)['valid'])

    def test_shared_references_are_attachments_not_dimensions(self):
        self.state['groups']['shared']['connected'] = True
        plan = build(self.state, self.assets)
        self.assertEqual(12, plan['taskCount'])
        self.assertTrue(all(t['refs'][-1]['role'] == 'shared' for t in plan['tasks']))

    def test_preservation_and_note_are_compiled_once(self):
        self.state['settings']['instruction'] = '保持自然光线'
        plan = build(self.state, self.assets)
        self.assertEqual(1, plan['tasks'][0]['prompt'].count('共同补充要求：保持自然光线'))
        self.assertIn('保留图1原背景', plan['tasks'][0]['prompt'])

    def test_build_is_read_only(self):
        before = copy.deepcopy(self.state)
        build(self.state, self.assets)
        self.assertEqual(before, self.state)


if __name__ == '__main__':
    unittest.main()
