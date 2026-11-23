"""独立演示的分类组合计划器；不改正式画布的双输入协议。"""
import hashlib
import itertools
import json

ROLES = [('target', '目标人物'), ('pose', '参考动作'), ('background', '背景参考'),
         ('top', '上装'), ('bottom', '下装'), ('shoes', '鞋靴'),
         ('outer', '外套'), ('accessory', '配饰'), ('shared', '共享参考')]
CLOTHING = ['top', 'bottom', 'shoes', 'outer', 'accessory']
LABELS = dict(ROLES)


def build(state, assets):
    errors, inputs = [], {}
    groups = state.get('groups') or {}
    for role, label in ROLES:
        group = groups.get(role) or {}
        ids = list(dict.fromkeys(group.get('selected') or [])) if group.get('connected') else []
        inputs[role] = []
        for key in ids:
            asset = assets.get(key)
            if not asset or asset.get('role') != role or key not in (group.get('items') or []):
                errors.append(f'{label}中有无效素材，请重新选择')
                continue
            inputs[role].append({k: asset[k] for k in ['id', 'name', 'role', 'url']})
        if role in {'pose', 'background'} and len(inputs[role]) > 1:
            errors.append(f'{label}只允许选择一张')
    if not inputs['target']:
        errors.append('请启用并连接至少一张目标人物图片')
    active_roles = [role for role in CLOTHING if inputs[role]]
    if not active_roles:
        errors.append('请启用并连接至少一类服装或配饰')
    settings = state.get('settings') or {}
    note = str(settings.get('instruction') or '').strip()
    if len(note) > 2000 or '⟦ref:' in note:
        errors.append('补充要求请控制在2000字内；引用图片请从对应分类输入')
    count = len(inputs['target'])
    for role in active_roles:
        count *= len(inputs[role])
    if count > 100:
        errors.append(f'当前共{count}项；演示单轮最多预览100项，请减少候选素材')
    tasks = []
    if not errors:
        for target in inputs['target']:
            for clothing in itertools.product(*(inputs[role] for role in active_roles)):
                refs = [target, *inputs['pose'], *inputs['background'], *clothing, *inputs['shared']]
                if len(refs) > 14:
                    errors.append('单项参考超过14张，请减少共享参考')
                    break
                if len({ref['id'] for ref in refs}) != len(refs):
                    errors.append('同一素材不能在一项任务中承担多个角色')
                    break
                lines = ['图1是唯一目标人物，保留其人物身份、面部特征、发型、肤色与身形比例。']
                for i, ref in enumerate(refs[1:], 2):
                    role = ref['role']
                    if role == 'pose':
                        lines.append(f'仅参考图{i}的身体动作、手臂与手部、头部和腿部姿态，使图1人物执行该动作；不复制动作参考的人物身份、衣物或背景。')
                    elif role == 'background':
                        lines.append(f'将目标背景统一替换为图{i}的环境，只参考场景，不复制其中人物、服装或动作；使人物与新场景的透视、光线、比例和接触阴影自然匹配。')
                    elif role == 'shared':
                        lines.append(f'图{i}仅为风格、材质和细节补充参考，不覆盖已指定的人物身份、动作、服装或背景。')
                    else:
                        lines.append(f'将图{i}中的{LABELS[role]}应用到图1人物对应部位，只参考指定衣物的颜色、版型、材质和细节，不复制参考人物、身体动作、其他衣物或背景。')
                if not inputs['pose']:
                    lines.append('保留图1人物原有姿态和手的位置。')
                if not inputs['background']:
                    lines.append('保留图1原背景、光线与场景道具。')
                if inputs['pose']:
                    lines.append('在原人物景别基础上适配新动作，完整呈现原画面可见身体；不为局部目标补出画外身体。')
                else:
                    lines.append('保留原人物景别和裁切边界，不扩图、不补全画外身体。')
                lines.append('未指定替换的衣物保持原样，衣物贴合身体，褶皱、解剖与遮挡自然。只输出一张完整照片，无拼贴、分屏或说明文字。')
                if note:
                    lines.append('共同补充要求：' + note)
                prompt = '\n'.join(lines)
                key = hashlib.sha256(json.dumps([r['id'] for r in refs], ensure_ascii=False).encode()).hexdigest()[:20]
                tasks.append({'key': key, 'index': len(tasks), 'target': target,
                              'name': target['name'] + ' · ' + ' + '.join(r['name'] for r in clothing),
                              'refs': refs, 'prompt': prompt})
    return {'valid': not errors, 'errors': list(dict.fromkeys(errors)), 'tasks': tasks,
            'taskCount': len(tasks) if not errors else count,
            'dimensions': [{'role': role, 'label': LABELS[role], 'count': len(inputs[role])}
                           for role in ['target', *active_roles]],
            'pose': bool(inputs['pose']), 'background': bool(inputs['background'])}
