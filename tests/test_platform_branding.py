from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def test_user_visible_atlas_branding():
    static = ROOT / "static"
    exceptions = {"update-notes.json", "update-history.json", "validation.html"}
    for path in static.rglob("*"):
        if path.suffix not in {".html", ".js", ".txt", ".json"} or path.name in exceptions:
            continue
        text = path.read_text(encoding="utf-8", errors="ignore")
        assert "Atlas · 重构视界" not in text, path
        assert "Atlas 重构视界" not in text, path
    i18n = (static / "js/i18n/common.js").read_text(encoding="utf-8")
    assert '"nav.atlas": { zh: "重构视界", en: "Reconstruct" }' in i18n
    assert '"nav.showcase": { zh: "爆款展示", en: "Showcase" }' in i18n
