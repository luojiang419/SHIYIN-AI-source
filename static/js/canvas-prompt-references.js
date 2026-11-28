(function(global){
    'use strict';
    document.documentElement.classList.add('canvas-reference-page');
    const marker=/⟦ref:([a-zA-Z0-9_-]{1,96})⟧/g;
    let source=()=>[],library=null,libraryItems=[],loaded=0,loading=null;
    const mounted=new WeakMap();
    const liveEditors=new Set();
    function metadata(){const map=new Map();for(const node of source()||[])for(const [key,values] of Object.entries(node||{}))if(key.endsWith('Mentions')&&Array.isArray(values))for(const item of values)if(item?.id)map.set(item.id,item);return map;}
    function dispose(editor){
        if(liveEditors.delete(editor)) editor.destroy();
    }
    new MutationObserver(()=>{
        for(const editor of liveEditors){
            if(editor.wrap.isConnected) continue;
            // 离屏节点的 DOM 会缓存，实际释放由画布引擎处理。
            if(!editor.wrap.closest('.node[data-id]')) dispose(editor);
            else if(!editor.popup.hidden || !editor.preview.hidden) editor.close();
        }
    }).observe(document.documentElement,{childList:true,subtree:true});
    function detach(root){
        root.querySelectorAll('textarea[hidden]').forEach(input=>dispose(global.PromptReferenceEditor?.get(input)));
    }
    function setLibrary(value){
        if(!value || library===value) return false;
        library=value;
        loaded=Date.now();
        const libraries=Array.isArray(value.libraries)?value.libraries:value.id?[value]:[];
        libraryItems=libraries.flatMap(lib=>(lib.categories||[]).flatMap(category=>(category.items||[]).map(item=>({
            ...item, referenceOrigin:'library', referenceAssetId:item.id, group:`${lib.name||'素材库'} / ${category.name||'默认分组'}`
        }))));
        return true;
    }
    function refreshLibrary(){
        loading ||= fetch('/api/asset-library',{cache:'no-store'}).then(async response=>{
            if(!response.ok) throw new Error('素材库加载失败');
            setLibrary((await response.json()).library);
        }).finally(()=>{loading=null;});
        return loading;
    }
    function inputEntry(item){
        return {...(typeof item==='string'?{url:item,kind:'image'}:item),referenceOrigin:'input',group:'当前节点输入'};
    }
    async function candidates(refs=[]){
        if(!library || Date.now()-loaded>30000){
            try { await refreshLibrary(); } catch(error) { if(!refs.length) throw error; }
        }
        return [...refs.map(inputEntry),...libraryItems];
    }
    function reconcile(node, getRefs){
        const prompt=String(node.prompt||'');
        const previous=node.promptMentions||[];
        if(!previous.length && !prompt.includes('⟦ref:')) return false;
        const inputs=new Set(getRefs().map(ref=>typeof ref==='string'?ref:ref.url));
        const valid=new Map();
        for(const ref of previous){
            if(!ref?.url) continue;
            if(ref.referenceOrigin==='input' && !inputs.has(ref.url)) continue;
            const match=ref.referenceAssetId
                ? libraryItems.find(item=>item.id===ref.referenceAssetId && item.url===ref.url)
                : libraryItems.find(item=>item.url===ref.url);
            if(!ref.referenceOrigin && inputs.has(ref.url)){
                valid.set(ref.id,{...ref,referenceOrigin:'input'});
            } else if(ref.referenceOrigin!=='input' && match && (!ref.referenceOrigin || !ref.referenceAssetId)){
                valid.set(ref.id,{...ref,referenceOrigin:'library',referenceAssetId:match.id});
            } else if(ref.referenceOrigin==='input' || match || !library){
                valid.set(ref.id,ref);
            }
        }
        const used=new Set();
        const clean=prompt.replace(marker,(token,id)=>{
            if(!valid.has(id)) return '';
            used.add(id);
            return token;
        });
        const refs=[...used].map(id=>valid.get(id));
        if(clean===prompt && refs.length===previous.length && refs.every((ref,i)=>ref===previous[i])) return false;
        node.prompt=clean;
        node.promptMentions=refs;
        mounted.get(node)?.prompt?.syncReferences(clean,refs);
        return true;
    }
    function mount(input,node,options={}){
        if(!input||!node||!global.PromptReferenceEditor)return null;
        const field=options.field||'prompt',key=field+'Mentions';
        const previous=mounted.get(node)?.[field];if(previous?.input===input)return previous;
        dispose(previous);
        const editor=global.PromptReferenceEditor.attach(input,{references:node[key]||[],referenceSource:options.trackSource,kinds:options.video?['image','video']:['image'],candidates:()=>candidates((typeof options.refs==='function'?options.refs():options.refs)||[]),onError:message=>options.error?.(message),onChange(value,refs){
            node[field]=value;
            node[key]=refs;
            if(options.trackSource) reconcile(node,options.refs);
            options.save?.();
        }});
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
    global.CanvasPromptReferences={setSource:fn=>{source=fn;},mount,detach,candidates,compile,prepare,label,reconcile,setLibrary,refreshLibrary};
})(window);
