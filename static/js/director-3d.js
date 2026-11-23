(function(){
  'use strict';
  const SRC = '/static/director/index.html?v=20261108.native-animation.1';
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  function capturesHtml(node){
    const items = [...(node?.directorCaptures || []), ...(node?.directorVideos || [])].filter(item => item?.url);
    if(!items.length) return '<div class="director3d-empty"><i data-lucide="clapperboard"></i><span>在 3D 空间搭建场景、调整机位并导出截图</span></div>';
    return `<div class="director3d-captures">${items.slice(-6).map(item => item.kind === 'video'
      ? `<video src="${esc(item.url)}" preload="metadata" muted playsinline aria-label="${esc(item.name || '导演台视频')}"></video>`
      : `<img src="${esc(item.url)}" alt="${esc(item.name || '导演台截图')}" draggable="false">`).join('')}</div>`;
  }
  function bodyHtml(node){
    return `<div class="director3d-body"><div class="director3d-preview">${capturesHtml(node)}</div><div class="director3d-meta"><span><i data-lucide="layers-3"></i>3D 场景 · 角色 · 机位</span><button type="button" data-director3d-open><i data-lucide="external-link"></i>打开 3D导演台</button></div></div>`;
  }
  function dataUrlBlob(dataUrl){ return fetch(dataUrl).then(r => r.blob()); }
  function open(node, options={}){
    const overlay = document.createElement('div');
    overlay.className = 'director3d-overlay';
    overlay.innerHTML = `<div class="director3d-frame"><iframe title="3D导演台" src="${SRC}" allow="autoplay"></iframe></div>`;
    document.body.appendChild(overlay);
    const iframe = overlay.querySelector('iframe');
    let ready = false;
    let closed = false;
    const post = (type, payload) => iframe?.contentWindow?.postMessage({type, payload}, window.location.origin);
    let importing = 0;
    const alive = () => !closed && options.isAlive?.(node) !== false;
    const close = () => {
      if(closed) return;
      if(importing){ options.toast?.('正在保存导演台输出，请稍候关闭'); return; }
      // 关窗前读取同源工作台的最终状态，避免最后一次录帧仍在宿主通知防抖队列中。
      try {
        const target=iframe.contentWindow,director=target?.ShiyinDirector;
        if(ready&&!target.__shiyinDirectorPreview&&director?.host.session.instanceId===node.id){
          node.directorProject=structuredClone(director.store.getState().project);options.onChange?.(node,{render:false});
        }
      } catch {}
      post('storyai:director-session-end', {});
      closed = true; window.removeEventListener('message', onMessage);window.removeEventListener('studio-theme-change',onTheme); overlay.remove();
    };
    const references = () => {
      try { return options.getDirectorInputs?.(node) || []; } catch { return []; }
    };
    const addOutputs = async (list, kind) => {
      if(!list.length || !alive()) return;
      if(kind === 'video') node.directorVideos = [...(node.directorVideos || []), ...list].slice(-12);
      else node.directorCaptures = [...(node.directorCaptures || []), ...list].slice(-12);
      node.images = [...(node.directorCaptures || []), ...(node.directorVideos || [])];
      for(const item of list) await options.createDirectorOutputNode?.(node, item);
      options.onChange?.(node, {render:true}); options.onOutput?.(node, list.at(-1));
    };
    const uploadCaptures = async captures => {
      const list = [];
      for(const capture of captures){
        try {
          const blob = await dataUrlBlob(capture.dataUrl);
          const file = await options.uploadBlob(blob, capture.fileName || '导演台截图.png');
          if(file?.url) list.push({...file, kind:'image', name:file.name || capture.fileName || '导演台截图.png'});
        } catch(error){ if(!list.length) throw error; options.toast?.(`部分截图上传失败：${error.message || '未知错误'}`); }
      }
      if(!list.length) return;
      await addOutputs(list, 'image');
      options.toast?.(`已导出 ${list.length} 张导演台截图`);
      return list;
    };
    const uploadVideo = async payload => {
      const blob = payload?.blob;
      if(!(blob instanceof Blob) || !blob.size || blob.size > 100*1024*1024 || !blob.type.startsWith('video/mp4')) throw new Error('视频内容无效或超过 100 MB');
      const file = await options.uploadBlob(blob, payload.fileName || '导演台视频.mp4');
      if(!file?.url) throw new Error('视频上传未返回有效文件');
      const item = {...file, kind:'video', name:file.name || payload.fileName || '导演台视频.mp4',
        natural_w:Number(payload.width)||1280, natural_h:Number(payload.height)||720, duration:Number(payload.durationSeconds)||0};
      await addOutputs([item], 'video'); options.toast?.('导演台视频已保存到画布'); return item;
    };
    const uploadReferences = async files => {
      if(!Array.isArray(files) || !files.length || files.length > 23) throw new Error('参考素材数量无效');
      for(const file of files){
        if(!(file instanceof Blob) || !/^(image|video)\//.test(file.type) || !file.size || file.size > (file.type.startsWith('video/') ? 100 : 20)*1024*1024) throw new Error('图片上限 20 MB，视频上限 100 MB，请检查文件格式');
      }
      const results = [];
      for(const file of files){
        const result = await options.uploadBlob(file, file.name || '导演台参考');
        if(!result?.url) throw new Error('参考素材上传失败');
        results.push({...result,kind:file.type.startsWith('video/')?'video':'image',name:result.name||file.name});
      }
      return results;
    };
    async function onMessage(event){
      if(event.origin !== window.location.origin || event.source !== iframe.contentWindow) return;
      const type = event.data?.type;
      if(!alive()) return;
      if(type === 'storyai:director-get-inputs'){
        iframe.contentWindow?.postMessage({type:'storyai:director-host-result',requestId:event.data.requestId,payload:{ok:true,result:references()}},window.location.origin);
        return;
      }
      if(type === 'storyai:director-ready'){
        ready = true;
        post('storyai:director-session', {instanceId:node.id, theme:window.StudioTheme?.get?.() || 'dark', project:node.directorProject || null, references:references()});
        return;
      }
      if(type === 'storyai:director-close'){ close(); return; }
      if(type === 'storyai:director-project-changed'){
        const project = event.data?.payload?.project;
        if(project && typeof project === 'object' && !Array.isArray(project)){ node.directorProject = project; options.onChange?.(node, {render:false}); }
        return;
      }
      if(['storyai:director-captures-sent','storyai:director-video-sent','storyai:director-upload-reference'].includes(type)){
        const requestId = event.data.requestId;
        importing++;
        try {
          let result;
          if(type === 'storyai:director-video-sent') result = await uploadVideo(event.data.payload);
          else if(type === 'storyai:director-upload-reference') result = await uploadReferences(event.data.payload?.files);
          else {
            const captures = Array.isArray(event.data?.payload?.captures) ? event.data.payload.captures.filter(item => typeof item?.dataUrl === 'string' && item.dataUrl.startsWith('data:image/')) : [];
            if(!captures.length || captures.length > 24) throw new Error('截图内容无效');
            result = await uploadCaptures(captures);
          }
          if(requestId) iframe.contentWindow?.postMessage({type:'storyai:director-host-result',requestId,payload:{ok:true,result}},window.location.origin);
        } catch(error) {
          const message = error.message || '导演台输出保存失败'; options.toast?.(message);
          if(requestId) iframe.contentWindow?.postMessage({type:'storyai:director-host-result',requestId,payload:{ok:false,error:message}},window.location.origin);
        } finally { importing--; }
      }
    }
    window.addEventListener('message', onMessage);
    function onTheme(event){post('storyai:director-theme',{theme:event.detail?.theme||window.StudioTheme?.get?.()||'dark'});}
    window.addEventListener('studio-theme-change',onTheme);
    overlay.addEventListener('click', event => { if(event.target === overlay) close(); });
    return {close, get ready(){return ready;}};
  }
  function bind(root,node,options={}){ root?.querySelector('[data-director3d-open]')?.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); open(node, options); }); }
  window.Director3DNode = {bodyHtml, bind, open};
})();
