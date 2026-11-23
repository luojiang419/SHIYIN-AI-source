"""人物表演与机位强度分别设计，实际面部效果由看图验收。"""

PERFORMANCE_PLANNING_RULES = """人物表演也要导演：先根据用户完整情绪要求、服装气质和本次情境，确定performance_direction；相机激进不等于人物愤怒，安静也不等于面无表情。尊重用户明确的统一冷淡/无表情表达。
每个可读面部的micro_expression写本格为何产生反应、抓住哪个瞬间，以及肉眼可见的眼眉/嘴颊变化；可以用发生在身体感觉或眼前空间中的微小刺激，不编新人物或道具剧情。先有反应再选择神态，不能只写朝哪里看。
整组形成符合情境的表演温差与人物态度。用户未要求统一中性时，必须有一眼可读的表演峰值：从本次气氛中选合适的反应并抓在发生中的瞬间，不能所有格都停在反应结束后恢复的模特脸。比如明快情境可以真的笑开、忍不住笑出一口气，紧张情境可以有明确的眉眼与唇部发力；这只是幅度示意，按用户语境选择，不固定情绪菜单。
主要情绪变化必须真正在脸上读得出，不用“平静、专注、放松”换词，不把“嘴角略提、收住的笑意、几乎不笑”铺满整组。普通专注打量、轻微抬眉或“不笑但有力量”不能独自承担表演峰值；安排可见的眼眉与嘴颊协同变化，同时保留过渡。不要固定笑/怒/惊讶配额，也不要把全程微笑当新模板。
眼睑、眉峰、嘴角、唇部张合与面颊受力服务本次情绪，避免所有脸保持同一种微张嘴和模特凝视。面部不可见或太小时如实写清，不为了表情插入额外人像格。用户固定机位、冷峻或安静气氛照办，不因此停止具体表演设计。"""

PERFORMANCE_EXECUTION_RULES = """PERFORMANCE IS VISIBLE: execute each assigned facial reaction and its timing, including the intended eyelid/brow and mouth/cheek muscle changes, not just gaze direction or head angle. Preserve the same underlying facial anatomy and identity while allowing expression muscles to move; the reference photograph does not lock its expression. Do not flatten the assigned reactions into identical parted lips, blank fashion stares or barely raised mouth corners. Follow the user's emotional tone, including deliberate neutrality when requested; do not turn the series into compulsory smiles. Faces absent from an assigned crop remain absent."""

PERFORMANCE_QA = """人物表演专项验收：先单独看实际可读面部，逐格观察可见眼睑/眉部与嘴唇/面颊变化及情绪，再评整组。不能拿计划的micro_expression、视线方向、头部角度或换姿势作为表情已执行的证据。局部/背影/遮脸格不纳入可见表情比较。
除非用户明确要统一无表情/疏离冷淡，若大多数可读面部都维持相同呆滞凝视、松弛微张嘴或平直嘴角，缺乏可辨的反应与情绪温差，必须passed=false，issues指出内部格号。摄影、衣物保真、版式或高总分不能抵消此项；不得给90分以上。不能用“有专注/轻笑/自然变化”等泛称放行，须说出照片里实际看见的肌肉/表情证据。
不要强制微笑、露齿笑或无关的喜怒哀乐；安静、酷感可以有明确的目光张力与面部受力。用户有意的统一中性表演应按语义尊重，仍检查真实感。
输出简洁：同类表演问题合并列内部格号并给一句可见证据，不逐格重复服装/机位清单；通过时summary简述关键表演格，issues为空。"""
