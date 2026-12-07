(function(){
  'use strict';
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  function bodyHtml(node){
    const captures=(node.aiSetCaptures||[]).filter(x=>x.url),p=node.aiSetProject;
    return `<div class="director3d-body"><div class="director3d-preview">${captures.length?`<div class="director3d-captures">${captures.slice(-6).map(c=>c.kind==='video'?`<video src="${esc(c.url)}" muted playsinline preload="metadata"></video>`:`<img src="${esc(c.url)}" alt="${esc(c.name||'片场画面')}" draggable="false">`).join('')}</div>`:'<div class="director3d-empty"><i data-lucide="clapperboard"></i><span>搭世界 · 排戏 · 运镜 · 白模预演</span></div>'}</div><div class="director3d-meta"><span>${p?`${p.objects?.length||0} 件场景 · ${p.shots?.length||0} 个机位`:'独立AI片场 · 支持本地保存'}</span><button type="button" data-ai-set-open><i data-lucide="external-link"></i>进入AI片场</button></div></div>`;
  }
  function open(node,options={}){
    // 片场挂到同源软件最外层，避免被画布iframe和软件侧栏压缩。
    let hostDocument=document;try{if(window.top.location.origin===location.origin)hostDocument=window.top.document;}catch{}
    const hostWindow=hostDocument.defaultView,existing=document.querySelector('.ai-set-overlay');if(existing||hostDocument.documentElement.classList.contains('ai-set-immersive')){options.toast?.('请先返回当前片场');return;}
    const previousFocus=document.activeElement,previousOverflow=hostDocument.body.style.overflow,presentation=[];
    const inertState=[...document.body.children].map(e=>[e,e.inert]);
    // 保持iframe的原有父子和消息来源关系，只将各层宿主展开为软件全窗口。
    for(let current=window;current!==current.parent;current=current.parent){const frame=current.frameElement;if(!frame)break;for(const element of [frame,frame.parentElement]){if(!element||presentation.some(v=>v[0]===element))continue;presentation.push([element,element.getAttribute('style')]);element.style.cssText+=';position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;max-width:none!important;max-height:none!important;z-index:2147482000!important;margin:0!important;padding:0!important';}}
    if(!hostDocument.getElementById('ai-set-immersive-style')){const style=hostDocument.createElement('style');style.id='ai-set-immersive-style';style.textContent='html.ai-set-immersive #studioSidebar{display:none!important}';hostDocument.head.append(style);}
    const overlay=document.createElement('div');overlay.className='director3d-overlay ai-set-overlay';overlay.setAttribute('role','dialog');overlay.setAttribute('aria-label','AI片场');overlay.setAttribute('aria-modal','true');overlay.style.cssText='position:fixed;inset:0;width:100vw;height:100vh;z-index:2147483000;background:var(--studio-bg,#1a1a1a);display:flex';overlay.innerHTML='<div class="director3d-frame" style="width:100%;height:100%"><iframe title="AI片场" style="width:100%;height:100%;display:block;border:0" src="/static/ai-set/index.html?v=20261125.2"></iframe></div>';document.body.appendChild(overlay);
    hostDocument.body.style.overflow='hidden';hostDocument.documentElement.classList.add('ai-set-immersive');for(const [e]of inertState)e.inert=true;
    let nativeWindow=null,nativeWasFullscreen=null;
    try{nativeWindow=hostWindow.__TAURI__?.window?.getCurrentWindow?.();if(nativeWindow)void nativeWindow.isFullscreen().then(value=>{nativeWasFullscreen=value;if(!closed&&!value)return nativeWindow.setFullscreen(true);}).catch(()=>{});}catch{}
    const iframe=overlay.querySelector('iframe');let closed=false,ready=false,saving=0;const alive=()=>!closed&&options.isAlive?.(node)!==false;
    const post=(type,payload,requestId)=>iframe.contentWindow?.postMessage({type,payload,requestId},location.origin);
    function themeState(theme){
      const resolved=theme||hostWindow.StudioTheme?.get?.()||window.StudioTheme?.get?.()||'dark',mode=hostWindow.StudioTheme?.getMode?.()||window.StudioTheme?.getMode?.()||resolved;
      const names=['bg','panel','panel-raised','panel-soft','control','control-hover','text','text-soft','muted','faint','border','border-strong','accent','accent-contrast','accent-soft','success','danger','danger-soft','grid','shadow-color','shadow','shadow-raised'];
      const computed=hostWindow.getComputedStyle(hostDocument.documentElement),themeTokens={};for(const name of names){const key='--studio-'+name,value=computed.getPropertyValue(key).trim();if(value)themeTokens[key]=value;}return {theme:resolved,mode,themeTokens};
    }
    function captureFinal(){const target=iframe.contentWindow?.AISet;if(target?.project&&ready&&!target.hasDraft){node.aiSetProject=structuredClone(target.project);options.onChange?.(node,{render:false});}}
    function cleanup(){closed=true;window.removeEventListener('message',receive);window.removeEventListener('studio-theme-change',theme);if(hostWindow!==window)hostWindow.removeEventListener('studio-theme-change',theme);window.removeEventListener('pagehide',ownerClosed);overlay.remove();hostDocument.body.style.overflow=previousOverflow;hostDocument.documentElement.classList.remove('ai-set-immersive');for(const [e,value]of inertState)if(e.isConnected)e.inert=value;for(const [e,style]of presentation)if(e.isConnected){if(style===null)e.removeAttribute('style');else e.setAttribute('style',style);}previousFocus?.focus?.();if(nativeWindow&&nativeWasFullscreen===false)void nativeWindow.setFullscreen(false).catch(()=>{});}
    function ownerClosed(){if(!closed){captureFinal();cleanup();}}
    function close(){if(closed)return;if(saving||iframe.contentWindow?.AISet?.busy){options.toast?.('请等待片场操作完成或取消');return;}if(iframe.contentWindow?.AISet?.hasDraft){options.toast?.('请先应用或放弃AI方案');return;}captureFinal();cleanup();options.onChange?.(node,{render:true});}
    async function receive(event){
      if(event.origin!==location.origin||event.source!==iframe.contentWindow||!alive())return;const {type,payload,requestId}=event.data||{};
      if(type==='storyai:ai-set-ready'){
        const state=window.StudioPageState;
        const accountId=state?.accountId||await state?.ready?.()||'';
        if(!alive())return;
        ready=true;
        post('storyai:ai-set-session',{accountId,instanceId:node.id,project:node.aiSetProject||null,references:options.getDirectorInputs?.(node)||[],...themeState()});return;}
      if(type==='storyai:ai-set-close'){close();return;}
      if(type==='storyai:ai-set-project'){const p=payload?.project;if(payload.instanceId===node.id&&p?.version===1&&Array.isArray(p.objects)&&Array.isArray(p.shots)&&JSON.stringify(p).length<=8_000_000){node.aiSetProject=p;options.onChange?.(node,{render:false});}return;}
      if(type!=='storyai:ai-set-media')return;saving++;
      try{const blob=payload?.blob;if(!(blob instanceof Blob)||!blob.size||blob.size>100*1024*1024||!['image/png','video/mp4'].includes(blob.type))throw new Error('片场输出格式或大小无效');const file=await options.uploadBlob(blob,payload.fileName||'AI片场输出');if(!file?.url)throw new Error('上传未返回素材地址');if(!alive())throw new Error('片场节点已删除，素材已上传但未附加');const item={...file,kind:blob.type==='video/mp4'?'video':'image',name:file.name||payload.fileName,prompt:String(payload.prompt||'').slice(0,4000),natural_w:Number(payload.width)||1280,natural_h:Number(payload.height)||720,duration:Number(payload.duration)||0};
        node.aiSetCaptures=[...(node.aiSetCaptures||[]),item].slice(-96);node.images=node.aiSetCaptures;options.onChange?.(node,{render:false});
        if(payload.generation&&item.kind==='image')await options.createGenerationNode?.(node,item,payload.generation);else await options.createDirectorOutputNode?.(node,item);options.onOutput?.(node,item);post('storyai:ai-set-result',{ok:true,result:item},requestId);
      }catch(error){options.toast?.(error.message);post('storyai:ai-set-result',{ok:false,error:error.message},requestId);}finally{saving--;}
    }
    function theme(event){post('storyai:ai-set-theme',themeState(event.detail?.theme));}
    window.addEventListener('message',receive);window.addEventListener('studio-theme-change',theme);if(hostWindow!==window)hostWindow.addEventListener('studio-theme-change',theme);window.addEventListener('pagehide',ownerClosed,{once:true});return {close};
  }
  function bind(root,node,options){root?.querySelector('[data-ai-set-open]')?.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();open(node,options);});}
  window.AISetNode={bodyHtml,bind,open};
})();
