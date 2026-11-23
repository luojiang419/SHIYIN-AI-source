"""统一解析、润色、跨模型迁移的提示词规范注册表。"""
import re
from pathlib import Path

PROFILES = {
    'minimax-h3': {'title': 'MiniMax H3', 'limit': 7000,
        'source': 'https://github.com/MiniMax-AI/MiniMax-H3', 'kind': 'official-skill'},
    'kling-cli': {'title': 'Kling VIDEO 3.0 / 3.0 Omni / 4.0 Flash', 'limit': 2500,
        'source': 'https://kling.ai/quickstart', 'kind': 'official-guide-derived-adapter'},
    'kling-linkfox': {'title': 'LinkFox 可灵 Omni / 2.6', 'limit': 2000,
        'source': 'https://kling.ai/quickstart/klingai-video-3-model-user-guide', 'kind': 'official-document-adapter'},
    'seedance': {'title': 'Doubao Seedance 2.0 / Fast', 'limit': 2000,
        'source': 'https://www.volcengine.com/docs/82379/2222480?lang=zh', 'kind': 'official-document-derived'},
    'seedance-2.5': {'title': 'Doubao Seedance 2.5', 'limit': 2000,
        'source': 'https://arkdocs.tos-cn-beijing.volces.com/skills/', 'kind': 'official-skill'},
}


def is_seedance_2_model(provider: str, model: str) -> bool:
    """只识别 Seedance 2.0 系列，避免将即梦 3.x/Seedance 1.x误套新规则。"""
    compact = re.sub(r'[^a-z0-9]+', '', str(model or '').lower())
    if compact.startswith('doubao'):
        compact = compact[6:]
    return bool(re.fullmatch(r'seedance20(?:fast|mini|pro)?(?:vip)?(?:\d{6})?', compact))


def is_seedance_25_model(provider: str, model: str) -> bool:
    """只识别 Seedance 2.5 系列，避免覆盖 2.0、1.x 与普通即梦型号。"""
    compact = re.sub(r'[^a-z0-9]+', '', str(model or '').lower())
    if compact.startswith('doubao'):
        compact = compact[6:]
    return bool(re.fullmatch(r'seedance25(?:fast|pro)?(?:vip)?(?:\d{6})?', compact))


def registered_profile(provider: str, model: str) -> str:
    name = f'{provider} {model}'.lower()
    if 'h3' in name:
        return 'minimax-h3'
    if 'kling' in name or '可灵' in name:
        return 'kling-linkfox' if provider == 'linkfox' else 'kling-cli'
    if is_seedance_25_model(provider, model):
        return 'seedance-2.5'
    if is_seedance_2_model(provider, model):
        return 'seedance'
    return 'generic'


def load_registered_skill(root: str, provider: str, model: str) -> tuple[str, str] | None:
    profile = registered_profile(provider, model)
    if profile not in PROFILES:
        return None
    path = Path(root) / 'skills' / 'video-prompt-polish' / profile / 'SKILL.md'
    # 缺失规则不能静默降级为通用提示词；安装包检查会覆盖此目录。
    content = path.read_text(encoding='utf-8').strip()
    if profile == 'seedance-2.5':
        # 官方 skill 的自升级段是 Agent 安装维护指令；应用内 LLM 没有 shell，运行时只注入 PE 正文。
        content = re.sub(
            r'\n## 触发前的自升级\s*.*?(?=\n## 目的)', '', content, count=1, flags=re.S,
        )
    references_dir = path.parent / 'references'
    if references_dir.is_dir():
        for reference_path in sorted(references_dir.glob('*.txt')):
            reference_text = reference_path.read_text(encoding='utf-8').strip()
            if reference_text:
                content += f'\n\n===== {reference_path.name} =====\n{reference_text}'
    return content, profile
