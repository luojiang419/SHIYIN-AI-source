import asyncio
import json
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

import main
from canvas_core.video_prompt_adapter import (
    SEMANTIC_EQUIVALENCE_CONTRACT, adaptation_message, build_adaptation_system,
    needs_video_prompt_adaptation, target_profile, validate_adapted_prompt,
)
from canvas_core.video_prompt_registry import PROFILES, registered_profile


H3 = 'integrated_multimodal_description:\nA woman walks left and says <d>[Chinese]你好</d>.\noverall_soundscape:\nFootsteps.\nnon_diegetic_music:\nN/A'
ADAPTED = '女子向左走，镜头跟随，她说“你好”，脚步声清晰，无配乐。'


@pytest.fixture
def service(monkeypatch):
    llm = AsyncMock(return_value={'text': ADAPTED})
    monkeypatch.setattr(main, 'canvas_llm', llm)
    monkeypatch.setattr(main, 'configured_image_prompt_optimizer_route', lambda *args: {
        'provider_id': 'assistant', 'model': 'test-chat',
    })
    monkeypatch.setattr(main, 'get_api_provider', lambda provider_id, **_kwargs: {
        'id': provider_id, 'protocol': provider_id,
    })
    return llm


@pytest.mark.parametrize('provider,model,expected', [
    ('kling-cli', 'kling-v3-omni', 'kling-omni'),
    ('gateway', 'Kling VIDEO 3.0', 'kling'),
    ('jimeng', 'video-3.0', 'generic'),
    ('jimeng', 'seedance2.0_vip', 'seedance'),
    ('gateway', 'doubao-seedance-2-0', 'seedance'),
    ('gateway', 'doubao-seedance-2-0-260128', 'seedance'),
    ('gateway', 'seedance2.5', 'seedance-2.5'),
    ('gateway', 'seedance2.5_vip', 'seedance-2.5'),
    ('gateway', 'doubao-seedance-2-5-pro-260901', 'seedance-2.5'),
    ('gateway', 'seedance-1.0-pro', 'generic'),
    ('gateway', 'seedance-2.50-pro', 'generic'),
    ('linkfox', '海螺2.3', 'generic'),
    ('linkfox', 'wan2.6', 'generic'),
    ('linkfox', 'HappyHorse', 'generic'),
    ('gateway', 'veo3', 'generic'),
])
def test_target_model_profiles(provider, model, expected):
    assert target_profile(provider, model) == expected


def test_detection_includes_old_six_section_prompts_and_source_metadata():
    assert needs_video_prompt_adaptation('retention_analysis: ...', 'jimeng', '')
    assert needs_video_prompt_adaptation('资产映射：图1\n<Subject 1> runs', 'kling-cli', '')
    assert needs_video_prompt_adaptation('A woman walks.', 'jimeng', '', 'MiniMax H3')
    assert not needs_video_prompt_adaptation(H3, 'gateway', 'MiniMax H3')
    assert not needs_video_prompt_adaptation('A woman walks.', 'jimeng', '')


def test_only_core_model_families_have_specialized_skills():
    assert set(PROFILES) == {'minimax-h3', 'kling-cli', 'kling-linkfox', 'seedance', 'seedance-2.5'}
    for model in ('海螺2.3', 'wan2.6', 'HappyHorse', 'veo3-fast', 'unknown-video'):
        assert registered_profile('linkfox', model) == 'generic'
        skill, profile = main._video_prompt_skill('linkfox', model)
        assert profile == 'generic'
        assert '通用视频提示词规范' in skill
        assert '通用视频模型' in build_adaptation_system(model, 2000)


@pytest.mark.parametrize('profile,required', [
    ('minimax-h3', '三字段或六字段模式'),
    ('kling-omni', '<<<image_N>>> / <<<video_N>>>'),
    ('kling', '不得输出 Omni 标签'),
    ('kling-linkfox', '不得伪造三角括号主体绑定'),
    ('seedance', '优先相对节拍'),
    ('seedance-2.5', '只在用户原文已有数字时间段'),
    ('generic', '不得输出 H3 字段/XML'),
])
def test_all_targets_share_semantic_equivalence_and_keep_their_own_format(profile, required):
    system = build_adaptation_system(profile, 7000)
    assert SEMANTIC_EQUIVALENCE_CONTRACT in system
    assert required in system
    for invariant in ('素材与身份', '首尾状态与空间', '动作与物理', '摄影与光影', '声音与文字', '叙事与约束'):
        assert invariant in system


@pytest.mark.parametrize('provider,model,prompt', [
    ('minimax-h3', 'MiniMax H3', H3),
    ('jimeng', 'video-3.0', '女子走向门口'),
])
def test_unchanged_requests_do_not_call_optimizer(service, provider, model, prompt):
    payload = main.CanvasVideoRequest(prompt=prompt, provider_id=provider, model=model)
    prepared, info = asyncio.run(main.prepare_video_generation_prompt(payload, {'protocol': provider}))
    assert prepared is payload
    assert info == {}
    service.assert_not_awaited()


@pytest.mark.parametrize('provider,model,profile', [
    ('kling-cli', 'kling-v3-omni', 'kling-omni'),
    ('jimeng', 'seedance2.0_vip', 'seedance'),
    ('gateway', 'veo3', 'generic'),
])
def test_sync_endpoint_sends_adapted_prompt_and_keeps_original(service, monkeypatch, provider, model, profile):
    upstream = AsyncMock(return_value={'videos': ['/output/test.mp4'], 'request': {'command': 'video'}})
    monkeypatch.setattr(main, 'generate_canvas_video', upstream)
    payload = main.CanvasVideoRequest(prompt=H3, provider_id=provider, model=model, duration=8)
    result = asyncio.run(main.canvas_video(payload))
    sent = upstream.await_args.args[0]
    assert sent.prompt == ADAPTED
    assert sent.duration == 8
    assert payload.prompt == H3
    assert result['request']['original_prompt'] == H3
    assert result['request']['prompt'] == ADAPTED
    assert result['request']['prompt_adaptation']['profile'] == profile
    assert result['request']['command'] == 'video'
    request = service.await_args.args[0]
    assert not request.web_search
    assert request.images == []
    assert json.loads(request.message)['generation_settings']['duration'] == 8
    assert json.loads(request.message)['generation_settings']['source_model'] == ''


def test_h3_longer_than_kling_limit_is_converted_before_limit_check(service):
    original = H3.replace('A woman', 'A detailed scene. ' * 210 + 'A woman')
    assert len(original) > main.video_prompt_limit('kling-cli', '')
    payload = main.CanvasVideoRequest(prompt=original, provider_id='kling-cli')
    prepared, info = asyncio.run(main.prepare_video_generation_prompt(payload, {'protocol': 'kling-cli'}))
    assert prepared.prompt == ADAPTED
    assert info['original_prompt'] == original


def test_invalid_result_is_repaired_once(service):
    service.side_effect = [{'text': H3}, {'text': ADAPTED}]
    prepared, info = asyncio.run(main.prepare_video_generation_prompt(
        main.CanvasVideoRequest(prompt=H3, provider_id='jimeng'), {'protocol': 'jimeng'}))
    assert prepared.prompt == ADAPTED
    assert info['prompt_adaptation']['attempts'] == 2
    assert '上次校验失败' in service.await_args.args[0].message


@pytest.mark.parametrize('bad', ['', H3, '女子走开。', ADAPTED * 1000],
                         ids=['empty', 'h3', 'missing-no-music', 'too-long'])
def test_invalid_conversion_retries_then_submits_best_effort(service, monkeypatch, bad):
    service.return_value = {'text': bad}
    upstream = AsyncMock(return_value={'videos': ['/output/test.mp4'], 'request': {}})
    monkeypatch.setattr(main, 'generate_canvas_video', upstream)
    result = asyncio.run(main.canvas_video(main.CanvasVideoRequest(prompt=H3, provider_id='kling-cli')))
    submitted = upstream.await_args.args[0]
    assert service.await_count == 3
    assert upstream.await_count == 1
    assert submitted.prompt == H3
    assert len(submitted.prompt) <= main.video_prompt_limit('kling-cli', '')
    assert result['request']['prompt_adaptation']['status'] == 'fallback'
    assert result['request']['prompt_adaptation']['validation_warning']


def test_invalid_h3_structure_retries_then_submits_best_effort(service, monkeypatch):
    invalid_h3 = 'integrated_multimodal_description:\nA woman walks left.'
    service.return_value = {'text': invalid_h3}
    upstream = AsyncMock(return_value={'videos': ['/output/h3.mp4'], 'request': {}})
    monkeypatch.setattr(main, 'generate_canvas_video', upstream)
    payload = main.CanvasVideoRequest(
        prompt='A woman walks left.', provider_id='minimax-h3', model='MiniMax H3',
        auto_adapt_prompt=True,
    )

    result = asyncio.run(main.canvas_video(payload))

    submitted = upstream.await_args.args[0]
    assert service.await_count == 3
    assert submitted.prompt == payload.prompt
    assert result['request']['prompt_adaptation']['status'] == 'fallback'
    assert '缺少必需字段' in result['request']['prompt_adaptation']['validation_warning']


@pytest.mark.parametrize('original,adapted', [
    ('Sign reading "FRESH LOCAL ORANGES,".', 'Sign reading "FRESH LOCAL ORANGES".'),
    ('Sign reading "FRESH LOCAL ORANGES.".', 'Sign reading "Fresh Local Oranges".'),
    (H3, '女子说“再见”，无配乐。'),
    (H3, '女子走开，无配乐。'),
])
def test_literal_differences_do_not_block_video_submission(service, monkeypatch, original, adapted):
    monkeypatch.setattr(main, 'VIDEO_PROMPT_ADAPT_CACHE', {})
    service.return_value = {'text': adapted}
    upstream = AsyncMock(return_value={'videos': ['/output/test.mp4']})
    monkeypatch.setattr(main, 'generate_canvas_video', upstream)
    payload = main.CanvasVideoRequest(prompt=original, provider_id='jimeng', auto_adapt_prompt=True)
    asyncio.run(main.canvas_video(payload))
    service.assert_awaited_once()
    upstream.assert_awaited_once()
    assert upstream.await_args.args[0].prompt == adapted
    assert payload.prompt == original


@pytest.mark.parametrize('failure', [TimeoutError(), HTTPException(401, 'invalid key'), ConnectionError()])
def test_service_failure_submits_original_to_video_upstream(service, monkeypatch, failure):
    service.side_effect = failure
    upstream = AsyncMock(return_value={'videos': ['/output/original.mp4']})
    monkeypatch.setattr(main, 'generate_canvas_video', upstream)
    result = asyncio.run(main.canvas_video(main.CanvasVideoRequest(prompt=H3, provider_id='jimeng')))
    assert upstream.await_args.args[0].prompt == H3
    assert result['request']['prompt_adaptation']['status'] == 'fallback'
    upstream.assert_awaited_once()


def test_missing_optimizer_submits_original_to_video(monkeypatch, service):
    monkeypatch.setattr(main, 'configured_image_prompt_optimizer_route', lambda *args: None)
    upstream = AsyncMock(return_value={'videos': ['/output/original.mp4']})
    monkeypatch.setattr(main, 'generate_canvas_video', upstream)
    result = asyncio.run(main.canvas_video(main.CanvasVideoRequest(prompt=H3, provider_id='jimeng')))
    assert upstream.await_args.args[0].prompt == H3
    assert result['request']['prompt_adaptation']['status'] == 'fallback'
    upstream.assert_awaited_once()
    service.assert_not_awaited()


def test_missing_source_asset_fails_before_conversion(service):
    with pytest.raises(HTTPException) as error:
        asyncio.run(main.canvas_video(main.CanvasVideoRequest(prompt=H3 + '\n<Picture 2>', provider_id='jimeng')))
    assert '未提交的图片2' in error.value.detail
    service.assert_not_awaited()


def test_reference_roles_and_subject_numbers_do_not_get_reindexed():
    message = json.loads(adaptation_message('<Subject 3> from <Picture 1>', 'seedance', [
        {'url': '/ref.png', 'role': 'first_frame', 'role_label': '演员'},
        {'url': '/end.png', 'role': 'last_frame'},
    ], ['video'], ['audio'], {'duration': 10}))
    assert message['reference_manifest'][0] == {
        'tag': '图片1', 'source': '<Picture 1>', 'source_aliases': ['图片1', '<<<image_1>>>', '[Image1]'], 'role': 'first_frame', 'label': '演员'}
    assert message['reference_manifest'][1]['role'] == 'last_frame'
    assert message['reference_manifest'][-1]['tag'] == '音频1'
    assert message['target_profile'] == 'seedance'
    assert '<Subject 3>' in message['original_prompt']
    assert SEMANTIC_EQUIVALENCE_CONTRACT in main.video_prompt_polish_system_prompt('gateway', 'seedance2.5')
    assert SEMANTIC_EQUIVALENCE_CONTRACT in main._video_auto_parse_system_prompt('gateway', 'seedance2.5', '')


def test_seedance_2_skill_contains_official_task_and_prompt_rules():
    skill, profile = main._video_prompt_skill('linkfox', 'seedance2.0')
    assert profile == 'seedance'
    assert len(skill) > 4000
    for required in ('全模态参考', '编辑视频', '延长或补全视频', '主体定义与素材绑定',
                     '分镜与时间层', '一个镜头尽量只指定一种主要运镜', '声音、台词和文字',
                     '不要强制写 `0–3秒`', 'LinkFox 当前图转视频接口只提交图片'):
        assert required in skill
    system = main.video_prompt_polish_system_prompt('linkfox', 'seedance2.0')
    assert skill in system
    assert '复杂内容使用镜头1、镜头2等相对时序' in system
    assert '整体保持简洁，通常 1-4 句即可' not in system
    reference_context, _, _ = main.video_prompt_reference_manifest('seedance', 2, 0)
    auto_parse = main._video_auto_parse_system_prompt('linkfox', 'seedance2.0', reference_context)
    assert '官方规范引用就是图片1、图片2、视频1、音频1' in auto_parse
    assert '禁止残留‘图1’‘图片2’‘视频1’' not in auto_parse


def test_seedance_25_skill_contains_official_task_and_prompt_rules():
    skill, profile = main._video_prompt_skill('gateway', 'doubao-seedance-2-5-pro-260901')
    assert profile == 'seedance-2.5'
    assert len(skill) > 5000
    for required in ('name: sd25-pe', '参数分离', '最多 50 份参考素材', '多素材生成',
                     '白模参考与渲染', '宫格分镜与故事板', '以@图片1至@图片N的顺序作为关键帧',
                     '长视频与时间段', '视频编辑', '声音编辑', '视频延长'):
        assert required in skill
    system = main.video_prompt_polish_system_prompt('gateway', 'seedance2.5')
    assert skill in system
    assert '仅有节点时长时使用无数字阶段组织' in system
    assert '复杂内容使用镜头1、镜头2等相对时序' not in system
    reference_context, _, _ = main.video_prompt_reference_manifest('seedance-2.5', 2, 1)
    assert '图片1' in reference_context and '视频1' in reference_context
    auto_parse = main._video_auto_parse_system_prompt('gateway', 'seedance2.5', reference_context)
    assert 'Seedance 2.5 的官方规范引用就是图片1、图片2、视频1、音频1' in auto_parse
    assert '禁止残留‘图1’‘图片2’‘视频1’' not in auto_parse


@pytest.mark.parametrize('text,profile,error', [
    ('<<<image_1>>> 中的女人说“你好”，无配乐', 'kling-omni', ''),
    ('图片1中的女人说“你好”，无配乐', 'seedance', ''),
    ('图片1中的女人说“你好”，无配乐', 'seedance-2.5', ''),
    ('图片10中的女人说“你好”，无配乐', 'seedance', '遗漏'),
    ('图片1和图片2中的女人说“你好”，无配乐', 'seedance', '不存在'),
    ('<<<image_1>>> <<<element_1>>> 说“你好”，无配乐', 'kling-omni', '不支持'),
    ('<<<image_1>>> 中的女人说“你好”', 'kling-omni', '无配乐'),
    ('图片1中的女人说“你好”，无配乐', 'generic', ''),
    ('[Image1]中的女人说“你好”，无配乐', 'generic', 'HappyHorse'),
])
def test_reference_and_audio_validation(text, profile, error):
    result = validate_adapted_prompt(text, H3, profile, {'image': 1, 'video': 0, 'audio': 0}, 2500)
    assert error in result if error else result == ''


def test_no_subtitle_intent_must_survive_cross_model_translation():
    original = '图片1中的女人说“你好”，无配乐，不要字幕。'
    counts = {'image': 1, 'video': 0, 'audio': 0}
    missing = '图片1中的女人说“你好”，无配乐。'
    assert '无字幕' in validate_adapted_prompt(missing, original, 'seedance-2.5', counts, 2000)
    kept = '图片1中的女人说“你好”，无配乐，不要字幕。'
    assert validate_adapted_prompt(kept, original, 'seedance-2.5', counts, 2000) == ''


@pytest.fixture
def task_store(monkeypatch):
    monkeypatch.setattr(main, 'CANVAS_VIDEO_TASKS', {})
    monkeypatch.setattr(main, 'ensure_canvas_video_tasks_loaded', lambda: None)
    monkeypatch.setattr(main, 'write_canvas_video_tasks_locked', lambda *args: None)
    monkeypatch.setattr(main, 'start_canvas_video_task_runner', lambda *args: None)
    monkeypatch.setattr(main, 'current_account_id', lambda: 'admin')


def test_persistent_endpoint_adapts_once_and_stores_request(service, task_store, monkeypatch):
    upstream = AsyncMock(return_value={'upstream_task_id': 'upstream-1'})
    monkeypatch.setattr(main, 'submit_canvas_video_upstream', upstream)
    payload = main.CanvasVideoTaskRequest(prompt=H3, provider_id='kling-cli', model='kling-v3-omni', task_id='canvas_video_adapt')
    first = asyncio.run(main.create_canvas_video_task(payload))
    second = asyncio.run(main.create_canvas_video_task(payload))
    assert first['request']['prompt'] == ADAPTED
    assert first['request']['original_prompt'] == H3
    assert first['status'] == second['status'] == 'running'
    service.assert_awaited_once()
    upstream.assert_awaited_once()
    assert upstream.await_args.args[0].prompt == ADAPTED


def test_cancel_during_adaptation_prevents_paid_submission(service, task_store, monkeypatch):
    task_id = 'canvas_video_cancel_adapt'
    async def convert(request):
        main.CANVAS_VIDEO_TASKS[task_id]['cancel_requested'] = True
        main.CANVAS_VIDEO_TASKS[task_id]['status'] = 'canceled'
        return {'text': ADAPTED}
    service.side_effect = convert
    upstream = AsyncMock()
    monkeypatch.setattr(main, 'submit_canvas_video_upstream', upstream)
    result = asyncio.run(main.create_canvas_video_task(main.CanvasVideoTaskRequest(
        prompt=H3, provider_id='kling-cli', task_id=task_id)))
    assert result['status'] == 'canceled'
    upstream.assert_not_awaited()


def test_duplicate_during_conversion_does_not_submit_twice(service, task_store, monkeypatch):
    upstream = AsyncMock(return_value={'upstream_task_id': 'upstream-1'})
    monkeypatch.setattr(main, 'submit_canvas_video_upstream', upstream)
    async def scenario():
        entered, release = asyncio.Event(), asyncio.Event()
        async def convert(request):
            entered.set()
            await release.wait()
            return {'text': ADAPTED}
        service.side_effect = convert
        payload = main.CanvasVideoTaskRequest(prompt=H3, provider_id='kling-cli', task_id='canvas_video_duplicate')
        first = asyncio.create_task(main.create_canvas_video_task(payload))
        await entered.wait()
        second = await main.create_canvas_video_task(payload)
        assert second['status'] == 'submitting'
        release.set()
        await first
    asyncio.run(scenario())
    upstream.assert_awaited_once()
    service.assert_awaited_once()


@pytest.mark.parametrize('model,text', [
    ('kling-v3-omni', '<<<image_1>>> 中的主体1说“你好”，无配乐。'),
    ('kling-video-v3_0', '图片1中的主体1说“你好”，无配乐。'),
])
def test_kling_cli_preserves_validated_prompt_verbatim(service, monkeypatch, model, text):
    from types import SimpleNamespace
    captured = {}
    class FakeKling:
        def __init__(self, env):
            pass
        def capabilities(self):
            return {'image_to_video': [{'model': model, 'arguments': []}]}
        def submit(self, **kwargs):
            captured.update(kwargs)
            return {'generation_id': 'test'}
    service.return_value = {'text': text}
    monkeypatch.setattr(main, 'resolve_kling_cli', lambda: SimpleNamespace(is_ready=True))
    monkeypatch.setattr(main, 'KlingCliService', FakeKling)
    monkeypatch.setattr(main, 'kling_cli_reference_value', lambda *args: 'local-ref.png')
    payload = main.CanvasVideoRequest(prompt=H3, provider_id='kling-cli', model=model,
                                      images=[main.AIReference(url='/ref.png')])
    async def scenario():
        prepared, _ = await main.prepare_video_generation_prompt(payload, {'protocol': 'kling-cli'})
        await main.invoke_kling_cli_video(prepared, submit_only=True)
        assert '_prompt_adapted' not in prepared.model_dump()
    asyncio.run(scenario())
    assert captured['prompt'] == text
    assert '<<<element_1>>>' not in captured['prompt']


def test_flash_omni_adaptation_preserves_video_reference_and_native_numbering(service, monkeypatch):
    service.return_value = {'text': '图片1中的人物按照视频1转身，无配乐。'}
    frames = AsyncMock()
    monkeypatch.setattr(main, 'video_reference_to_frame_data_urls', frames)
    payload = main.CanvasVideoRequest(prompt='让<Picture 1>中的人物按照<Video 1>转身', provider_id='kling-cli', model='kling-video-v4_0_flash', auto_adapt_prompt=True, images=[main.AIReference(url='https://example.test/actor.png')], videos=['https://example.test/motion.mp4'])
    prepared, info = asyncio.run(main.prepare_video_generation_prompt(payload, {'protocol': 'kling-cli'}))
    assert prepared.videos == payload.videos
    assert prepared.images == payload.images
    assert prepared.prompt == '图片1中的人物按照视频1转身，无配乐。'
    assert info['prompt_adaptation']['profile'] == 'kling-omni-ref'
    frames.assert_not_awaited()


def test_persistent_adaptation_validation_failure_still_submits_video(service, task_store, monkeypatch):
    service.return_value = {'text': ''}
    upstream = AsyncMock(return_value={'upstream_task_id': 'upstream-best-effort', 'status': 'queued'})
    monkeypatch.setattr(main, 'submit_canvas_video_upstream', upstream)
    result = asyncio.run(main.create_canvas_video_task(main.CanvasVideoTaskRequest(
        prompt=H3, provider_id='kling-cli', task_id='canvas_video_best_effort_adapt')))
    submitted = upstream.await_args.args[0]
    assert result['status'] == 'running'
    assert result['upstream_task_id'] == 'upstream-best-effort'
    assert result['request']['prompt_adaptation']['status'] == 'fallback'
    assert submitted.prompt == H3
    assert service.await_count == 3
    upstream.assert_awaited_once()


@pytest.mark.parametrize('failure', ['missing', 'auth', 'invalid-config'])
def test_persistent_video_fallback_keeps_original_and_references(service, task_store, monkeypatch, failure):
    if failure == 'missing':
        monkeypatch.setattr(main, 'configured_image_prompt_optimizer_route', lambda *args: None)
    elif failure == 'invalid-config':
        def invalid(*args):
            raise HTTPException(400, 'invalid assistant configuration')
        monkeypatch.setattr(main, 'configured_image_prompt_optimizer_route', invalid)
    else:
        service.side_effect = HTTPException(401, 'invalid assistant key')
    upstream = AsyncMock(return_value={'upstream_task_id': 'original-task', 'status': 'queued'})
    monkeypatch.setattr(main, 'submit_canvas_video_upstream', upstream)
    payload = main.CanvasVideoTaskRequest(
        prompt='图片1中的人物转身，无配乐。', provider_id='minimax-h3', model='MiniMax H3',
        auto_adapt_prompt=True, task_id='canvas_video_original_' + failure,
        images=[main.AIReference(url='/person.png', role='first_frame')],
        videos=['/motion.mp4'], audios=['/audio.wav'],
    )
    result = asyncio.run(main.create_canvas_video_task(payload))
    upstream.assert_awaited_once()
    sent = upstream.await_args.args[0]
    assert sent.prompt == payload.prompt
    assert sent.images == payload.images
    assert sent.videos == payload.videos
    assert sent.audios == payload.audios
    assert result['status'] == 'running'
    assert result['request']['original_prompt'] == payload.prompt
    assert result['request']['prompt_adaptation']['status'] == 'fallback'
    if failure != 'auth':
        service.assert_not_awaited()


def test_video_fallback_still_enforces_model_length_limit(service, monkeypatch):
    monkeypatch.setattr(main, 'configured_image_prompt_optimizer_route', lambda *args: None)
    upstream = AsyncMock()
    monkeypatch.setattr(main, 'generate_canvas_video', upstream)
    payload = main.CanvasVideoRequest(
        prompt='原始需求' * 1000, provider_id='kling-cli', auto_adapt_prompt=True,
    )
    with pytest.raises(HTTPException) as error:
        asyncio.run(main.canvas_video(payload))
    assert error.value.status_code == 422
    assert '2500' in error.value.detail
    upstream.assert_not_awaited()


def test_video_cancellation_does_not_fallback_to_paid_generation(service, monkeypatch):
    service.side_effect = asyncio.CancelledError()
    upstream = AsyncMock()
    monkeypatch.setattr(main, 'generate_canvas_video', upstream)
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(main.canvas_video(main.CanvasVideoRequest(prompt=H3, provider_id='jimeng')))
    upstream.assert_not_awaited()


def test_video_agent_recovers_transport_and_repairs_reference_before_one_submission(service, monkeypatch):
    original = '让图1中的女子沿石阶走下。'
    candidate = H3.replace('A woman', 'The woman in <Picture 1> from <Video 1>')
    service.side_effect = [HTTPException(524, 'gateway timeout'), {'text': H3}, {'text': candidate}]
    upstream = AsyncMock(return_value={'upstream_task_id': 'provider-job'})
    monkeypatch.setattr(main, 'submit_canvas_video_upstream', upstream)
    monkeypatch.setattr(main, 'run_canvas_video_task', AsyncMock())
    monkeypatch.setattr(main, 'CANVAS_VIDEO_TASKS', {})
    monkeypatch.setattr(main, 'CANVAS_VIDEO_TASK_RUNNERS', {})
    monkeypatch.setattr(main, 'ensure_canvas_video_tasks_loaded', lambda: None)
    writes = []
    monkeypatch.setattr(main, 'write_canvas_video_tasks_locked', lambda task: writes.append(task.get('message')))
    monkeypatch.setattr(main, 'VIDEO_PROMPT_ADAPT_CACHE', {})
    resize = []
    monkeypatch.setattr(main, 'media_reference_to_url', lambda url, max_image_size: resize.append(max_image_size) or url)
    payload = main.CanvasVideoTaskRequest(
        task_id='canvas_video_agent_recovery', prompt=original, provider_id='youyun-h3', model='MiniMax-H3',
        prompt_agent=True, auto_adapt_prompt=True, images=[main.AIReference(url='https://example.test/actor.png')],
        videos=['/assets/motion.mp4'],
    )
    monkeypatch.setattr(main, 'is_youyun_h3_provider', lambda provider: provider['id'] == 'youyun-h3')

    async def run():
        started = await main.create_canvas_video_task(payload)
        assert started['status'] == 'submitting'
        assert started['request']['prompt'] == original
        upstream.assert_not_awaited()
        duplicate = await main.create_canvas_video_task(payload)
        assert duplicate['id'] == started['id']
        await main.CANVAS_VIDEO_TASK_RUNNERS[payload.task_id]
        return await main.get_canvas_video_task(payload.task_id)

    task = asyncio.run(run())
    assert service.await_count == 3
    assert resize == [768, 768]
    assert all(call.args[0].images == ['https://example.test/actor.png'] for call in service.await_args_list)
    assert all(call.args[0].videos == [] for call in service.await_args_list)
    assert '上次校验失败' in service.await_args.args[0].message
    assert any('响应超时' in str(message) for message in writes)
    assert any('遗漏参考素材' in str(message) for message in writes)
    upstream.assert_awaited_once()
    assert upstream.await_args.args[0].prompt == candidate
    assert task['request']['original_prompt'] == original
    assert task['request']['prompt_adaptation']['attempts'] == 3
    assert payload.prompt == original


def test_video_agent_surfaces_final_timeout_without_submitting_original(service, monkeypatch):
    service.side_effect = TimeoutError()
    upstream = AsyncMock()
    monkeypatch.setattr(main, 'generate_canvas_video', upstream)
    payload = main.CanvasVideoRequest(prompt='主体走向窗边。', provider_id='jimeng', prompt_agent=True, auto_adapt_prompt=True)
    with pytest.raises(HTTPException, match='未提交视频.*响应超时'):
        asyncio.run(main.canvas_video(payload))
    assert service.await_count == 3
    upstream.assert_not_awaited()


def test_video_agent_without_text_can_plan_audio_only(service, monkeypatch):
    service.return_value = {'text': '以音频1的节奏编排主体由远及近的连续运镜。'}
    monkeypatch.setattr(main, 'VIDEO_PROMPT_ADAPT_CACHE', {})
    payload = main.CanvasVideoRequest(
        provider_id='gateway', prompt_agent=True, auto_parse_media=True, audios=['/assets/audio.wav'],
    )
    prepared, info = asyncio.run(main.prepare_video_generation_prompt(payload, {'protocol': 'gateway'}))
    assert info['prompt_adaptation']['status'] == 'adapted'
    assert prepared.audios == payload.audios
    assert '音频1' in prepared.prompt
    assert payload.prompt == ''


def test_frontend_shared_submission_contract_runs_in_node():
    import subprocess
    script = r'''
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const context = {window:{}};
vm.runInNewContext(fs.readFileSync('static/js/canvas-film-nodes.js','utf8'),context);
const prepare = context.window.CanvasFilmNodes.videoPromptSubmission;
const node = {prompt:'A woman walks.',visionProvider:'assistant',visionModel:'model'};
prepare(node,{prompt:node.prompt,provider_id:'minimax-h3',model:'MiniMax H3'});
const result = prepare(node,{prompt:node.prompt,provider_id:'jimeng',model:'video-3.0'});
assert.equal(result.prompt_source_model,'MiniMax H3');
assert.equal(result.prompt_agent,true);
assert.equal(result.prompt_optimizer_provider,'assistant');
assert.equal(node.prompt,'A woman walks.');
assert.equal(prepare({promptWebSearch:true},{prompt:'',images:[{url:'/ref.png'}]}).auto_parse_media,true);
assert.equal(prepare({promptWebSearch:true},{prompt:'A woman walks.'}).prompt_web_search,true);
const old = {prompt:'旧输出',videoPromptTaskResult:{source:'原始提示词',result:'旧输出'},_videoPromptExternalSnapshot:'外部文本'};
context.window.CanvasFilmNodes.restoreOriginalVideoPrompt(old);
assert.equal(old.prompt,'原始提示词');
assert.equal(old._videoPromptExternalSnapshot,undefined);
const edited = {prompt:'用户手动修改',videoPromptTaskResult:{source:'原始提示词',result:'旧输出'}};
context.window.CanvasFilmNodes.restoreOriginalVideoPrompt(edited);
assert.equal(edited.prompt,'用户手动修改');
assert.equal(prepare(node,{prompt:'new prompt',provider_id:'jimeng'}).prompt_source_model,'');
assert.equal(prepare(node,{prompt:node.prompt,provider_id:'kling-cli'}).prompt_source_model,'MiniMax H3');
prepare(node,{prompt:'资产映射：1号演员\n'+node.prompt,provider_id:'minimax-h3',model:'MiniMax H3'});
assert.equal(prepare(node,{prompt:'资产映射：图片1演员\n'+node.prompt,provider_id:'jimeng'}).prompt_source_model,'MiniMax H3');
'''
    subprocess.run(['node', '-e', script], check=True, capture_output=True, text=True)
    classic = Path('static/js/canvas.js').read_text(encoding='utf-8')
    smart = Path('static/js/smart-canvas.js').read_text(encoding='utf-8')
    assert 'api.videoPromptSubmission(node,payload)' in classic  # 影视生成视频
    assert 'videoPromptSubmission(node,requestPayload)' in classic  # 视频生成/持久任务
    assert 'videoPromptSubmission(sourceNode,payload)' in smart
    assert 'runApiVideoGeneration(built.prompt,built.refs,videoSettings,node)' in smart
