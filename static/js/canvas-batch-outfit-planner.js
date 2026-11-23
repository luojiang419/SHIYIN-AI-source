(function(root,factory){
    const api=factory();
    if(typeof module==='object'&&module.exports) module.exports=api;
    else root.BatchOutfitPlanner=api;
})(typeof globalThis==='object'?globalThis:this,function(){
    'use strict';
    const ROLE_NAMES={top:'上衣',bottom:'裙装 / 下装',boots:'鞋靴',reference:'其他参考'};
    const CATEGORIES=[
        {id:'target',role:'batch-targets',label:'目标人物',icon:'user-round'},
        {id:'pose',role:'batch-pose',label:'参考动作',icon:'person-standing',single:true},
        {id:'background',role:'batch-background',label:'背景参考',icon:'image',single:true},
        {id:'top',role:'batch-top',label:'上装',icon:'shirt',clothing:true},
        {id:'bottom',role:'batch-bottom',label:'下装',icon:'columns-2',clothing:true},
        {id:'boots',role:'batch-boots',label:'鞋靴',icon:'footprints',clothing:true},
        {id:'outer',role:'batch-outer',label:'外套',icon:'shirt',clothing:true},
        {id:'accessory',role:'batch-accessory',label:'配饰',icon:'shopping-bag',clothing:true},
        {id:'shared',role:'batch-shared',label:'共享参考',icon:'layers'}
    ];
    const CATEGORY_LABELS=Object.fromEntries(CATEGORIES.map(item=>[item.id,item.label]));
    const clone=value=>JSON.parse(JSON.stringify(value));
    const unique=items=>{const seen=new Set();return (items||[]).filter(item=>item?.url&&!seen.has(item.url)&&seen.add(item.url));};
    function build(input){
        if(input.config?.schema==='categories-v2')return buildCategories(input);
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
    function buildCategories(input){
        const config=input.config||{},errors=[],groups={},disabled=config.inputs||{};
        for(const category of CATEGORIES){
            const selection=disabled[category.id]||{};
            groups[category.id]=selection.enabled===false?[]:unique(input.groups?.[category.id]).filter(ref=>!(selection.disabled||[]).includes(ref.id)).map(ref=>({...ref,role:category.id}));
            if(category.single&&groups[category.id].length>1)errors.push(`${category.label}只允许一张，请移除多余图片。`);
        }
        const targets=groups.target,clothing=CATEGORIES.filter(c=>c.clothing&&groups[c.id].length);
        if(!targets.length)errors.push('请上传或连接至少一张目标人物图片。');
        if(!clothing.length)errors.push('请启用至少一类服装或配饰。');
        const all=Object.values(groups).flat();
        if(all.some(ref=>String(ref.url).startsWith('blob:')))errors.push('请等待图片上传完成后再执行。');
        const overrides=config.overrides||{},taskOverrides=config.taskOverrides||{};
        if(/⟦ref:/.test([config.instruction,...Object.values(overrides).map(o=>o.note||''),...Object.values(taskOverrides).map(o=>o.note||'')].join('\n')))errors.push('补充要求暂不接受额外@引用，请从分类输入添加参考图。');
        const maxTasks=Math.min(100,Number(input.maxTasks)||100),tasks=[];
        let anticipated=0;
        for(const target of targets){
            const baseOverride=overrides[target.id]||{};
            if(baseOverride.enabled===false)continue;
            const baseExcluded=new Set(baseOverride.excluded||[]);
            const categoryChoices=clothing.map(c=>groups[c.id].filter(ref=>!baseExcluded.has(ref.id))).filter(refs=>refs.length);
            if(!categoryChoices.length){errors.push(`${target.name}没有可用的服装参考。`);continue;}
            anticipated+=categoryChoices.reduce((count,refs)=>count*refs.length,1);
            if(anticipated>maxTasks){errors.push(`本轮组合超过${maxTasks}项，请减少目标或服装候选数量。`);break;}
            let combinations=[[]];
            for(const choices of categoryChoices)combinations=combinations.flatMap(combo=>choices.map(ref=>[...combo,ref]));
            for(const combination of combinations){
                const id='task-'+encodeURIComponent(JSON.stringify([target.id,...combination.map(ref=>ref.id)]));
                const override={...baseOverride,...(taskOverrides[id]||{})};
                if(override.enabled===false)continue;
                const excluded=new Set([...baseExcluded,...(override.excluded||[])]);
                const refs=[...groups.pose,...groups.background,...combination,...groups.shared].filter(ref=>!excluded.has(ref.id));
                if(!refs.some(ref=>CATEGORIES.some(c=>c.clothing&&c.id===ref.role))){errors.push(`${target.name}的搭配没有可用服装。`);continue;}
                const attachments=[target,...refs];
                if(new Set(attachments.map(ref=>ref.url)).size!==attachments.length)errors.push(`${target.name}的一项任务包含重复角色图片，请检查人物、动作、背景和衣物。`);
                if(attachments.length>(input.maxReferences||14))errors.push(`${target.name}的参考数量超过当前模型上限。`);
                const pose=refs.some(ref=>ref.role==='pose'),background=refs.some(ref=>ref.role==='background');
                const framing=override.framing==='close'?'close':background?'scene-auto':'original';
                const keep=config.preserve||{};
                const backgroundNumber=refs.findIndex(ref=>ref.role==='background')+2;
                const lines=[background?`以图${backgroundNumber}背景的原有空间、机位和环境构图为基底，重新拍摄一张包含图1人物的环境人像。图1只提供人物外观、姿态和已有可见身体，不是要沿用的构图底图。`:'图1是本项唯一待编辑的目标人物。'];
                if(keep.identity!==false)lines.push(background?'保留图1人物的身份、面部特征、发型、固有肤色和身形比例；肤色的受光明暗与色温应随新环境自然变化，不锁定原图打光。':'保留图1人物的身份、面部特征、发型、肤色和身形比例。');
                refs.forEach((ref,index)=>{
                    const number=index+2;
                    if(ref.role==='pose')lines.push(`图${number}只作为动作参考：让图1人物执行该图的身体、头部、手臂、手部和腿部姿态，不复制其人物身份、衣物或背景。`);
                    else if(ref.role==='background')lines.push(
                        `将目标背景替换为图${number}的环境；图${number}是本项唯一的背景与环境光依据，只参考场景，不复制其中人物、服装或动作。无论图1原本是室内、室外、棚拍、纯色或复杂背景，都必须彻底移除原背景、原场景道具及其残留，重新构建为参考环境。`,
                        `把换装后的人物作为真实位于图${number}场景中的主体重新成像，依据该场景光源方向、色温、强度、光比与软硬程度，重新计算面部、头发、皮肤和每件衣物上的明暗、阴影、高光、环境反射与反弹光；保留身份和服装固有颜色、材质细节，不沿用图1或衣物参考图的原始打光，也不只对整图套统一滤镜。`,
                        '匹配新场景的机位、地平线、透视、空间比例、遮挡和景深；在画面可见的身体与环境接触处生成可信的接触阴影及投影，方向、软硬和浓度与场景一致，有反射表面时匹配反射，不为落地补出画外身体。',
                        '重建发丝、衣物轮廓和半透明边缘的自然透光与环境染色，清除旧背景溢色、白边、黑边、光晕和抠图接缝；让人物与场景的清晰度、颗粒和曝光一致，呈现同一次实景拍摄的完整照片，禁止抠图粘贴、贴纸感、硬边拼接或人物悬浮。'
                    );
                    else if(ref.role==='shared')lines.push(`图${number}仅补充风格、材质和细节，不覆盖已指定的人物身份、动作、服装或背景。`);
                    else lines.push(`将图${number}中的${CATEGORY_LABELS[ref.role]}应用到图1对应画内部位，保留指定衣物的颜色、版型、材质和细节，不复制参考人物、其他衣物、身体动作或背景。`);
                });
                if(!pose&&keep.pose!==false)lines.push('保留图1原有身体姿态和手的位置。');
                if(!background&&keep.scene!==false)lines.push('保留图1原背景、光线、场景道具与镜头透视。');
                if(background)lines.push(
                    '先识别图1人物实际可见范围（全身、半身或局部），再识别背景中的地平线、消失点、地面与门窗、桌椅等尺度参照；先确定人物能真实站立或活动的位置和距离，再决定景别与画面占比，不直接套用原图人物大小。',
                    '以同一景深位置的门窗、家具和地面透视校准正常人体尺度；人物与环境共用同一机位和透视，近大远小必须由真实站位解释，不把人物默认放在镜头前的极近处，不出现人物高过同深度门框、桌椅像玩具或人物巨人化。允许根据景别对参考背景等比例缩放、裁切，选择其中适合人物站位的局部场景，不要求展示完整建筑；背景内部物体保持相互比例，不拉伸背景或单独缩小门窗桌椅。'
                );
                if(framing==='close')lines.push(background?'本项为局部近景，保持原有可见范围，不扩图、不拉远，不补全画外身体或衣物；自动选择与该局部视角相符的背景区域和拍摄距离，以同景深尺度匹配人物，不把整栋建筑压缩成近景人物身后的小模型。':'本项为局部近景，保持原有可见范围，不扩图、不拉远，不补全画外身体或衣物。');
                else if(background)lines.push(
                    '自动景别：根据参考场景的空间尺度、相机视野和人物可见范围，自动选用环境全景、中远景或中景；建筑、庭院等宽阔场景优先展示人物所处环境及合理地面，让人物自然位于场景中，保留足够空间参照。允许缩小人物画面占比、改变人物在画面中的位置、调整取景与拍摄距离，不锁定原人物大小、原景别或原裁切边界，不用人物顶满画面。',
                    '保留人体本身的身形比例和原图已知的身体范围；全身素材可呈现合理站位的全身，半身或局部素材仅使用已有可见身体，不能为拉远取景凭空补全未知身体。按输出画幅重新组织环境构图，不照搬棚拍特写的主体占比。'
                );
                else if(pose)lines.push('在原人物景别基础上适配新动作，不为局部目标补出画外身体。');
                else if(keep.frame!==false)lines.push('保留原人物大小、景别和裁切边界，不扩图、不补全画外身体。');
                lines.push('未指定替换的衣物保持原样，衣物贴合身体，褶皱、解剖、透视与遮挡自然。只输出一张完整照片，无拼贴、分屏或说明文字。');
                if(String(config.instruction||'').trim())lines.push('共同补充要求：'+config.instruction.trim());
                if(String(override.note||'').trim())lines.push('本项补充要求：'+override.note.trim());
                if(background&&framing!=='close')lines.push('最终取景决策：先自动判断背景中哪些区域适合人物，结合服装展示、可见身体和空间尺度选择景别，再对背景等比例缩放裁切，采用最适合的局部场景。选择环境全景时，全身人物可占成片高度约35%至55%；选择服装展示的全身中远景时，可占约55%至75%，背景也应相应取更近、更局部的场景。狭窄室内或背景本就是近距离场景时，选择与实际空间相符的中景；半身和局部人物则按已有身体范围选择中近景，不能照搬全身景别的占比。以上范围服从真实尺度而非硬性缩放指标；以同一站位深度的门洞为参照时，正常成人应明显低于门洞，不能通过压缩景深、扭曲背景或拉长人体凑比例。');
                if(background)lines.push('最终背景约束：已提供的背景参考必须生效；原背景保留开关、原构图保留及补充要求中的保留原图表述，均不得恢复图1背景或原始打光，也不得锁定原人物画面占比。先满足人物与环境的真实尺度，再选择景别；明确指定的局部近景保持可见身体范围。人物身份与衣物特征的保留不等于保留原图光照。');
                tasks.push({id,index:tasks.length,target:clone(target),shared:clone(refs),candidates:clone([...(groups.pose||[]),...(groups.background||[]),...combination,...groups.shared]),
                    reference_images:attachments.map(ref=>({url:ref.url,name:ref.name,kind:'image'})),reference_roles:attachments.map(ref=>CATEGORY_LABELS[ref.role]),
                    prompt:lines.join('\n'),excluded:[...excluded],framing,status:'planned',attempt:0,
                    label:target.name+' · '+combination.map(ref=>ref.name).join(' + ')});
            }
        }
        if(targets.length&&!tasks.length&&!errors.length)errors.push('请至少启用一个目标任务。');
        const shared=unique(CATEGORIES.filter(c=>c.id!=='target').flatMap(c=>groups[c.id]));
        return {schema:'batch-outfit-plan.v2',taskCount:tasks.length,targets:clone(targets),shared:clone(shared),groups:clone(groups),
            tasks,errors:[...new Set(errors)],valid:!errors.length,settings:clone(input.settings||{}),config:clone(config),
            dimensions:[{label:'目标',count:targets.length},...clothing.map(c=>({label:c.label,count:groups[c.id].length}))]};
    }
    return {ROLE_NAMES,CATEGORIES,CATEGORY_LABELS,build};
});
