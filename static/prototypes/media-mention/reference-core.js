(function (root) {
    'use strict';
    // 演示引用编译层：不包含供应商完整请求、授权或生成接口。
    const profiles = Object.freeze({
        image: {name:'Gemini / GPT Image', kinds:['image'], limits:{image:20}, label:(kind,n)=>`图${n}`},
        seedance: {name:'Seedance 2.0 / 2.5 · 多参考', kinds:['image','video'], limits:{image:12,video:3}, label:(kind,n)=>`${kind==='image'?'图片':'视频'}${n}`},
        h3: {name:'MiniMax H3 · 多参考', kinds:['image','video'], limits:{image:9,video:3}, label:(kind,n)=>`<${kind==='image'?'Picture':'Video'} ${n}>`},
        kling: {name:'Kling Omni · 多参考', kinds:['image','video'], limits:{image:12,video:1}, label:(kind,n)=>`<<<${kind}_${n}>>>`}
    });
    function compile(parts, assets, profileId, inputIds=[]) {
        const profile=profiles[profileId];
        if(!profile) throw new Error('请选择有效的生成模型。');
        const byId=new Map(assets.map(asset=>[asset.id,asset]));
        const bySource=new Map();
        const refs=[];
        const counts={image:0,video:0};
        const add=id=>{
            const asset=byId.get(id);
            if(!asset?.url) throw new Error('有引用素材已失效，请重新选择。');
            if(!profile.kinds.includes(asset.kind)) throw new Error(`${profile.name} 不接受${asset.kind==='video'?'视频':'此类型'}参考「${asset.name}」。请更换模型或移除该引用。`);
            const key=`${asset.kind}:${asset.url}`;
            if(bySource.has(key))return bySource.get(key);
            const index=++counts[asset.kind];
            if(index>profile.limits[asset.kind]) throw new Error(`${profile.name} 的${asset.kind==='image'?'图片':'视频'}参考超出本演示支持上限 ${profile.limits[asset.kind]}。`);
            const item={id:asset.id,kind:asset.kind,index,label:profile.label(asset.kind,index),name:asset.name,url:asset.url,poster:asset.poster || ''};
            bySource.set(key,item);refs.push(item);return item;
        };
        let body='';
        for(const part of parts){
            if(part.type==='text') body+=part.text;
            else if(part.type==='ref') body+=add(part.assetId).label;
        }
        // 先按正文引用顺序排列，再追加节点上尚未提及的输入；真实附件必须采用同一顺序。
        inputIds.forEach(add);
        body=body.trim();
        if(!body) throw new Error('请先填写生成描述。');
        const mapping=refs.map(ref=>`${ref.label}：${ref.name}`).join('\n');
        return {
            profile:profileId,
            prompt:mapping?`素材对应关系：\n${mapping}\n\n生成要求：\n${body}`:body,
            body,
            images:refs.filter(ref=>ref.kind==='image').map(ref=>ref.url),
            videos:refs.filter(ref=>ref.kind==='video').map(ref=>ref.url),
            references:refs,
            mentionCount:parts.filter(part=>part.type==='ref').length
        };
    }
    root.MediaReferenceCore={profiles,compile};
    if(typeof module!=='undefined') module.exports=root.MediaReferenceCore;
})(typeof window==='undefined'?globalThis:window);
