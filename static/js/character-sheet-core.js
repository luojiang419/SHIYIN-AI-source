/* Static-image adaptation of H3 Character Sheet Designer v1.3 (abdd8c5).
 * Upstream code/conventions: Copyright (c) 2026 ukr8b3g-cmyk, MIT.
 * See /static/vendor/character-sheet/LICENSE.txt and NOTICE.txt.
 * This adapter uses its own layout and geometric guides; no upstream artwork.
 */
(function(root){
    'use strict';
    const VIEWS = {
        face_front:['正面肖像','One front-facing head-and-chest portrait. Both eyes visible.'],
        face_left:['左侧肖像','Strict anatomical left profile portrait; nose points to screen RIGHT, exactly one eye visible.'],
        face_right:['右侧肖像','Strict anatomical right profile portrait; nose points to screen LEFT, exactly one eye visible. Do not mirror asymmetric features.'],
        face_3q_left:['左前 45°','Head-and-chest portrait at 45 degrees, nose to screen RIGHT; both eyes visible with the far eye foreshortened.'],
        face_3q_right:['右前 45°','Head-and-chest portrait at 45 degrees, nose to screen LEFT; both eyes visible with the far eye foreshortened.'],
        face_back:['后脑肖像','Direct rear head-and-chest view; show the back of the head and hair, no face or eyes.'],
        body_front:['正面全身','Strict front full-body neutral standing view; face and torso square to the camera. Include the entire head and both feet with margins.'],
        body_left:['左侧全身','Strict 90-degree anatomical left full-body profile; nose, chest and toes point to screen RIGHT. Entire head and both feet visible.'],
        body_back:['背面全身','Direct rear full-body view; entire head and both feet visible. Face away, no turning the head.'],
        clothing_front:['服装正面','Extract the complete front of the referenced outfit as flat garment objects on white. No human, body, head or mannequin.'],
        clothing_back:['服装背面','Extract the complete rear of the referenced outfit as flat garment objects on white. No human, body, head or mannequin.'],
        hands:['双手细节','An isolated close-up of exactly two complete hands, one left and one right, cropped at wrists. Plain white background; no arms, torso or clothing behind the hands.'],
        feet:['鞋履细节','An isolated close-up of one left and one right complete foot or footwear. Include existing boot shafts. Plain white background, no torso. Preserve covered surfaces without invented cutouts.'],
    };
    const PRESETS = {five:['face_front','face_left','body_front','body_left','body_back'],seven:['face_front','face_left','body_front','body_left','body_back','hands','feet'],turnaround:['body_front','body_left','body_back'],head:Object.keys(VIEWS).slice(0,6),clothing:['clothing_front','clothing_back'],all:Object.keys(VIEWS)};
    const ROLES = {same_character:'同一人物补充',face:'脸部身份',head:'头部 / 发型',clothing:'整套服装',clothing_front:'服装正面',clothing_back:'服装背面',hands:'双手',footwear:'鞋履'};
    const ROLE_RULES = {same_character:'Supplement the SAME character and unseen consistent details; never introduce another identity or transfer pose, scene or framing.',face:'Use only facial anatomy, eyes, nose, mouth and facial skin; do not transfer hairstyle, clothing, pose or background.',head:'Use only head, face and hairstyle; do not transfer clothing, pose or background.',clothing:'Use only the complete outfit construction, layers, material, colors and markings; do not transfer the wearer identity or pose.',clothing_front:'Use only visible front garment construction and surface details; do not transfer wearer identity or pose.',clothing_back:'Use only visible rear garment construction and surface details; do not reveal the rear in a front view.',hands:'Use only the hands and their coverage; do not transfer identity, clothing or pose.',footwear:'Use only footwear construction, material, coverage and surface details; do not transfer identity or pose.'};
    const PARTS = {head_hair:'头发与头饰',face:'脸部',upper_clothing:'上装',back_clothing:'服装背面',lower_body:'下装',hands:'双手',footwear:'鞋履',other:'其他要求'};
    const STYLES = {none:'跟随参考原貌',photo:'写实摄影',anime:'动漫',semi_realistic_anime:'半写实动漫',realistic_painting:'写实绘画','3d':'3D 渲染',watercolor:'水彩',oil_painting:'油画',gouache:'水粉',colored_pencil:'彩铅'};
    const DEFAULT = {views:PRESETS.five,style:'none',useLayout:false,resolution:'2k',handState:'reference',footwearState:'reference',clothingType:'reference',referenceRoles:['same_character','same_character','same_character'],partPrompts:{}};
    function normalize(raw={}){
        const views=Object.keys(VIEWS).filter(id=>(Array.isArray(raw.views)?raw.views:DEFAULT.views).includes(id));
        return {...DEFAULT,...raw,views,style:Object.hasOwn(STYLES,raw.style)?raw.style:'none',
            useLayout:raw.useLayout===true,resolution:['1k','2k','4k'].includes(raw.resolution)?raw.resolution:'2k',
            handState:['reference','bare','gloved'].includes(raw.handState)?raw.handState:'reference',
            footwearState:['reference','shod','unshod'].includes(raw.footwearState)?raw.footwearState:'reference',
            clothingType:['reference','pants','skirt_robe'].includes(raw.clothingType)?raw.clothingType:'reference',
            referenceRoles:Array.from({length:3},(_,i)=>Object.hasOwn(ROLES,raw.referenceRoles?.[i])?raw.referenceRoles[i]:'same_character'),
            partPrompts:Object.fromEntries(Object.keys(PARTS).filter(id=>typeof raw.partPrompts?.[id]==='string').map(id=>[id,raw.partPrompts[id].slice(0,1000)]))};
    }
    function layoutFor(views){
        if(!views.length) throw new Error('请至少选择一个视图');
        const heads=views.filter(id=>id.startsWith('face_')), bodies=views.filter(id=>id.startsWith('body_')),
            clothing=views.filter(id=>id.startsWith('clothing_')), details=views.filter(id=>['hands','feet'].includes(id));
        const groups=[];
        if(heads.length){const cols=heads.length>2?2:1,rows=Math.ceil(heads.length/cols);groups.push({ids:heads,cols,rows,weight:.8*cols/rows});}
        if(bodies.length) groups.push({ids:bodies,cols:bodies.length,rows:1,weight:.43*bodies.length});
        if(clothing.length) groups.push({ids:clothing,cols:clothing.length,rows:1,weight:.48*clothing.length});
        if(details.length) groups.push({ids:details,cols:1,rows:details.length,weight:1.12/details.length});
        const total=groups.reduce((sum,g)=>sum+g.weight,0),width=Math.max(512,Math.round(1280*total)),height=1280;
        const margin=.006, gap=.006, usable=1-margin*2-gap*(groups.length-1),panels=[];
        let left=margin;
        groups.forEach(group=>{
            const groupWidth=usable*group.weight/total;
            group.ids.forEach((id,index)=>{
                const w=(groupWidth-gap*(group.cols-1))/group.cols,h=(1-margin*2-gap*(group.rows-1))/group.rows;
                panels.push({id,rect:[left+(index%group.cols)*(w+gap),margin+Math.floor(index/group.cols)*(h+gap),w,h].map(n=>Math.round(n*1e6)/1e6)});
            });
            left+=groupWidth+gap;
        });
        return {canvas:[width,height],panels};
    }
    function applies(part,id){
        if(part==='other') return true;
        if(part==='face') return !id.endsWith('_back') && (id.startsWith('face_')||id.startsWith('body_'));
        if(part==='head_hair') return id.startsWith('face_')||id.startsWith('body_');
        if(part==='back_clothing') return ['face_back','body_back','clothing_back'].includes(id);
        if(part==='upper_clothing') return id.startsWith('body_')||id.startsWith('face_')||id.startsWith('clothing_');
        if(part==='lower_body') return id.startsWith('body_')||id.startsWith('clothing_');
        if(part==='hands') return id.startsWith('body_')||id==='hands';
        return id.startsWith('body_')||id==='feet';
    }
    function compile(raw={},slots=[]){
        if(!Array.isArray(raw.views)||raw.views.some(id=>!Object.hasOwn(VIEWS,id))||!raw.views.length) throw new Error('请选择有效的角色视图');
        const settings=normalize(raw),layout=layoutFor(settings.views),plan=[{slot:0,role:'character',number:1}];
        if(settings.useLayout) plan.push({slot:'layout',role:'layout',number:plan.length+1});
        for(let i=1;i<4;i++) if(slots[i]?.url) plan.push({slot:i,role:settings.referenceRoles[i-1],number:plan.length+1});
        const medium=settings.style==='none'
            ? 'Lock the rendering medium to Reference image 1. If it is a photograph, all panels MUST remain photorealistic studio photographs of the exact same person: natural skin pores, photographic light, real fabric weave. A reference sheet is a layout, not an illustration style. Never convert a photograph to anime, drawings or painted concept art. If the primary image is illustration or CG, preserve that exact medium.'
            : settings.style==='photo' ? 'Every panel MUST be a photorealistic studio photograph of the reference identity with natural skin texture, photographic light and real material response. No illustration, anime or toon rendering.'
                : `Change rendering medium only to ${settings.style.replaceAll('_',' ')}; retain identity and garment construction.`;
        const lines=['Create ONE completed STATIC character reference sheet, not a video, comic or sequence.',medium,
            'Reference image 1 is the sole baseline character identity and complete outfit. Preserve exact facial anatomy, age, proportions, hair construction, garment inventory, pocket count and placement, sleeve length, fastenings, markings, trouser hems and footwear shaft height unless overridden by an explicit relevant directive. Infer unseen surfaces conservatively. Never mirror asymmetric features.',
            'All panels depict the SAME single character design, not independent redesigns. Plain white background. No extra views, characters, captions, labels, borders, lettering or watermark.',
            'Priorities: assigned view/camera/crop first; explicit scoped part requirements and appearance choices; dedicated part references (later matching reference wins); same-character supplements; primary reference for every unspecified detail. Never turn a character to reveal a hidden part.'];
        plan.slice(1).forEach(ref=>lines.push(ref.role==='layout'
            ? `Reference image ${ref.number} is ONLY a geometric layout guide. Use its region positions and framing; ignore its figures, colors and anatomy. Replace schematic shapes with the reference character; never copy the guide graphics.`
            : `Reference image ${ref.number} has role ${ref.role}. ${ROLE_RULES[ref.role]} Apply only to eligible visible parts, not other panels or unrelated attributes.`));
        if(settings.handState!=='reference') lines.push(`Where hands are actually visible: ${settings.handState==='bare'?'bare hands, no gloves':'wear gloves'}. Do not change camera or reveal hidden hands.`);
        if(settings.footwearState!=='reference') lines.push(`Full-body and feet panels: ${settings.footwearState==='shod'?'wear footwear':'bare feet, no footwear'}. Keep all unrelated appearance unchanged.`);
        if(settings.clothingType!=='reference') lines.push(`Outfit structure: ${settings.clothingType==='pants'?'pants':'skirt or robe'}, only changing the lower garment when necessary.`);
        lines.push(`Exactly ${settings.views.length} distinct panels. Rectangles are normalized [x,y,width,height] from the upper-left. Keep complete requested crops inside their regions, with clear white margins. Match full-body figure scale and align soles.`);
        layout.panels.forEach(panel=>{
            const scoped=Object.entries(settings.partPrompts).filter(([id,text])=>text.trim()&&applies(id,panel.id)).map(([id,text])=>`${id}: ${text}`);
            lines.push(`${panel.id}: rect ${JSON.stringify(panel.rect)}. ${VIEWS[panel.id][1]}${scoped.length?' Scoped requirements: '+scoped.join('; '):''}`);
        });
        lines.push('FINAL CHECK: '+medium+' Exact view count and facing directions, same identity and garment details in every applicable panel.');
        const ratios=[[1,1],[4,3],[3,4],[3,2],[2,3],[16,9],[9,16],[21,9]],ratio=layout.canvas[0]/layout.canvas[1];
        const [rw,rh]=ratios.reduce((best,pair)=>Math.abs(Math.log(pair[0]/pair[1]/ratio))<Math.abs(Math.log(best[0]/best[1]/ratio))?pair:best);
        const longest={'1k':1024,'2k':2048,'4k':4096}[settings.resolution],round=n=>Math.max(256,Math.round(n/16)*16);
        const width=rw>=rh?longest:round(longest*rw/rh),height=rw>=rh?round(longest*rh/rw):longest;
        return {settings,layout,referencePlan:plan,prompt:lines.join('\n\n'),size:`${width}x${height}`,aspectRatio:`${rw}:${rh}`,adapterVersion:'shiyin-static-v1'};
    }
    const api={VIEWS,PRESETS,ROLES,PARTS,STYLES,DEFAULT,normalize,compile,layoutFor};
    if(typeof module!=='undefined'&&module.exports) module.exports=api;
    else root.CharacterSheetCore=api;
})(typeof window!=='undefined'?window:globalThis);
