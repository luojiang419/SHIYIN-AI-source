(function(){
  'use strict';
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  function bodyHtml(node){
    const captures=(node.aiSetCaptures||[]).filter(x=>x.url),p=node.aiSetProject;
    return `<div class="director3d-body"><div class="director3d-preview">${captures.length?`<div class="director3d-captures">${captures.slice(-6).map(c=>c.kind==='video'?`<video src="${esc(c.url)}" muted playsinline preload="metadata"></video>`:`<img src="${esc(c.url)}" alt="${esc(c.name||'片场画面')}" draggable="false">`).join('')}</div>`:'<div class="director3d-empty"><i data-lucide="clapperboard"></i><span>搭世界 · 排戏 · 运镜 · 白模预演</span></div>'}</div><div class="director3d-meta"><span>${p?`${p.objects?.length||0} 件场景 · ${p.shots?.length||0} 个机位`:'独立AI片场 · 支持本地保存'}</span><button type="button" data-ai-set-open><i data-lucide="external-link"></i>进入AI片场</button></div></div>`;
  }
  function open(node,options={}){
    const existing=document.querySelector('.ai-set-overlay');if(existing){options.toast?.('请先返回当前片场');return;}
    const overlay=document.createElement('div');overlay.className='director3d-overlay ai-set-overlay';overlay.setAttribute('role','dialog');overlay.setAttribute('aria-label','AI片场');overlay.setAttribute('aria-modal','true');overlay.innerHTML='<div class="director3d-frame"><iframe title="AI片场" src="/static/ai-set/index.html?v=20261116.3"></iframe></div>';document.body.appendChild(overlay);
    const iframe=overlay.querySelector('iframe');let closed=false,ready=false,saving=0;const alive=()=>!closed&&options.isAlive?.(node)!==false;
    const post=(type,payload,requestId)=>iframe.contentWindow?.postMessage({type,payload,requestId},location.origin);
    function captureFinal(){const target=iframe.contentWindow?.AISet;if(target?.project&&ready&&!target.hasDraft){node.aiSetProject=structuredClone(target.project);options.onChange?.(node,{render:false});}}
    function close(){if(closed)return;if(saving||iframe.contentWindow?.AISet?.busy){options.toast?.('请等待片场操作完成或取消');return;}if(iframe.contentWindow?.AISet?.hasDraft){options.toast?.('请先应用或放弃AI方案');return;}captureFinal();closed=true;window.removeEventListener('message',receive);window.removeEventListener('studio-theme-change',theme);overlay.remove();options.onChange?.(node,{render:true});}
    async function receive(event){
      if(event.origin!==location.origin||event.source!==iframe.contentWindow||!alive())return;const {type,payload,requestId}=event.data||{};
      if(type==='storyai:ai-set-ready'){ready=true;post('storyai:ai-set-session',{accountId:window.StudioPageState?.accountId||'',instanceId:node.id,project:node.aiSetProject||null,references:options.getDirectorInputs?.(node)||[],theme:window.StudioTheme?.get?.()||'dark'});return;}
      if(type==='storyai:ai-set-close'){close();return;}
      if(type==='storyai:ai-set-project'){const p=payload?.project;if(payload.instanceId===node.id&&p?.version===1&&Array.isArray(p.objects)&&Array.isArray(p.shots)&&JSON.stringify(p).length<=8_000_000){node.aiSetProject=p;options.onChange?.(node,{render:false});}return;}
      if(type!=='storyai:ai-set-media')return;saving++;
      try{const blob=payload?.blob;if(!(blob instanceof Blob)||!blob.size||blob.size>100*1024*1024||!['image/png','video/mp4'].includes(blob.type))throw new Error('片场输出格式或大小无效');const file=await options.uploadBlob(blob,payload.fileName||'AI片场输出');if(!file?.url)throw new Error('上传未返回素材地址');if(!alive())throw new Error('片场节点已删除，素材已上传但未附加');const item={...file,kind:blob.type==='video/mp4'?'video':'image',name:file.name||payload.fileName,prompt:String(payload.prompt||'').slice(0,4000),natural_w:Number(payload.width)||1280,natural_h:Number(payload.height)||720,duration:Number(payload.duration)||0};
        node.aiSetCaptures=[...(node.aiSetCaptures||[]),item].slice(-96);node.images=node.aiSetCaptures;options.onChange?.(node,{render:false});
        if(payload.generation&&item.kind==='image')await options.createGenerationNode?.(node,item,payload.generation);else await options.createDirectorOutputNode?.(node,item);options.onOutput?.(node,item);post('storyai:ai-set-result',{ok:true,result:item},requestId);
      }catch(error){options.toast?.(error.message);post('storyai:ai-set-result',{ok:false,error:error.message},requestId);}finally{saving--;}
    }
    function theme(event){post('storyai:ai-set-theme',{theme:event.detail?.theme||window.StudioTheme?.get?.()||'dark'});}
    window.addEventListener('message',receive);window.addEventListener('studio-theme-change',theme);return {close};
  }
  function bind(root,node,options){root?.querySelector('[data-ai-set-open]')?.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();open(node,options);});}
  window.AISetNode={bodyHtml,bind,open};
})();
