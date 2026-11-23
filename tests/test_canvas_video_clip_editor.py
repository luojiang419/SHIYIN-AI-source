import re
import subprocess
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent


class CanvasVideoClipEditorTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.html = (ROOT / "static" / "canvas.html").read_text(encoding="utf-8")
        cls.javascript = (ROOT / "static" / "js" / "canvas.js").read_text(encoding="utf-8")
        cls.styles = (ROOT / "static" / "css" / "canvas.css").read_text(encoding="utf-8")

    def test_reference_duration_uses_current_source_and_preserves_manual_override(self):
        script = r"""
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync('static/js/canvas.js','utf8');
const start = source.indexOf('const videoReferenceDurationProbes');
const end = source.indexOf('function currentCanvasMediaLinks',start);
const requests = new Map();
const node = {id:'target',type:'video',apiProvider:'youyun-h3',model:'MiniMax-H3',duration:5};
const context = {
    AbortSignal,nodes:[node],CSS:{escape:x=>x},nodesEl:{querySelector:()=>null},
    scheduleSave:()=>{},videoRefsOnly:refs=>refs,canvasOriginalMediaUrl:url=>url,
    isMiniMaxH3VideoNode:()=>true,isYouyunH3VideoNode:()=>true,isKlingVideoNode:()=>false,
    fetch:(_,options)=>new Promise(resolve=>requests.set(JSON.parse(options.body).url,resolve)),
};
vm.runInNewContext(source.slice(start,end),context);
const sync = (url,target=node)=>context.syncCanvasVideoReferenceDuration(target,url ? [{url}] : []);
const reply=(url,duration)=>requests.get(url)({ok:true,json:async()=>({duration})});
(async()=>{
    const previous=sync('/assets/old.mp4');
    const current=sync('/assets/new.mp4');
    assert.equal(sync('/assets/new.mp4'),current);
    reply('/assets/new.mp4',7.6);
    await current;
    assert.equal(node.duration,8);
    reply('/assets/old.mp4',18);
    await previous;
    assert.equal(node.duration,8);
    assert.equal(context.matchVideoReferenceDuration(node,33.8),30);
    assert.equal(context.matchVideoReferenceDuration(node,2.1),4);
    const pending=sync('/assets/manual.mp4');
    node.duration=11;
    reply('/assets/manual.mp4',15);
    await pending;
    assert.equal(node.duration,11);
    assert.equal(sync('/assets/manual.mp4',{...node}),undefined);
    sync('');
    assert.equal(node.videoDurationReference,undefined);
})().catch(error=>{console.error(error);process.exitCode=1;});
"""
        subprocess.run(["node", "-e", script], cwd=ROOT, check=True, capture_output=True, text=True)

    def test_video_selection_toolbar_offers_trim_action(self):
        render = re.search(r"function renderSelectionHub\((?:options=\{\})?\)\{(?P<body>.*?)\n\}", self.javascript, re.DOTALL)
        self.assertIsNotNone(render)
        body = render.group("body")
        self.assertIn("['image','video'].includes(mediaKindForNode(node))", body)
        self.assertIn("id:'trim-video'", body)
        self.assertIn("视频截取", body)
        self.assertIn("icon:'scissors'", body)

    def test_video_selection_toolbar_offers_frame_extraction(self):
        render = re.search(r"function renderSelectionHub\((?:options=\{\})?\)\{(?P<body>.*?)\n\}", self.javascript, re.DOTALL)
        self.assertIsNotNone(render)
        body = render.group("body")
        self.assertIn("id:'extract-video'", body)
        self.assertIn("视频抽帧", body)
        self.assertIn("icon:'images'", body)

    def test_video_selection_menu_merges_preview_and_replace_without_hover_toolbar(self):
        render = re.search(r"function renderSelectionHub\((?:options=\{\})?\)\{(?P<body>.*?)\n\}", self.javascript, re.DOTALL)
        self.assertIsNotNone(render)
        body = render.group("body")
        video_actions_match = re.search(r"target\.mediaKind === 'video' \? \[(?P<actions>.*?)\n    \] : \[", body, re.DOTALL)
        self.assertIsNotNone(video_actions_match)
        video_actions = video_actions_match.group("actions")
        self.assertIn("{id:'preview'", video_actions)
        self.assertIn("{id:'replace'", video_actions)

        toolbar_start = self.javascript.index("function classicMediaToolbarHtml(node)")
        toolbar_end = self.javascript.index("function runClassicMediaToolbarAction", toolbar_start)
        toolbar = self.javascript[toolbar_start:toolbar_end]
        self.assertIn("mediaKindForNode(node) === 'video'", toolbar)
        self.assertIn("if(action === 'replace' && sourceNode?.type === 'image')", self.javascript)
        self.assertIn("el.querySelector('[data-node-media-toolbar]')?.remove();", self.javascript)

    def test_editor_contains_preview_timeline_io_and_resolution_controls(self):
        for element_id in (
            "videoClipModal",
            "videoClipPreview",
            "videoClipTimeline",
            "videoClipInHandle",
            "videoClipOutHandle",
            "videoClipResolution",
            "videoClipSubmit",
        ):
            self.assertIn(f'id="{element_id}"', self.html)
        self.assertIn('<option value="1080p">1080P（推荐）</option>', self.html)
        self.assertIn('data-clip-handle="in"', self.html)
        self.assertIn('data-clip-handle="out"', self.html)

    def test_frame_extraction_modal_contains_strategy_and_progress_controls(self):
        for element_id in (
            "videoFrameModal",
            "videoFramePreview",
            "videoFrameStrategy",
            "videoFrameInterval",
            "videoFrameThreshold",
            "videoFrameMaxFrames",
            "videoFrameProgress",
            "videoFrameSubmit",
        ):
            self.assertIn(f'id="{element_id}"', self.html)
        self.assertIn("/api/canvas-tools/video-frames/capabilities", self.javascript)
        self.assertIn("/api/canvas-tools/video-frames/probe", self.javascript)
        self.assertIn("/api/canvas-video-frame-tasks", self.javascript)
        self.assertIn("function pollVideoFrameTask", self.javascript)

    def test_editor_probes_source_and_submits_exact_range(self):
        self.assertIn("function openVideoClipEditor(nodeId)", self.javascript)
        self.assertIn("setVideoClipStatus('');\n    setVideoClipBusy(false);", self.javascript)
        self.assertIn("/api/canvas-tools/video-clip/capabilities", self.javascript)
        self.assertIn("/api/canvas-tools/video-clip/probe", self.javascript)
        self.assertIn("function submitVideoClip()", self.javascript)
        self.assertIn("/api/canvas-tools/video-clip/create", self.javascript)
        self.assertIn("start:state.start, end:state.end", self.javascript)
        self.assertIn("resolution:videoClipResolution?.value || '1080p'", self.javascript)

    def test_timeline_drag_and_transport_are_layout_stable(self):
        self.assertIn("function updateVideoClipHandle(kind, value)", self.javascript)
        self.assertIn("videoClipHandleDrag = handle.dataset.clipHandle", self.javascript)
        self.assertIn("videoClipPreview.currentTime >= videoClipEditor.end", self.javascript)
        self.assertIn(".video-clip-timeline {", self.styles)
        self.assertIn("height:64px", self.styles)
        self.assertIn("touch-action:none", self.styles)
        self.assertIn(".video-clip-handle", self.styles)

    def test_created_clip_node_keeps_canvas_owned_metadata(self):
        self.assertIn("function addVideoClipNodeFromResult(result, sourceNode)", self.javascript)
        self.assertIn("assetOwner:'videoClip'", self.javascript)
        self.assertIn("clipId:result.clip_id", self.javascript)
        self.assertIn("clipCanvasId:canvas?.id || ''", self.javascript)

    def test_owned_clip_deletion_waits_for_canvas_save_and_scrubs_undo(self):
        self.assertIn("function queueReleasedVideoClipAssets(deletedNodes", self.javascript)
        self.assertIn("stripVideoClipAssetsFromUndoHistory(assets)", self.javascript)
        self.assertIn("savedVideoClipSequencesByCanvas.set(", self.javascript)
        self.assertIn("void flushPendingVideoClipDeletions()", self.javascript)
        self.assertIn("/api/canvas-tools/video-clip/delete", self.javascript)
        self.assertIn("body:JSON.stringify({canvas_id:asset.canvasId, clip_id:asset.clipId})", self.javascript)

    def test_owned_clip_is_irreversible_but_shared_asset_waits_for_last_node(self):
        self.assertIn("const liveKeys = new Set(nodes.map(ownedVideoClipAsset)", self.javascript)
        self.assertIn("if(!asset || liveKeys.has(videoClipAssetKey(asset))) return", self.javascript)
        self.assertIn("if(ownedVideoClipAsset(node)) return false", self.javascript)
        self.assertIn("queueReleasedVideoClipAssets(deletingNode ? [deletingNode] : [])", self.javascript)
        self.assertIn("queueReleasedVideoClipAssets(deletingNodes)", self.javascript)

    def test_kling_video_reference_uses_browser_bridge_without_affecting_clip_editor(self):
        self.assertIn("video_reference_supported:false", self.javascript)
        self.assertIn("video_reference_message", self.javascript)
        self.assertIn("function shouldUseKlingWebBridge(node)", self.javascript)
        self.assertNotIn("将使用 SkillHub Kling AI 视频参考", self.javascript)
        self.assertIn("if(shouldUseKlingWebBridge(node)) return fillKlingWebDraft(nodeId,true);", self.javascript)
        self.assertIn("点击节点底部“生成视频”后自动使用 Chrome 插件桥接", self.javascript)

    def test_undoing_clip_creation_releases_removed_asset(self):
        self.assertIn("const previousNodes = nodes", self.javascript)
        self.assertIn("const removedVideoClipNodes = previousNodes.filter", self.javascript)
        self.assertIn("queueReleasedVideoClipAssets(removedVideoClipNodes)", self.javascript)


if __name__ == "__main__":
    unittest.main()
