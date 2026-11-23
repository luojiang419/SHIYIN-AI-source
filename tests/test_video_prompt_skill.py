from pathlib import Path

from main import (
    _video_prompt_skill,
    normalize_video_prompt_references,
    video_prompt_polish_system_prompt,
    video_prompt_reference_manifest,
)


def test_minimax_h3_loads_complete_embedded_skill_and_references():
    text, skill_id = _video_prompt_skill("minimax-h3", "MiniMax H3")
    assert skill_id == "minimax-h3"
    assert "integrated_multimodal_description" in text
    assert "subject_definitions" in text
    assert "===== base-en.txt =====" in text
    assert "===== ref-en.txt =====" in text
    assert len(text) > 30_000


def test_selected_video_model_is_reflected_in_polish_system_prompt():
    prompt = video_prompt_polish_system_prompt("minimax-h3", "MiniMax H3", text_to_video=True)
    assert "内置提示词 skill（minimax-h3）" in prompt
    assert "严格执行上述官方 H3 skill" in prompt


def test_seedance_25_uses_packaged_official_sd25_skill():
    installed = Path(".agents/skills/sd25-pe/SKILL.md").read_bytes()
    packaged = Path("skills/video-prompt-polish/seedance-2.5/SKILL.md").read_bytes()
    assert installed == packaged

    text, skill_id = _video_prompt_skill("gateway", "doubao-seedance-2-5-pro-260901")
    assert skill_id == "seedance-2.5"
    assert "name: sd25-pe" in text
    assert "# Seedance 2.5 Prompt Optimizer" in text
    assert "## 触发前的自升级" not in text
    assert "## 目的" in text
    assert len(text) > 25_000

    installer = Path("tools/build-installer.ps1").read_text(encoding="utf-8")
    assert "'seedance-2.5'" in installer
    assert ".agents\\skills\\sd25-pe\\SKILL.md" in installer
    assert "Staged Seedance 2.5 skill is not the official sd25-pe optimizer." in installer


def test_kling_skill_has_source_note():
    source = Path("skills/video-prompt-polish/kling-cli/SOURCE.md")
    assert source.exists()
    assert "kling.ai/quickstart" in source.read_text(encoding="utf-8")

    text, skill_id = _video_prompt_skill("kling-cli", "Kling VIDEO 3.0 Omni")
    assert skill_id == "kling-cli"
    assert "<<<element_1>>>" in text
    assert "latest-official-syntax-2.0.txt" in text


def test_natural_reference_mentions_follow_selected_skill_tags():
    kling_omni = normalize_video_prompt_references("图1里的主体看向图2，参考视频1的动作", "kling-omni", 2, 1)
    assert kling_omni == "<<<image_1>>>里的主体看向<<<image_2>>>，<<<video_1>>>的动作"

    kling = normalize_video_prompt_references("图1里的主体看向图2，参考视频1的动作", "kling", 2, 1)
    assert kling == "图片1里的主体看向图片2，视频1的动作"

    generic = normalize_video_prompt_references(
        "<Picture 1>里的<Subject 1>看向[Image2]，参考<Video 1>的动作", "generic", 2, 1
    )
    assert generic == "图片1里的主体1看向图片2，视频1的动作"

    h3 = normalize_video_prompt_references("图片1作为首帧，主体1走向图片2", "minimax-h3", 2, 0)
    assert h3 == "<Picture 1>作为首帧，<Subject 1>走向<Picture 2>"

    h3_from_legacy = normalize_video_prompt_references("[Image1]中的主体", "minimax-h3", 1, 0)
    assert h3_from_legacy == "<Picture 1>中的主体"

    h3_audio_owner = normalize_video_prompt_references(
        "音频1属于图2中的人物，参考视频1的动作", "minimax-h3", 2, 1, 1
    )
    assert h3_audio_owner == "<Audio 1>属于<Picture 2>中的人物，<Video 1>的动作"


def test_reference_manifest_requires_vision_model_to_bind_subjects():
    context, manifest, labels = video_prompt_reference_manifest("minimax-h3", 2, 0, ["演员参考", "尾帧"])
    assert [item["tag"] for item in manifest] == ["<Picture 1>", "<Picture 2>"]
    assert labels[0].startswith("<Picture 1>")
    assert "<Subject N>" in context
    assert "同一主体时才合并" in context


def test_reference_manifest_registers_opaque_video_and_audio_without_claiming_analysis():
    context, manifest, _ = video_prompt_reference_manifest(
        "minimax-h3", 2, 1, ["角色A", "角色B"], 1,
        ["深度视频：动作与空间关系"], ["角色B的对白"],
    )
    assert [item["tag"] for item in manifest] == [
        "<Picture 1>", "<Picture 2>", "<Video 1>", "<Audio 1>",
    ]
    assert "不会把其文件、抽帧或音轨发送给 AI 助手" in context
    assert "音频N属于图N/图片N" in context


def test_kling_omni_manifest_uses_only_registered_asset_tags():
    context, manifest, _ = video_prompt_reference_manifest("kling-omni", 2, 1)
    assert [item["tag"] for item in manifest] == ["<<<image_1>>>", "<<<image_2>>>", "<<<video_1>>>"]
    assert "不得根据画面内容凭空创建 <<<element_N>>> 或 <<<voice_N>>>" in context
