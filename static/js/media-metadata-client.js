(function(){
    'use strict';
    if(window.ShiyinMediaMetadata)return;
    const MEDIA_METADATA_REQUESTS_ENABLED = true;
    const MAX_AGE_MS=1500,MAX_ENTRIES=4096;
    const entries=new Map(),inflight=new Map();let generation=0;
    function key(url){
        try{
            const parsed=new URL(String(url||''),location.href);
            if(parsed.pathname==='/api/media-preview')return key(parsed.searchParams.get('url'));
            if(parsed.origin===location.origin&&/^\/(assets|output)\//.test(parsed.pathname))return parsed.pathname;
        }catch(error){}
        return '';
    }
    function register(url,metadata,{fetched=false,authoritative=false}={}){
        const id=key(url);if(!id||!metadata)return;
        const previous=entries.get(id);
        if(!fetched&&previous?.fetchedAt&&(!metadata.media_revision||metadata.media_revision===previous.media_revision))return;
        if(!fetched&&!authoritative&&previous?.authoritative)return;
        entries.delete(id);entries.set(id,{...metadata,authoritative:authoritative||fetched,fetchedAt:fetched?Date.now():0});
        if(entries.size>MAX_ENTRIES)entries.delete(entries.keys().next().value);
    }
    function invalidate(url){
        generation++;
        if(url){const id=key(url);entries.delete(id);inflight.delete(id);}else{entries.clear();inflight.clear();}
    }
    function get(url,{fresh=false}={}){
        const id=key(url);if(!id)return Promise.resolve(null);
        if(fresh)invalidate(id);
        const cached=entries.get(id);
        if(!MEDIA_METADATA_REQUESTS_ENABLED)return Promise.resolve(cached?{...cached}:null);
        if(cached?.fetchedAt&&Date.now()-cached.fetchedAt<MAX_AGE_MS)return Promise.resolve({...cached});
        if(inflight.has(id))return inflight.get(id).then(value=>({...value}));
        const started=generation;
        const request=fetch('/api/media-metadata?url='+encodeURIComponent(id),{cache:'no-store'}).then(async response=>{
            if(!response.ok)throw new Error('媒体信息读取失败');
            const metadata=await response.json();
            if(generation===started)register(id,metadata,{fetched:true});
            return metadata;
        }).finally(()=>{if(inflight.get(id)===request)inflight.delete(id);});
        inflight.set(id,request);return request.then(value=>({...value}));
    }
    window.addEventListener('message',event=>{
        if(event.origin===location.origin&&event.data?.type==='entity.changed'&&event.data.topic==='asset')invalidate();
    });
    function registerBatch(values){for(const [url,value] of Object.entries(values||{}))register(url,typeof value==='string'?{media_revision:value}:value,{authoritative:true});}
    window.ShiyinMediaMetadata={get,register,registerBatch,invalidate,isLocal:url=>Boolean(key(url)),revision:url=>entries.get(key(url))?.media_revision||''};
})();
