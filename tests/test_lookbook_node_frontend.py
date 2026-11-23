import json
import re
import subprocess
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent


class LookbookNodeFrontendTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.lookbook = (ROOT / "static" / "js" / "canvas-lookbook-node.js").read_text(encoding="utf-8")
        cls.canvas = (ROOT / "static" / "js" / "canvas.js").read_text(encoding="utf-8")
        cls.css = (ROOT / "static" / "css" / "canvas.css").read_text(encoding="utf-8")
        cls.html = (ROOT / "static" / "canvas.html").read_text(encoding="utf-8")
        cls.story = (ROOT / "canvas_core" / "lookbook_story.py").read_text(encoding="utf-8")

    def test_story_backfill_accepts_current_backend_and_compatible_revisions(self):
        from canvas_core.lookbook_brief import STORY_VERSION

        script = r"""
const assert = require('node:assert/strict');
global.window = {};
global.document = {addEventListener:()=>{}};
global.localStorage = {getItem:()=>null,setItem:()=>{}};
require('./static/js/canvas-lookbook-node.js');
const currentVersion = JSON.parse(process.argv[1]);
function apply(story, fromRequest=false){
    const node={lookbookActiveRunId:'run',ecomTaskId:'task',lookbookPrompt:'原始需求',lookbookInputRevision:0,count:2};
    const pending={lookbookGroupId:'run',lookbookPromptAtStart:'原始需求',lookbookInputRevision:0};
    const options={instruction:'原始需求',lookbook_story:story};
    const task=fromRequest?{request:{count:9,options}}:{request:{count:9},options};
    return {applied:window.CanvasLookbookNode.applyStoryResult(node,'task',task,pending),node};
}
const valid={ad_brief:'生成的故事与摄影立意',source_signature:'source-signature'};
for(const version of ['lookbook-wardrobe-story-v1','lookbook-editorial-story-v2','lookbook-editorial-story-v3','lookbook-editorial-story-v4',currentVersion,'lookbook-editorial-story-v123']){
    for(const fromRequest of [false,true]){
        const result=apply({...valid,version},fromRequest);
        assert.equal(result.applied,true,version);
        assert.equal(result.node.lookbookPrompt,valid.ad_brief);
        assert.equal(result.node.lookbookStoryInput,'原始需求');
        assert.equal(result.node.count,2);
    }
}
for(const story of [
    {...valid,version:'unrelated-story-v5'},
    {...valid,version:'lookbook-editorial-story-v0'},
    {...valid,version:currentVersion,ad_brief:{}},
    {...valid,version:currentVersion,ad_brief:' '},
    {...valid,version:currentVersion,source_signature:''},
    {...valid,version:currentVersion,source_signature:{}},
]){
    const result=apply(story);
    assert.equal(result.applied,false);
    assert.equal(result.node.lookbookPrompt,'原始需求');
}
"""
        subprocess.run(
            ["node", "-e", script, json.dumps(STORY_VERSION)],
            cwd=ROOT, check=True, capture_output=True, text=True, encoding="utf-8",
        )

    def test_validated_builtin_presets_are_available(self):
        styles = self.lookbook[self.lookbook.index("const STYLES = ["):self.lookbook.index("];", self.lookbook.index("const STYLES = ["))]
        self.assertEqual(re.findall(r"\{id:'([^']+)'", styles), ["fw-cream-cyan-film", "levis-adaptive-campaign", "standard-advertising", "levis-high-key-color", "levis-black-white", "fashion-advertising"])
        self.assertIn("name:'2026 FW 奶油青蓝胶片抓拍'", styles)
        self.assertIn("name:'李维斯广告·环境自适应纪实'", styles)
        self.assertIn("LEVIS_ADAPTIVE_PROMPT", self.lookbook)

    def test_fashion_director_is_default_and_removed_styles_are_migrated(self):
        self.assertIn("id:'fw-cream-cyan-film'", self.lookbook)
        self.assertIn("16mm/35mm film grain", self.lookbook)
        self.assertIn("DEFAULT_STYLE_ID = 'fashion-advertising'", self.lookbook)
        self.assertIn("const removedBuiltinStyle=", self.lookbook)
        self.assertIn("node.lookbookStyleName=defaultStyle.name", self.lookbook)
        self.assertIn("node.lookbookStylePrompt=defaultStyle.prompt", self.lookbook)
        self.assertIn("node.lookbookPlan=''", self.lookbook)
        self.assertIn("node.lookbookAutoDecision={}", self.lookbook)
        self.assertIn("node.lookbookFwStyleRevision!=='original-v1'", self.lookbook)
        self.assertIn("node.lookbookStylePrompt=selectedStyle.prompt", self.lookbook)
        self.assertIn("lookbookFwStyleRevision:'original-v1'", self.lookbook)
        self.assertIn("real unfiltered afternoon sunlight with clear airy transparency", self.lookbook)
        self.assertNotIn("confident structured S-curve", self.lookbook)

    def test_existing_builtin_fw_nodes_restore_original_prompt_without_resetting_grain(self):
        module_path = ROOT / "static" / "js" / "canvas-lookbook-node.js"
        script = f"""
global.window = {{}};
global.document = {{addEventListener:()=>{{}}}};
global.localStorage = {{getItem:()=>null,setItem:()=>{{}}}};
require({json.dumps(str(module_path))});
const node = {{
  type:'lookbook',
  lookbookStyleId:'fw-cream-cyan-film',
  lookbookStyleSource:'builtin',
  lookbookStylePrompt:'confident structured S-curve stale prompt',
  lookbookGrainStrength:0.14,
  lookbookPlan:'stale plan'
}};
window.CanvasLookbookNode.normalize(node);
if(node.lookbookFwStyleRevision!=='original-v1') process.exit(2);
if(node.lookbookStylePrompt.includes('structured S-curve')) process.exit(3);
if(!node.lookbookStylePrompt.includes('creamy highlight roll-off')) process.exit(4);
if(node.lookbookGrainStrength!==0.14) process.exit(5);
if(node.lookbookPlan!=='') process.exit(6);
"""
        subprocess.run(
            ["node", "-e", script], cwd=ROOT, check=True, capture_output=True,
            text=True, encoding="utf-8",
        )

    def test_lookbook_grain_slider_defaults_to_fw_value_and_is_submitted(self):
        self.assertIn("const DEFAULT_GRAIN_STRENGTH = 0.095", self.lookbook)
        self.assertIn("lookbookGrainStrength:DEFAULT_GRAIN_STRENGTH", self.lookbook)
        self.assertIn('data-lookbook-field="lookbookGrainStrength"', self.lookbook)
        self.assertIn('min="0" max="0.2" step="0.005"', self.lookbook)
        self.assertIn("lookbook_grain_strength:Number(node.lookbookGrainStrength ?? 0.095)", self.canvas)
        self.assertIn("lookbook-grain-control", self.css)

    def test_layout_picker_has_presets_custom_grid_gap_and_live_thumbnail(self):
        self.assertIn("const LAYOUT_PRESETS = [", self.lookbook)
        for preset in ("row-3", "column-3", "grid-2x2", "grid-3x3"):
            self.assertIn(f"id:'{preset}'", self.lookbook)
        self.assertIn('data-lookbook-layout-rows', self.lookbook)
        self.assertIn('data-lookbook-layout-columns', self.lookbook)
        self.assertIn('data-lookbook-layout-gap', self.lookbook)
        self.assertIn("rows*columns>20", self.lookbook)
        self.assertIn("--layout-rows", self.lookbook)
        self.assertIn("--layout-columns", self.lookbook)
        self.assertIn("--layout-gap", self.lookbook)
        self.assertIn(".lookbook-layout-preview", self.css)
        self.assertIn(".lookbook-layout-preset", self.css)

    def test_generation_settings_are_collapsed_by_default_with_summary(self):
        self.assertIn("lookbookGenerationExpanded:false", self.lookbook)
        self.assertIn("node.lookbookGenerationExpanded=node.lookbookGenerationExpanded===true", self.lookbook)
        self.assertIn('data-lookbook-settings-toggle', self.lookbook)
        self.assertIn('data-lookbook-settings-content ${node.lookbookGenerationExpanded?\'\':\'hidden\'}', self.lookbook)
        self.assertIn("generationSummary(node)", self.lookbook)
        self.assertIn("node.lookbookGenerationExpanded=!node.lookbookGenerationExpanded", self.lookbook)

    def test_layout_selection_and_cell_ratio_are_submitted(self):
        self.assertIn("lookbook_layout_selection:node.lookbookLayoutSelection || {}", self.canvas)
        self.assertIn("lookbook_cell_aspect_ratio:String(node.aspectRatio || '16:9')", self.canvas)
        self.assertIn("window.CanvasLookbookNode?.outputAspectRatio?.(node)", self.canvas)
        self.assertNotIn("node.lookbookLayoutSelection = task.options?.lookbook_layout_selection", self.canvas)
        self.assertNotIn("node.lookbookLayoutSelection = created.options.lookbook_layout_selection", self.canvas)
        self.assertIn("created.options?.lookbook_cell_aspect_ratio", self.canvas)

    def test_layout_output_ratio_runtime_maps_row_and_column_without_changing_cell_ratio(self):
        module_path = ROOT / "static" / "js" / "canvas-lookbook-node.js"
        script = f"""
global.window = {{}};
global.document = {{addEventListener:()=>{{}}}};
global.localStorage = {{getItem:()=>null,setItem:()=>{{}}}};
require({json.dumps(str(module_path))});
const node = window.CanvasLookbookNode.createNode({{}});
node.aspectRatio = '16:9';
node.lookbookLayoutSelection = {{preset_id:'row-3',gap:1}};
window.CanvasLookbookNode.normalize(node);
if(window.CanvasLookbookNode.outputAspectRatio(node)!=='21:9' || node.aspectRatio!=='16:9') process.exit(2);
node.lookbookLayoutSelection = {{preset_id:'column-3',gap:2}};
window.CanvasLookbookNode.normalize(node);
if(window.CanvasLookbookNode.outputAspectRatio(node)!=='9:16' || node.lookbookLayoutSelection.gap!==2) process.exit(3);
"""
        subprocess.run(["node", "-e", script], cwd=ROOT, check=True, capture_output=True, text=True, encoding="utf-8")

    def test_premium_editorial_research_controls_are_submitted(self):
        self.assertIn("联网研究杂志与品牌时尚大片", self.lookbook)
        self.assertNotIn("研究深度", self.lookbook)
        self.assertNotIn("lookbook_timeout_minutes:", self.canvas)
        self.assertIn("lookbook_quality_gate:node.lookbookQualityGate === true", self.canvas)
        self.assertIn("data-lookbook-field=\"lookbookQualityGate\"", self.lookbook)
        self.assertIn("Lookbook 智能体等待超时", self.canvas)
        self.assertIn("taskNode.lookbookAgentStage = String(task.progress_status)", self.canvas)
        self.assertIn("node.lookbookResearchStatus = String(task.lookbook_research.status)", self.canvas)
        self.assertIn("lookbook_auto_decision", self.canvas)
        self.assertIn("node.lookbookAutoDecision = autoDecision", self.canvas)
        self.assertIn("lookbook_context_signature:String(node.lookbookContextSignature || '')", self.canvas)
        self.assertIn("lookbook_research_images:node.lookbookResearchImages || []", self.canvas)
        self.assertIn("lookbook_research_shots:node.lookbookResearchShots || []", self.canvas)

    def test_brief_and_style_changes_clear_derived_research_without_touching_presets(self):
        self.assertIn("function resetDerivedResearch(node)", self.lookbook)
        self.assertIn("if(key==='lookbookPrompt'||key==='lookbookSearch'||key==='lookbookBoldEditorial')resetDerivedResearch(node)", self.lookbook)
        self.assertIn("resetDerivedResearch(pickerNode); Object.assign(pickerNode,{lookbookStyleId:style.id", self.lookbook)
        styles = self.lookbook[self.lookbook.index("const STYLES = ["):self.lookbook.index("];", self.lookbook.index("const STYLES = ["))]
        self.assertEqual(re.findall(r"\{id:'([^']+)'", styles), ["fw-cream-cyan-film", "levis-adaptive-campaign", "standard-advertising", "levis-high-key-color", "levis-black-white", "fashion-advertising"])
        self.assertIn("id:'standard-advertising'", self.lookbook)
        self.assertIn("id:'levis-high-key-color'", self.lookbook)
        self.assertIn("id:'levis-black-white'", self.lookbook)

    def test_status_is_rendered_after_run_button_and_quality_controls_are_optional(self):
        body = self.lookbook[self.lookbook.index("function bodyHtml"):self.lookbook.index("function bindGenerationChoices")]
        self.assertLess(body.index("data-lookbook-run"), body.index("lookbook-research-status"))
        self.assertNotIn("lookbookQualityScore", body)
        self.assertIn("lookbookQualityGate", body)
        self.assertNotIn("lookbookAutoRepair", body)
        self.assertIn("lookbookQualityGate:true", self.lookbook)
        self.assertIn("lookbookAutoRepair:false", self.lookbook)

    def test_lookbook_uses_image_generation_secondary_choice_menus(self):
        self.assertIn("data-lookbook-generation-settings", self.lookbook)
        self.assertIn("data-lookbook-choice=\"provider\"", self.lookbook)
        self.assertIn("data-lookbook-provider-value", self.lookbook)
        self.assertIn("data-lookbook-choice=\"model\"", self.lookbook)
        self.assertIn("data-lookbook-model-value", self.lookbook)
        self.assertIn("function bindGenerationChoices", self.lookbook)
        self.assertIn("node.apiProvider=resolveProvider", self.lookbook)
        self.assertIn("provider_id:String(node.apiProvider || '')", self.canvas)
        self.assertIn("model:String(node.model || '')", self.canvas)
        self.assertIn(".lookbook-generation-settings .image-quick-choice-panel{z-index:120}", self.css)

    def test_lookbook_choice_menus_are_click_only(self):
        start = self.lookbook.index("function bindGenerationChoices")
        end = self.lookbook.index("function bind(root,node,options={})", start)
        bindings = self.lookbook[start:end]
        self.assertNotIn("pointerenter", bindings)
        self.assertNotIn("pointerleave", bindings)
        self.assertIn("trigger?.addEventListener('click'", bindings)
        self.assertIn(".lookbook-generation-settings .image-quick-choice.open .image-quick-choice-panel", self.css)

    def test_lookbook_web_research_is_optional_and_defaults_off(self):
        self.assertIn("lookbookSearch:false", self.lookbook)
        self.assertIn("node.lookbookSearch=node.lookbookSearch===true", self.lookbook)
        self.assertIn('data-lookbook-field="lookbookSearch" ${node.lookbookSearch?\'checked\':\'\'}', self.lookbook)
        self.assertIn("可选，最多30秒，优先执行已选风格", self.lookbook)
        self.assertIn("lookbook_search:node.lookbookSearch === true", self.canvas)
        self.assertNotIn("lookbook_search:storyMode ? true", self.canvas)
        self.assertIn(".lookbook-generation-settings .image-quick-choice:not(.open):hover .image-quick-choice-panel", self.css)
        self.assertIn(".lookbook-generation-settings .image-quick-choice:not(.open):focus-within .image-quick-choice-panel", self.css)

    def test_title_provider_only_owns_lookbook_nodes(self):
        self.assertIn("title:type=>type===TYPE ? 'Lookbook 平面广告' : ''", self.lookbook)
        self.assertIn("const title = lookbookTitle || ecommerceTitle || filmTitle", self.canvas)

    def test_style_picker_has_source_attribution_and_selectable_buttons(self):
        self.assertIn('data-lookbook-choose', self.lookbook)
        self.assertIn('data-lookbook-select', self.lookbook)
        self.assertIn('event.preventDefault();event.stopPropagation();choose(', self.lookbook)
        self.assertIn('参考图优先 · 动作/情绪先行 · 真实环境融合 · 系列化输出', self.lookbook)

    def test_levis_presets_include_brand_performance_and_anti_puppet_rules(self):
        self.assertIn("const LEVIS_HUMAN_PERFORMANCE_PROMPT", self.lookbook)
        self.assertIn("Puppet-posing hard ban", self.lookbook)
        self.assertIn("LEVIS_HUMAN_PERFORMANCE_PROMPT},", self.lookbook)

    def test_lookbook_actions_have_direct_and_delegated_click_fallbacks(self):
        start = self.lookbook.index("function bind(root,node,options={}){")
        end = self.lookbook.index("function mediaRefs", start)
        body = self.lookbook[start:end]
        self.assertIn("const chooseButton=root.querySelector('[data-lookbook-choose]')", body)
        self.assertIn("button.onclick=handleAction", body)
        self.assertIn("root.addEventListener('click',handleAction,true)", body)
        self.assertIn("modal.style.display='flex'", self.lookbook)
        self.assertNotIn("button.onmousedown=handleAction", body)
        self.assertNotIn("button.onpointerup=handleAction", body)
        self.assertNotIn("document.addEventListener('pointerdown', activateAction, true)", self.lookbook)
        self.assertIn("if(event.type !== 'click') return;", body)
        self.assertIn("if(event.type !== 'click') return;", self.lookbook[self.lookbook.index("function activateAction"):self.lookbook.index("function installActionDelegation")])
        self.assertIn("actionBindings.set(button,{node,options})", self.lookbook)
        self.assertIn("modal.showModal()", self.lookbook)
        self.assertIn("event.preventDefault(); event.stopPropagation();", body)

    def test_lookbook_prompt_defers_state_reset_and_save_during_ime_composition(self):
        body = self.lookbook[self.lookbook.index("function bodyHtml"):self.lookbook.index("function mediaRefs")]
        self.assertIn('data-lookbook-field="lookbookPrompt" rows="5" spellcheck="false"', body)
        self.assertIn('autocomplete="off" autocorrect="off" autocapitalize="off"', body)
        self.assertIn("const composingControls=new WeakSet()", body)
        self.assertIn("const pendingPromptControls=new WeakSet()", body)
        self.assertIn("control.addEventListener('compositionstart'", body)
        self.assertIn("control.addEventListener('compositionend'", body)
        self.assertIn("event.isComposing", body)
        self.assertIn("window.StudioFocusGuard?.isComposing?.()", body)
        self.assertIn("if(composing){", body)
        self.assertIn("pendingPromptControls.add(control);", body)
        self.assertIn("if(key==='lookbookPrompt') commitPromptChange(control)", body)

    def test_lookbook_prompt_composition_runtime_commits_once_after_composition_end(self):
        module_path = ROOT / "static" / "js" / "canvas-lookbook-node.js"
        script = f"""
global.window = {{StudioFocusGuard:{{isComposing:()=>true}}}};
global.document = {{addEventListener:()=>{{}}}};
global.localStorage = {{getItem:()=>null,setItem:()=>{{}}}};
require({json.dumps(str(module_path))});
const listeners = {{}};
const control = {{
  type:'textarea',
  dataset:{{lookbookField:'lookbookPrompt'}},
  value:'新的中文需求',
  addEventListener:(name, callback)=>{{listeners[name]=callback;}}
}};
const root = {{
  querySelectorAll:selector=>selector==='[data-lookbook-field]'?[control]:[],
  querySelector:()=>null,
  addEventListener:()=>{{}},
  contains:()=>true
}};
const node = window.CanvasLookbookNode.createNode({{}});
node.lookbookPlan = '旧计划';
let changes = 0;
window.CanvasLookbookNode.bind(root,node,{{onChange:()=>{{changes+=1;}}}});
listeners.compositionstart({{}});
listeners.input({{isComposing:true,stopPropagation:()=>{{}}}});
if(node.lookbookPrompt!=='新的中文需求' || node.lookbookPlan!=='旧计划' || changes!==0) process.exit(2);
listeners.compositionend({{}});
if(node.lookbookPlan!=='' || changes!==1) process.exit(3);
"""
        subprocess.run(
            ["node", "-e", script],
            cwd=ROOT,
            check=True,
            capture_output=True,
            text=True,
            encoding="utf-8",
        )

    def test_lookbook_prompt_does_not_change_engine_node_revision_while_editing(self):
        start = self.canvas.index("function engineNodeContentRevision")
        body = self.canvas[start:self.canvas.index("function prepareEngineNodeRevisions", start)]
        self.assertIn("node.type === 'lookbook'", body)
        self.assertIn("['lookbookPrompt','lookbookInputRevision']", body)

    def test_lookbook_prompt_keeps_scroll_position_during_canvas_updates(self):
        bind_start = self.lookbook.index("function bind(root,node,options={})")
        bind_body = self.lookbook[bind_start:self.lookbook.index("function mediaRefs", bind_start)]
        self.assertIn("options.bindScrollableText(control)", bind_body)
        self.assertIn("textarea[data-lookbook-field=\"lookbookPrompt\"]", self.canvas)
        self.assertIn("{bindScrollableText,run:changed=>runLookbookNode", self.canvas)
        self.assertIn("lookbook-prompt-scroll.1", self.html)

    def test_lookbook_prompt_omits_static_usage_hint(self):
        body = self.lookbook[self.lookbook.index("function bodyHtml"):self.lookbook.index("function bindGenerationChoices")]
        self.assertNotIn("默认先确定主角与情境", body)
        self.assertNotIn("填写主推商品即可", body)

    def test_lookbook_story_success_notice_is_not_shown_for_new_or_existing_nodes(self):
        self.assertIn("node.lookbookStoryNotice=''", self.lookbook)
        body = self.lookbook[self.lookbook.index("function bodyHtml"):self.lookbook.index("function bindGenerationChoices")]
        self.assertIn("node.lookbookStoryNotice!==\'AI 已根据参考图生成服装展示故事，可继续编辑。\'", body)

    def test_selection_hub_keeps_panel_inside_board_and_prefers_above_anchor(self):
        self.assertIn("const availableAbove", self.canvas)
        self.assertIn("selectionHub.style.maxHeight", self.canvas)
        self.assertIn("anchorTop - Math.min(hubRect.height, availableAbove) - gap", self.canvas)
        self.assertIn("z-index:1005", self.css)
        self.assertIn("max-height:calc(100% - 24px)", self.css)

    def test_lookbook_input_ports_have_distinct_roles_and_vertical_positions(self):
        self.assertEqual(self.canvas.count("data-input-role=\"${escapeAttr(port.id || port.role)}\""), 2)
        self.assertIn("--canvas-port-top:${(((index + 1) / (inputPorts.length + 1)) * 100).toFixed(3)}%", self.canvas)
        self.assertIn(".lookbook-node .port.in { left:-29px; top:var(--canvas-port-top,50%); }", self.css)
        self.assertIn(".lookbook-node .port.in::before { content:attr(data-role-label);", self.css)
        self.assertIn(".lookbook-node .node-body { padding-left:74px; }", self.css)
        self.assertIn("left:calc(100% + 7px); right:auto", self.css)
        self.assertIn("white-space:nowrap", self.css)
        self.assertIn("aria-label=\"${escapeAttr(`输入端口：${port.label}`)}\"", self.canvas)

    def test_image_quick_settings_cannot_push_generate_button_outside_panel(self):
        self.assertIn("grid-template-columns:repeat(6,minmax(0,1fr))", self.css)
        self.assertIn(".image-quick-model { min-width:0; grid-column:span 2; }", self.css)
        self.assertIn(".image-quick-camera,.image-quick-generate { min-width:0; width:100%;", self.css)
        self.assertIn("overflow-x:hidden", self.css)

    def test_static_cache_keys_are_bumped_for_the_fix(self):
        self.assertIn("canvas-lookbook-node.js?v=2026.09.19.lookbook-story-notice.1", self.html)
        self.assertIn("feature=ime-composition.1", self.html)
        self.assertRegex(self.html, r"canvas\.css\?[^\"\s]+&rev=[^&\"\s]+")
        self.assertRegex(self.html, r"canvas\.js\?[^\"\s]+&rev=\d+(?:\.\d+)?")
        self.assertIn("feature=lookbook-original-direction-v4.1", self.html)
        self.assertIn("feature=lookbook-layout-editor.1", self.html)
        self.assertIn("feature=lookbook-settings-collapse.1", self.html)
        self.assertIn("feature=lookbook-picker.1", self.html)
        self.assertIn("feature=lookbook-output-node.1", self.html)
        self.assertIn("feature=lookbook-multi-run.1", self.html)
        self.assertIn("feature=picker-dialog-top-layer.1", self.html)
        self.assertIn("feature=premium-editorial-research.1", self.html)
        self.assertIn("feature=lookbook-agent.1", self.html)
        self.assertIn("feature=lookbook-count.1", self.html)
        self.assertIn("feature=yangpeilin-methods.1", self.html)
        self.assertIn("feature=remove-output-hint.1", self.html)
        self.assertIn("feature=lookbook-single-dispatch.1", self.html)
        self.assertIn("feature=fw-reference-film.1", self.html)
        self.assertIn("feature=fw-natural-sun-grain.1", self.html)
        self.assertIn("feature=fw-model-identity.1", self.html)
        self.assertIn("feature=fw-original-restore.1", self.html)
        self.assertIn("feature=lookbook-grain-slider.1", self.html)
        self.assertIn("feature=lookbook-reference-type-ownership.1", self.html)
        self.assertIn("feature=lookbook-validated-presets-only.1", self.html)
        self.assertIn("feature=lookbook-research-evidence.1", self.html)
        self.assertIn("feature=levis-adaptive-campaign.2", self.html)
        self.assertIn("feature=levis-advertising-variants.1", self.html)

    def test_lookbook_results_are_rendered_in_output_node(self):
        self.assertNotIn("生成结果已发送到右侧输出节点", self.lookbook)
        self.assertNotIn("生成结果将显示在右侧输出节点", self.lookbook)
        self.assertNotIn("ecom-node-result-empty", self.lookbook)
        self.assertNotIn('ecom-node-result-grid">${outputs.map', self.lookbook)
        self.assertIn('data-lookbook-run aria-busy="${node.running?\'true\':\'false\'}"', self.lookbook)

    def test_lookbook_runs_create_independent_pending_tasks(self):
        start = self.canvas.index("async function runLookbookNode")
        end = self.canvas.index("function bindClassicEcommerceNode", start)
        body = self.canvas[start:end]
        self.assertNotIn("node.running && !opts.cascade", body)
        self.assertIn("outputForNode(node,520,true)", body)
        self.assertIn("canvasTaskType:'ecommerce-lookbook'", body)
        self.assertIn("out._pending = [...(out._pending || []),", body)
        self.assertIn("setTimeout(() =>", body)
        self.assertIn("pollEcommerceLookbookTask(taskId,{cascadeTargetId})", body)
        self.assertIn("p.canvasTaskType === 'ecommerce-lookbook'", self.canvas)

    def test_lookbook_connected_inputs_preserve_semantic_reference_types(self):
        self.assertIn("const referenceTypes = {'lookbook-person':'subject'", self.canvas)
        self.assertIn("reference_type:referenceTypes[entry.connection.inputRole] || 'prop'", self.canvas)

    def test_lookbook_generation_uses_node_count_instead_of_legacy_two_default(self):
        start = self.canvas.index("async function runLookbookNode")
        end = self.canvas.index("function bindClassicEcommerceNode", start)
        body = self.canvas[start:end]
        self.assertIn("window.CanvasLookbookNode?.normalize?.(node)", body)
        self.assertIn("Number(node.count || 4)", body)
        self.assertNotIn("Number(node.count || 2)", body)
        self.assertIn("count, parent_task_id:''", body)

    def test_lookbook_submission_uses_stage_aware_polling(self):
        start = self.canvas.index("async function runLookbookNode")
        end = self.canvas.index("function bindClassicEcommerceNode", start)
        body = self.canvas[start:end]
        self.assertIn("sourceInstruction", body)
        self.assertIn("正在综合参考图，构思以服装为主的故事与立意", body)
        self.assertIn("await pollEcommerceLookbookTask(taskId,{cascadeTargetId})", body)

    def test_new_lookbook_defaults_to_four_coordinated_images(self):
        self.assertIn("count:4,generatedOutputs", self.lookbook)

    def test_story_mode_accepts_twenty_images_and_tracks_manual_settings(self):
        self.assertIn("lookbookMode:'story-campaign'", self.lookbook)
        self.assertIn("node.lookbookMode=String(node.lookbookMode||'story-campaign')", self.lookbook)
        self.assertIn('max="20"', self.lookbook)
        self.assertIn("clamp(control.value,1,20)", self.lookbook)
        self.assertIn("lookbook_mode:String(node.lookbookMode || 'story-campaign')", self.canvas)
        self.assertIn("lookbook_manual_overrides:node.lookbookManualOverrides || {}", self.canvas)

    def test_storyboard_state_is_persisted_and_sent_with_the_next_run(self):
        self.assertIn("lookbookShotCards=Array.isArray(node.lookbookShotCards)?node.lookbookShotCards:[]", self.lookbook)
        self.assertIn("lookbook_bible:node.lookbookBible || {}", self.canvas)
        self.assertIn("lookbook_shot_cards:node.lookbookShotCards || []", self.canvas)
        self.assertIn("node.lookbookShotCards = task.lookbook_shot_cards", self.canvas)

    def test_lookbook_output_creates_one_pending_slot_per_requested_image_and_consumes_partial_results(self):
        self.assertIn("Array.from({length:count}, () => uid('p'))", self.canvas)
        self.assertIn("lookbookSlotIndex:index + 1", self.canvas)
        self.assertIn("syncEcommerceLookbookPartial(taskId, task)", self.canvas)
        self.assertIn("partial_result", self.canvas)
        self.assertIn("resizeEcommerceLookbookPendingGroup(out, pendingGroupId, Number(created.count), pending)", self.canvas)

    def test_lookbook_partial_slots_are_resized_to_server_text_count(self):
        start = self.canvas.index("function resizeEcommerceLookbookPendingGroup")
        end = self.canvas.index("function syncEcommerceLookbookPartial", start)
        body = self.canvas[start:end]
        self.assertIn("Math.min(20, Number(total || 1))", body)
        self.assertIn("lookbookSlotIndex:index + 1", body)
        self.assertIn("out._pending.push(...keep)", body)

    def test_story_prompt_only_authorizes_layout_when_brief_explicitly_requests_it(self):
        self.assertIn("parse_lookbook_layout_intent", self.story)
        self.assertIn("EDITORIAL-LAYOUT AUTHORIZATION", self.story)
        self.assertIn("SINGLE-FRAME HARD STOP", self.story)
        self.assertIn("feature=lookbook-text-count-priority.1", self.html)
        self.assertIn("feature=lookbook-series-anchor.1", self.html)


if __name__ == "__main__":
    unittest.main()
