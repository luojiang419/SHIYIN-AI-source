(function(root,factory){
    const api=factory();
    if(typeof module==='object'&&module.exports) module.exports=api;
    else root.BatchOutfitPlanner=api;
})(typeof globalThis==='object'?globalThis:this,function(){
    'use strict';
    const ROLE_NAMES={top:'上衣',bottom:'裙装 / 下装',boots:'鞋靴',reference:'其他参考'};
    const clone=value=>JSON.parse(JSON.stringify(value));
    const unique=items=>{const seen=new Set();return (items||[]).filter(item=>item?.url&&!seen.has(item.url)&&seen.add(item.url));};
    function build(input){
        const targets=unique(input.targets),shared=unique(input.shared),config=input.config||{};
        const overrides=config.overrides||{},roles=config.roles||{},disabled=new Set(config.disabled||[]);
        const active=shared.filter(item=>!disabled.has(item.id));
        const errors=[];
        if(!targets.length)errors.push('请将人物图片或图片组连接到 A 目标端口。');
        if(!active.length)errors.push('请将衣物素材连接到 B 参考端口，并至少启用一件。');
        const assigned=new Set();
        for(const item of active){
            if(!roles[item.id])errors.push(`请为 ${item.name||'素材'} 选择衣物角色。`);
            const role=roles[item.id]||'reference';
            if(!(role in ROLE_NAMES))errors.push('素材角色无效，请重新选择。');
            if(role!=='reference'&&assigned.has(role))errors.push(`同一套中存在重复${ROLE_NAMES[role]}，请停用一件或拆分套装。`);
            assigned.add(role);
        }
        if([...targets,...active].some(item=>String(item.url).startsWith('blob:')))errors.push('请等待图片上传完成后再执行，临时浏览器图片不能作为持久任务参考。');
        if(/⟦ref:/.test([config.instruction,...Object.values(overrides).map(o=>o.note||'')].join('\n')))errors.push('共享素材请从 B 端口配置，补充要求暂不接受额外 @引用。');
        const tasks=[];
        for(const target of targets){
            const override=overrides[target.id]||{};
            if(override.enabled===false)continue;
            const excluded=new Set(override.excluded||[]);
            const refs=active.filter(item=>!excluded.has(item.id));
            if(!refs.length){errors.push(`${target.name} 没有可用的衣物参考。`);continue;}
            const ordered=refs.slice().sort((a,b)=>['top','bottom','boots','reference'].indexOf(roles[a.id]||'reference')-['top','bottom','boots','reference'].indexOf(roles[b.id]||'reference'));
            const attachments=unique([target,...ordered]);
            if(ordered.some(ref=>ref.url===target.url))errors.push(`${target.name} 同时被用作目标和衣物，请检查连线。`);
            if(attachments.length>(input.maxReferences||14))errors.push(`${target.name} 的参考数量超过当前模型上限。`);
            const lines=['图1是本项唯一待编辑的目标图。'];
            ordered.forEach(ref=>{
                const index=attachments.findIndex(item=>item.url===ref.url)+1;
                lines.push(`将图${index}中的${ROLE_NAMES[roles[ref.id]||'reference']}应用到图1对应画内部位，只参考指定单品，不复制参考人物、身体姿态、手部或背景。`);
            });
            const keep=config.preserve||{identity:true,pose:true,scene:true,frame:true};
            const labels={identity:'人物身份、面部和体型',pose:'姿态和手的位置',scene:'原背景、光线和镜头透视',frame:'原景别、人物大小和裁切边界'};
            const locks=Object.keys(labels).filter(key=>keep[key]);
            if(locks.length)lines.push('尽量保留图1的'+locks.map(key=>labels[key]).join('、')+'。');
            if(override.framing==='close')lines.push('本项为腰腹、裙装与大腿局部近景。保持画面边界，不拉远镜头、不增加身体可见范围。画外部位继续保持画外。');
            else if(keep.frame)lines.push('只编辑原图可见部分，不扩图，不补全画外身体。');
            lines.push('衣物贴合身体，保持合理的褶皱、透视与遮挡关系。');
            if(String(config.instruction||'').trim())lines.push('共同补充要求：'+config.instruction.trim());
            if(String(override.note||'').trim())lines.push('本项补充要求：'+override.note.trim());
            tasks.push({id:'task-'+encodeURIComponent(target.id),index:tasks.length,target:clone(target),shared:clone(ordered),
                reference_images:attachments.map(ref=>({url:ref.url,name:ref.name,kind:'image'})),prompt:lines.join('\n'),
                excluded:[...excluded],framing:override.framing||'original',status:'planned',attempt:0});
        }
        if(targets.length&&!tasks.length&&!errors.length)errors.push('请至少启用一个目标任务。');
        return {schema:'batch-outfit-plan.v1',taskCount:tasks.length,targets:clone(targets),shared:clone(shared),
            tasks,errors:[...new Set(errors)],valid:!errors.length,
            settings:clone(input.settings||{}),config:clone(config)};
    }
    return {ROLE_NAMES,build};
});
