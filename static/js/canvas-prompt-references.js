(function(global){
    'use strict';
    document.documentElement.classList.add('canvas-reference-page');
    const marker=/⟦ref:([a-zA-Z0-9_-]{1,96})⟧/g;
    let source=()=>[],library=null,loaded=0,loading=null;
    const mounted=new WeakMap();
    const liveEditors=new Set();
    new MutationObserver(()=>{for(const editor of liveEditors)if(!editor.wrap.isConnected){editor.destroy();liveEditors.delete(editor);}}).observe(document.documentElement,{childList:true,subtree:true});
    function metadata(){const map=new Map();for(const node of source()||[])for(const [key,values] of Object.entries(node||{}))if(key.endsWith('Mentions')&&Array.isArray(values))for(const item of values)if(item?.id)map.set(item.id,item);return map;}
    async function candidates(refs=[]){
        if(!library||Date.now()-loaded>30000){loading ||= fetch('/api/asset-library').then(async response=>{if(!response.ok)throw new Error('素材库加载失败');library=(await response.json()).library||{};loaded=Date.now();}).finally(()=>{loading=null;});try{await loading;}catch(error){if(!refs.length)throw error;}}
        const libs=Array.isArray(library?.libraries)?library.libraries:library?.id?[library]:[];
        return [...refs.map(item=>({...typeof item==='string'?{url:item,kind:'image'}:item,group:'当前节点输入'})),...libs.flatMap(lib=>(lib.categories||[]).flatMap(cat=>(cat.items||[]).map(item=>({...item,group:`${lib.name||'素材库'} / ${cat.name||'默认分组'}`}))))];
    }
    function mount(input,node,options={}){
        if(!input||!node||!global.PromptReferenceEditor)return null;
        const field=options.field||'prompt',key=field+'Mentions';
        const previous=mounted.get(node)?.[field];if(previous?.input===input)return previous;
        previous?.destroy();if(previous)liveEditors.delete(previous);
        const editor=global.PromptReferenceEditor.attach(input,{references:node[key]||[],kinds:options.video?['image','video']:['image'],candidates:()=>candidates((typeof options.refs==='function'?options.refs():options.refs)||[]),onError:message=>options.error?.(message),onChange(value,refs){node[field]=value;node[key]=refs;options.save?.();}});
        const state=mounted.get(node)||{};state[field]=editor;mounted.set(node,state);liveEditors.add(editor);return editor;
    }
    function label(kind,index,video,provider,model){const name=`${provider||''} ${model||''}`.toLowerCase();if(video&&/minimax|h3/.test(name))return `<${{image:'Picture',video:'Video',audio:'Audio'}[kind]} ${index}>`;if(video&&provider!=='linkfox'&&model!=='kling-video-v4_0_flash'&&/kling|可灵/.test(name)&&kind!=='audio')return `<<<${kind}_${index}>>>`;return `${kind==='audio'?'音频':kind==='video'?'视频':video?'图片':'图'}${index}`;}
    function compile(prompt,refs=[],options={}){
        prompt=String(prompt||'');if(!prompt.includes('⟦ref:'))return {prompt,refs};
        const all=metadata(),result=refs.map(ref=>typeof ref==='string'?{url:ref,kind:'image'}:{...ref}),counts={image:0,video:0,audio:0},urls=new Map();
        for(const ref of result){const kind=ref.kind||'image';counts[kind]=(counts[kind]||0)+1;urls.set(`${kind}:${ref.url}`,{index:counts[kind],ref});}
        const converted=prompt.replace(marker,(_,id)=>{const item=all.get(id);if(!item?.url)throw new Error('提示词素材引用已失效，请重新选择');const kind=item.kind||'image';if(kind!=='image'&&!(options.video&&kind==='video'))throw new Error('当前生成模型不接受此类型的素材');const key=`${kind}:${item.url}`;if(!urls.has(key)){counts[kind]++;const ref={...item,kind};result.push(ref);urls.set(key,{index:counts[kind],ref});}return label(kind,urls.get(key).index,options.video,options.provider,options.model);});
        if(counts.image>20)throw new Error('图片引用合计超过20张，请减少素材');
        return {prompt:converted,refs:result};
    }
    function prepare(payload,options={}){
        if(!String(payload?.prompt||'').includes('⟦ref:'))return payload;
        const video=options.video??('images' in payload||'videos' in payload||'duration' in payload);
        const refs=video?[...(payload.images||[]).map(ref=>typeof ref==='string'?{url:ref,kind:'image'}:{...ref,kind:'image'}),...(payload.videos||[]).map(url=>({url,kind:'video'})),...(payload.audios||[]).map(url=>({url,kind:'audio'}))]:payload.reference_images||[];
        const compiled=compile(payload.prompt,refs,{video,provider:payload.provider_id,model:payload.model});
        return video?{...payload,prompt:compiled.prompt,images:compiled.refs.filter(ref=>(ref.kind||'image')==='image'),videos:compiled.refs.filter(ref=>ref.kind==='video').map(ref=>ref.url),audios:compiled.refs.filter(ref=>ref.kind==='audio').map(ref=>ref.url)}:{...payload,prompt:compiled.prompt,reference_images:compiled.refs};
    }
    global.CanvasPromptReferences={setSource:fn=>{source=fn;},mount,candidates,compile,prepare,label};
})(window);
