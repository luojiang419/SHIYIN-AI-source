import re
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
INDEX = (ROOT / "static" / "index.html").read_text(encoding="utf-8")


def test_sidebar_has_four_actions_and_opens_settings_directly():
    actions = INDEX.split('<div class="side-actions">', 1)[1].split('</div>', 1)[0]
    assert actions.count('class="side-pill"') == 4
    assert 'onclick="openStudioSettings()"' in actions
    assert 'settings-fold-group' not in INDEX
    assert 'id="account-logout-btn"' not in actions


def test_settings_toolbar_contains_the_four_requested_tabs():
    tabs = INDEX.split('id="studio-settings-tabs"', 1)[1].split('</div>', 1)[0]
    assert tabs.count('role="tab"') == 4
    assert re.findall(r'data-settings-page="([^"]+)"', tabs) == [
        'app-settings', 'api-settings', 'accounts', 'language-settings',
    ]
    assert '>账号设置</button>' in tabs
    assert 'name="studio-language" value="zh"' in INDEX
    assert 'name="studio-language" value="en"' in INDEX


def test_sidebar_drops_unused_bottom_direction_badge():
    assert 'id="project-version-badge"' not in INDEX
    assert '.project-version-badge::before' not in INDEX
