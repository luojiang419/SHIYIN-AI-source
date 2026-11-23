from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
FILM = (ROOT / "static" / "js" / "canvas-film-nodes.js").read_text(encoding="utf-8")
STORYBOARD = (ROOT / "static" / "js" / "canvas-film-storyboard.js").read_text(encoding="utf-8")
CLASSIC = (ROOT / "static" / "js" / "canvas.js").read_text(encoding="utf-8")
SMART = (ROOT / "static" / "js" / "smart-canvas.js").read_text(encoding="utf-8")
CLASSIC_HTML = (ROOT / "static" / "canvas.html").read_text(encoding="utf-8")
SMART_HTML = (ROOT / "static" / "smart-canvas.html").read_text(encoding="utf-8")
FILM_CSS = (ROOT / "static" / "css" / "canvas-film-nodes.css").read_text(encoding="utf-8")
SMART_CSS = (ROOT / "static" / "css" / "smart-canvas.css").read_text(encoding="utf-8")
MAIN = (ROOT / "main.py").read_text(encoding="utf-8")


def test_film_domain_module_defines_both_nodes_and_dynamic_role_ports():
    assert "['film-storyboard','film-video','film-character-sheet']" in FILM
    assert "actorCount = clamp(node.actorCount || 1, 1, 8)" in FILM
    assert "role:`actor-${i}`" in FILM
    assert "role:`outfit-${i}`" in FILM
    assert "role:`prop-${i}`" in FILM
    assert "data-film-action=\"add-actor\"" in FILM


def test_line_art_storyboard_node_is_a_first_class_film_node_with_settings():
    assert "const LINE_ART_TYPE = 'film-line-art';" in FILM
    assert "'film-line-art':'生成线稿分镜'" in FILM
    assert "{role:'source',label:'视频帧 / 分镜组'" in FILM
    assert "film-line-art-settings" in FILM
    assert "data-film-field=\"quality\"" in FILM
    assert "function lineArtPrompt(node)" in FILM


def test_line_art_storyboard_node_is_registered_in_both_film_creation_menus():
    assert "menuAdd('film-line-art')" in CLASSIC_HTML
    assert "data-create-type=\"film-line-art\"" in SMART_HTML
    assert "{type:'film-line-art', label:'生成线稿分镜'" in CLASSIC
    assert "type === 'film-line-art'" in SMART


def test_line_art_storyboard_node_has_classic_and_smart_execution_branches():
    assert "async function runFilmLineArtNode(node, opts={})" in CLASSIC
    assert "if(node.type === 'film-line-art') return runFilmLineArtNode(node,opts);" in CLASSIC
    assert "if(node.specialType === 'film-line-art')" in SMART
    assert "window.CanvasFilmNodes.lineArtPrompt(node)" in SMART
    assert "if(filmPorts.length || inputPorts.length > 1)" in CLASSIC


def test_line_art_storyboard_reuses_batch_image_collection_and_parallel_submission():
    assert "const refs=batchGeneratorImageRefs(node)" in CLASSIC
    assert "const submissions=await Promise.allSettled(plans.map(plan=>createCanvasImageTask" in CLASSIC
    assert "const statuses=await Promise.all(accepted.map(plan=>pollCanvasImageTask" in CLASSIC
    assert "async function runSmartFilmLineArtNode(node)" in SMART
    assert "return runSmartBatchGenerator(node,{prompt:window.CanvasFilmNodes.lineArtPrompt(node)" in SMART
    assert "smartBatchInputRefs(node)" in SMART
    assert "smartBatchRunSettingsForRef(baseSettings, ref)" in SMART
    assert "outputKey:'lineArtOutputNodeId'" in SMART


def test_film_video_ports_are_grouped_per_actor_and_support_inherited_count():
    assert "function effectiveActorCount(node)" in FILM
    assert "node?.autoActorCount || 0" in FILM
    actor_group = "{role:`actor-${i}`,label:actorLabel(i,'演员')"
    outfit_group = "{role:`outfit-${i}`,label:`服装${String.fromCharCode(65+i)}`"
    prop_group = "{role:`prop-${i}`,label:`道具${String.fromCharCode(65+i)}`"
    assert FILM.index(actor_group) < FILM.index(outfit_group) < FILM.index(prop_group)
    assert ".map((port,index) => inputSlotHtml" in FILM


def test_film_storyboard_ports_match_video_actor_groups_and_keep_scene_sketch_last():
    assert "'film-storyboard': ['actor','outfit','prop','scene','sketch','depth','reference']" in FILM
    assert "...Array.from({length:count}, (_,i) => actorAssetPorts(i,'演员')).flat()" in FILM
    assert "{role:'scene',label:'场景'" in FILM
    assert "{role:'sketch',label:'线稿分镜'" in FILM


def test_film_storyboard_depth_preview_and_real_progress_are_shared_by_both_canvases():
    assert "function depthPreviewHtml(node,ref)" in FILM
    assert "film-depth-preview is-ready" in FILM
    assert "function depthReferences(plans=[])" in STORYBOARD
    assert "function applyDepthState(node,event)" in STORYBOARD
    assert "正在提取参考图深度 ${position} · ${done}" in STORYBOARD
    assert "onDepthState:event=>{ api.applyDepthState(node,event)" in CLASSIC
    assert "onDepthState:event=>{ window.CanvasFilmStoryboard.applyDepthState(node,event)" in SMART


def test_film_product_detail_mapping_is_preserved_for_realistic_storyboards():
    assert "sourceRole:String(item?.sourceRole || ref?.sourceRole || ref?.role || ref?.reference_type || '')" in FILM
    assert "${label}产品细节" in FILM
    assert "产品主图与产品细节均为同一产品的证据" in FILM
    assert "isProductDetail:String(ref?.role || ref?.reference_type || '').toLowerCase() === 'detail'" in CLASSIC


def test_film_video_reuses_storyboard_actor_outfit_and_prop_assets_downstream():
    assert "function classicFilmInheritedAssets(node)" in CLASSIC
    assert "function smartFilmInheritedAssets(node)" in SMART
    for source in (CLASSIC, SMART):
        assert "/^(actor|outfit|prop)-\\d+$/.test(connection.inputRole" in source
        assert "autoReuse:true" in source
        assert "connectedFilmRoles" in source


def test_classic_film_accepts_ecommerce_product_sources_for_outfit_and_prop_ports():
    assert "'ecom-model','ecom-product','ecom-scene','ecom-compose'" in CLASSIC


def test_film_canvases_trace_storyboard_actor_assets_for_reuse():
    assert "function classicFilmInheritedActorAssets(node)" in CLASSIC
    assert "classicFilmStoryboardAncestors(connection.from)" in CLASSIC
    assert "function smartFilmInheritedActorAssets(node)" in SMART
    assert "smartFilmStoryboardAncestors(connection.from)" in SMART
    assert "autoReuse:true" in CLASSIC
    assert "autoReuse:true" in SMART


def test_film_mapping_has_model_specific_rules_and_at_insertion():
    for marker in ("MODEL_RULES", "jimeng", "kling", "minimax", "<Picture {index}>", "资产映射："):
        assert marker in FILM
    assert "before.match(/@([^\\s@]*)$/)" in FILM
    assert "data-film-mention-index" in FILM
    assert "event.key==='Enter'" in FILM
    assert "currentRefs=built.refs.filter" in FILM
    assert "<${kind === 'video' ? 'Video' : 'Audio'} ${refIndex}>" in FILM
    assert "fetch('/api/canvas-llm'" in FILM


def test_film_mapping_is_above_prompt_and_uses_semantic_asset_labels():
    body = FILM[FILM.index('function bodyHtml'):]
    assert body.index('data-film-mapping') < body.index('data-film-field="prompt"')
    assert "ref.roleLabel || '参考资产'" in FILM
    assert "scene:'场景',sketch:'线稿分镜'" in FILM


def test_film_video_storyboard_role_keeps_all_connected_references_in_port_order():
    assert "同一输入端口允许挂接多张参考图" in FILM
    assert "const roleRefs = byRole.get(port.role) || [];" in FILM
    assert ".slice(-1)" not in FILM
    assert "assetIndex:index + 1" in FILM


def test_film_video_only_parses_multiple_shots_from_multiple_storyboard_references():
    assert "const storyboardRefs=mappedRefs.filter(item=>item.inputRole === 'storyboard');" in FILM
    assert "const shouldParseMultipleShots=node.type === 'film-video' && storyboardRefs.length > 1;" in FILM
    assert "演员、服装和道具仅用于资产一致性绑定，不得因其数量拆分多镜头" in FILM
    assert "只按分镜图输入端的多张参考图解析多镜头" in FILM


def test_classic_and_smart_film_ports_allow_multiple_reference_connections():
    assert "function classicFilmInputAllowsMultiple(nodeId, inputRole)" in CLASSIC
    assert "!classicFilmInputAllowsMultiple(toId, inputRole)" in CLASSIC
    assert "const isFilmInput=Boolean(target && (target.specialType === 'film-storyboard' || target.specialType === 'film-video') && inputRole);" in SMART
    assert "&& !isFilmInput" in SMART


def test_film_kling_mapping_uses_official_omni_reference_and_input_names():
    assert "template:'<<<image_{index}>>>={role}'" in FILM
    assert "画面中可复用的演员、服装、道具或产品主体按首次出现顺序使用" in FILM
    assert "normalizeKlingPrompt" in FILM
    assert "image_labels" in FILM


def test_film_mapping_ui_shows_numeric_order_before_asset_label():
    assert "<b>${index + 1}. ${esc(ref.roleLabel || '参考资产')}</b>" in FILM


def test_film_input_status_accepts_a_live_connection_without_a_resolved_url():
    assert "options.connected?.(node, port.role)" in FILM
    assert "connected:(target, role) => connections.some" in CLASSIC
    assert "connected:(target, role) => (canvas?.connections || []).some" in SMART


def test_film_aspect_ratio_aliases_do_not_fall_back_to_square_size():
    assert "'16:9':'wide'" in CLASSIC
    assert "'9:16':'story'" in CLASSIC
    assert "'16:9':'wide'" in SMART
    assert "'9:16':'story'" in SMART
    assert "const size=apiImageSize(snapshot.aspectRatio || '16:9',snapshot.resolution || '2k')" in CLASSIC


def test_film_runs_create_pending_outputs_before_waiting_for_results():
    assert "const out=outputForNode(node,560,true)" in CLASSIC
    assert "out._pending=[...(out._pending || []),pending]" in CLASSIC
    assert "pending.canvasTaskId=task.task_id" in CLASSIC
    assert "output=createPendingOutputFromSource(node,1,meta" in SMART
    assert "output.filmSourceNodeId=node.id" in SMART
    assert "finalizeSmartPendingTask(output,task.taskId,images,'image')" in SMART
    assert "status:'error'" in SMART


def test_classic_canvas_drops_non_resumable_output_placeholders_when_opening_canvas():
    assert "function pruneCanvasRuntimeCollections(options={})" in CLASSIC
    assert "const dropOrphanPending = options.dropOrphanPending === true;" in CLASSIC
    assert "const retainedPending = pending.filter(item => item?.canvasTaskId || item?.recoverTaskId);" in CLASSIC
    assert "pruneCanvasRuntimeCollections({dropOrphanPending:true});" in CLASSIC
    # 远端增量同步不能清理当前正在提交、尚未拿到任务 ID 的占位。
    assert "pruneCanvasRuntimeCollections();" in CLASSIC
    assert "function pruneCompletedOrphanOutputPending()" in CLASSIC
    assert "source.running !== true && source.runStatus === 'done'" in CLASSIC
    assert "function refreshOutputTimer(skipOrphanPrune=false)" in CLASSIC


def test_film_runs_allow_parallel_clicks_and_keep_independent_smart_outputs():
    assert "if(!node) return;" in CLASSIC
    assert "classicFilmHasActiveRun(node,out)" in CLASSIC
    assert "if(!node || !window.CanvasFilmNodes) return;" in SMART
    assert "const smartFilmActiveRuns = new Map();" in SMART
    assert "const output=createPendingOutputFromSource(node,1,meta" in SMART
    assert "每次点击都建立独立输出节点" in SMART
    assert "生成中（可继续）" in FILM


def test_both_canvas_entries_expose_secondary_film_menu_and_shared_module():
    assert "/static/js/canvas-film-nodes.js" in CLASSIC_HTML
    assert "/static/js/canvas-film-nodes.js" in SMART_HTML
    assert "data-film-menu-host" in CLASSIC_HTML
    assert "data-create-type=\"film-storyboard\"" in SMART_HTML
    assert "data-create-type=\"film-video\"" in SMART_HTML
    assert "function addFilmNode(type, point)" in CLASSIC
    assert "function createFilmNode(type, point)" in SMART


def test_both_canvas_runtimes_bind_film_nodes_and_parse_visuals():
    assert "if(window.CanvasFilmNodes?.isType?.(node.type)) bindClassicFilmNode(el,node);" in CLASSIC
    assert "node.specialType === 'film-storyboard' || node.specialType === 'film-video'" in SMART
    assert "runSmartFilmNode(changed)" in SMART
    assert "runFilmNode(changed.id," in CLASSIC


def test_film_input_slots_match_three_view_layout_and_keep_labels_inside_content():
    for token in ("var(--strong)", "var(--soft)", "var(--line)", "var(--text)", "var(--muted)"):
        assert token in FILM_CSS
    assert "film-input-list" in FILM
    assert "film-input-row" in FILM
    assert "top:calc(125px + var(--film-port-index) * 36px)" in FILM_CSS
    assert "top:calc(74px + var(--film-port-index) * 36px)" in FILM_CSS
    assert "right:100%" not in FILM_CSS
    assert ".film-input-row strong" in FILM_CSS
    assert "grid-template-columns:minmax(0,1fr) minmax(0,1fr)" in FILM_CSS
    assert "rgba(124,58,237" not in FILM_CSS
    assert "rgba(139,92,246" not in FILM_CSS
    assert "rgba(124,58,237" not in SMART_CSS


def test_film_variants_use_their_parent_generation_model_sources():
    assert "imageProviderOptions:filmSmartImageProviderOptions" in SMART
    assert "imageModelOptions:filmSmartImageModelOptions" in SMART
    assert "const provider=filmSmartImageProviderId(node)" in SMART
    assert "if(isKlingVideoNode(node)) ensureKlingCapabilities();" in CLASSIC


def test_classic_film_video_defaults_to_kling_video_3_0_omni_and_resolves_real_model():
    assert "const KLING_VIDEO_3_0_OMNI_MODEL = 'kling-v3-omni';" in CLASSIC
    assert "videoApiProviders().find(provider => provider.id === 'kling-cli')" in CLASSIC
    assert "preferredKlingOmniModel" in CLASSIC
    assert "if(providerId === 'kling-cli' && isKlingOmni30Model(node.model))" in CLASSIC
    assert "result.get(\"model\") or payload.model" in MAIN


def test_film_video_switches_to_minimax_h3_specific_settings_panel():
    assert "const H3_RESOLUTION_PRESETS = [" in FILM
    assert "function h3VideoSettingsHtml(node" in FILM
    assert "film-video-settings-h3" in FILM
    assert "采样步数" in FILM
    assert "data-film-field=\"steps\"" in FILM
    assert "data-film-toggle=\"multimodal\"" in FILM
    assert "data-film-toggle=\"useFrameRoles\"" in FILM
    assert "videoIsH3 = node.type === 'film-video' && modelRule(node.apiProvider, node.model).id === 'minimax'" in FILM


def test_film_video_h3_settings_reuse_a_self_contained_parameter_grid():
    for class_name in (
        "film-video-provider-grid",
        "film-video-primary-grid",
        "film-video-secondary-grid",
        "film-video-toggle-grid",
        "film-video-reference-field",
    ):
        assert class_name in FILM
        assert class_name in FILM_CSS
    assert ".film-video-settings .film-video-primary-grid" in FILM_CSS
    assert "grid-template-columns:repeat(3,minmax(0,1fr))" in FILM_CSS
    assert "align-items:stretch" in FILM_CSS
    assert ".film-video-settings .film-video-toggle-grid" in FILM_CSS
    assert "grid-template-columns:repeat(2,minmax(0,1fr))" in FILM_CSS
    assert ".film-video-settings .setting-check .check-dot" in FILM_CSS
    assert "class=\"muted-note film-video-h3-note\"" in FILM
    assert "film-video-model-note" not in FILM


def test_generic_and_h3_film_video_panels_share_the_same_control_language():
    assert FILM.count('class="gen-settings-row film-video-provider-grid"') == 5
    assert FILM.count('class="gen-settings-row film-video-primary-grid"') == 3
    assert FILM.count('class="select-lite" data-film-field="apiProvider"') == 5
    assert FILM.count('class="select-lite" data-film-field="model"') == 5
    assert ".film-video-settings .select-lite" in FILM_CSS
    assert ".film-video-settings .setting-input" in FILM_CSS
    assert "2026.09.04.film-video-layout.1" in CLASSIC_HTML
    assert "2026.09.04.film-video-layout.1" in SMART_HTML


def test_film_video_model_switching_uses_content_height_and_stable_width_limits():
    assert "const fitPrompt = () => node.type === 'film-video' ? false" in FILM
    assert "film-video-settings-linkfox" in FILM
    assert 'class="gen-settings-row film-video-provider-grid"' in FILM
    assert "const CLASSIC_FILM_VIDEO_NODE_MIN_WIDTH = 520;" in CLASSIC
    assert "const CLASSIC_FILM_VIDEO_NODE_MAX_WIDTH = 620;" in CLASSIC
    assert "type === 'film-video' ? CLASSIC_FILM_VIDEO_NODE_MAX_WIDTH" in CLASSIC
    assert ".node.auto-height-node.film-video-node .film-prompt-field textarea" in FILM_CSS
    assert "height:96px" in FILM_CSS
    assert ".node.auto-height-node.film-video-node .film-mapping-list" in FILM_CSS
    assert "feature=film-video-model-fit.1" in CLASSIC_HTML


def test_smart_film_video_ignores_legacy_height_and_only_resizes_horizontally():
    assert "const SMART_FILM_VIDEO_NODE_MIN_WIDTH = 520;" in SMART
    assert "const SMART_FILM_VIDEO_NODE_MAX_WIDTH = 620;" in SMART
    assert "function smartNodeUsesContentHeight(node)" in SMART
    assert "smart-auto-height-node" in SMART
    assert "delete node.h;" in SMART
    assert "if(smartNodeUsesContentHeight(node))" in SMART
    assert "el.style.height = 'auto';" in SMART
    assert ".smart-auto-height-node .node-resize-handle { cursor:ew-resize; }" in SMART_CSS
    assert ".smart-special-node.smart-film-video-node.smart-auto-height-node .film-node-scroll" in FILM_CSS
    assert "overflow-y:visible" in FILM_CSS
    assert "feature=film-video-model-fit.1" in SMART_HTML


def test_film_video_h3_settings_are_normalized_and_submitted_on_both_canvases():
    assert "if(h3 && !isYouyunH3(node) && !H3_RESOLUTION_PRESETS.includes(node.resolution)) node.resolution = H3_DEFAULT_RESOLUTION;" in FILM
    assert "key==='steps' && previousRule.id === 'minimax'" in FILM
    assert "previousRule.id !== 'minimax'" in FILM
    assert "const steps = providerId === 'minimax-h3'" in CLASSIC
    assert "videoSteps:node.steps || settingsForNodeRun.videoSteps || 12" in SMART
    assert "videoMultimodal:node.multimodal !== undefined" in SMART
    assert "采样步数（4–30）" not in FILM
    assert "function syncH3Dimensions(node" in FILM
    assert "if(key==='resolution') syncH3Dimensions(node,'resolution');" in FILM
    assert "syncMiniMaxH3VideoDimensions(node, 'aspectRatio')" in CLASSIC
    assert "syncMiniMaxH3VideoDimensions(node, 'resolution')" in CLASSIC
    assert "if(isH3){\n            syncMiniMaxH3VideoDimensions(node, 'aspectRatio');" in CLASSIC


def test_classic_film_render_passes_image_model_sources_for_storyboard_node():
    compact_classic = " ".join(CLASSIC.split())
    assert "imageProviderOptions:filmNodeImageProviderOptions" in compact_classic
    assert "imageModelOptions:filmNodeImageModelOptions" in compact_classic
    assert "const payload={prompt:built.prompt,provider_id:snapshot.apiProvider" in CLASSIC


def test_film_connected_input_status_has_a_green_indicator_and_connected_label():
    assert "film-input-status-dot" in FILM
    assert "'<span class=\"film-input-status-dot\" aria-hidden=\"true\"></span>已连接'" in FILM
    assert ".film-input-status-dot" in FILM_CSS
    assert "background:#2fbf71" in FILM_CSS


def test_film_prompt_and_actions_use_scrollable_content_and_fixed_footer_hooks():
    assert 'class="film-node-scroll"' in FILM
    assert 'class="film-node-actions"' in FILM
    assert "bindScrollableText" in FILM
    assert "fitPrompt" in FILM
    assert ".film-node-scroll" in FILM_CSS
    assert "overflow-y:auto" in FILM_CSS
    assert "max-height:260px" in FILM_CSS


def test_smart_canvas_does_not_zoom_when_wheeling_film_prompt():
    assert '[data-film-field="prompt"]' in SMART


def test_video_preview_ffmpeg_uses_hidden_windows_process_flags():
    assert "def hidden_subprocess_window_kwargs()" in MAIN
    assert "getattr(subprocess, \"CREATE_NO_WINDOW\", 0x08000000)" in MAIN
    assert "subprocess.run(cmd, capture_output=True, text=True, timeout=60, **hidden_subprocess_window_kwargs())" in MAIN
