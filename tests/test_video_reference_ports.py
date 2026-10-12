from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
CANVAS = (ROOT / "static" / "js" / "canvas.js").read_text(encoding="utf-8")
FILM = (ROOT / "static" / "js" / "canvas-film-nodes.js").read_text(encoding="utf-8")
SMART = (ROOT / "static" / "js" / "smart-canvas.js").read_text(encoding="utf-8")
MAIN = (ROOT / "main.py").read_text(encoding="utf-8")
CANVAS_CSS = (ROOT / "static" / "css" / "canvas.css").read_text(encoding="utf-8")
SMART_CSS = (ROOT / "static" / "css" / "smart-canvas.css").read_text(encoding="utf-8")


def test_all_video_node_surfaces_expose_model_appropriate_reference_ports():
    assert "{role:'reference-video',label:'视频参考'" in FILM
    assert "modelRule(node.apiProvider, node.model).id === 'minimax'" in FILM
    assert "{role:'reference-audio',label:'参考音频'" in FILM
    assert "const videoPorts = ['video','ecom-video'].includes(node.type)" in CANVAS
    assert "{role:'reference-video',label:'视频参考'" in CANVAS
    assert "isMiniMaxH3VideoNode(node) ? [{role:'reference-audio',label:'音频参考'" in CANVAS
    assert "function smartVideoNodeInputPorts(node)" in SMART
    assert "['minimax-h3','youyun-h3'].includes(runSettings.videoProvider)" in SMART
    assert "videoInputPorts.map((port,index)" in SMART


def test_video_reference_ports_are_separated_and_visibly_labeled():
    assert "? 'video-role-port'" in CANVAS
    assert ".video-node > .port.in.video-role-port" in CANVAS_CSS
    assert "top:calc(50% + var(--video-port-offset,0px))" in CANVAS_CSS
    assert "--video-port-offset:${(index - (inputPorts.length - 1) / 2) * 36}px" in CANVAS
    assert "content:attr(data-role-label)" in CANVAS_CSS
    assert 'node-port port-in video-role-port' in SMART
    assert "--video-port-offset:${(index - (videoInputPorts.length - 1) / 2) * 36}px" in SMART
    assert "top:calc(50% + var(--video-port-offset,0px))" in SMART_CSS
    assert ".node-port.port-in.video-role-port::before" in SMART_CSS


def test_prompt_assistant_receives_reference_inventory_but_not_depth_video_content():
    assert "video_labels" in MAIN
    assert "audio_labels" in MAIN
    assert "videos=[]" in MAIN
    assert "不会收到视频文件或抽帧" in MAIN
    assert "videos, video_labels:videoLabels, audios, audio_labels:audioLabels" in CANVAS
    assert "videos, video_labels:videoLabels, audios, audio_labels:audioLabels" in SMART


def test_kling_has_only_the_normal_generate_entry_and_auto_routes_video_reference():
    assert "发送到可灵并生成" not in CANVAS
    assert "if(shouldUseKlingWebBridge(node)) return fillKlingWebDraft(nodeId,true);" in CANVAS
    assert "await submitSmartKlingWebDraft(node,built.prompt,built.refs);" in SMART
    assert "if(videoRefsOnly(refs).length)" in SMART
    assert "submitted.klingWebSubmitted=true" in SMART
