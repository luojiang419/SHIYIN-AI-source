export function createHostClient() {
  const pending=new Map(); let session={instanceId:'standalone',references:[]};
  const listeners=new Set();
  const notify=()=>listeners.forEach(callback=>callback(session));
  function receive(event) {
    if (event.origin!==location.origin || event.source!==window.parent) return;
    const {type,payload,requestId}=event.data||{};
    if(['storyai:director-theme','storyai:director-session'].includes(type)&&['light','dark','pure-white'].includes(payload?.theme)){
      document.documentElement.dataset.theme=payload.theme;document.documentElement.classList.toggle('dark',payload.theme==='dark');
    }
    if (type==='storyai:director-host-result' && pending.has(requestId)) {
      const job=pending.get(requestId); pending.delete(requestId); clearTimeout(job.timer);
      payload?.ok ? job.resolve(payload.result) : job.reject(new Error(payload?.error||'画布操作失败'));
    }
    if (type==='storyai:director-session') {session={...session,...payload};notify();}
    if (type==='storyai:director-inputs') {session={...session,references:payload?.references||[]};notify();}
  }
  window.addEventListener('message',receive);
  return {
    get session(){return session;},
    subscribe(callback){listeners.add(callback);return()=>listeners.delete(callback);},
    request(type,payload,timeout=180000) {
      if (window.parent===window) return Promise.reject(new Error('请从画布节点打开导演台'));
      const requestId=crypto.randomUUID();
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{pending.delete(requestId);reject(new Error('画布处理超时，请检查输出节点'));},timeout);
        pending.set(requestId,{resolve,reject,timer});
        window.parent.postMessage({type,payload,requestId},location.origin);
      });
    },
    dispose(){window.removeEventListener('message',receive);for(const job of pending.values()){clearTimeout(job.timer);job.reject(new Error('导演台已关闭'));}pending.clear();},
  };
}
