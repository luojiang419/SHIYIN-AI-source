/* 两种画布共享助手故障配置入口；不自动重放生成或修改默认平台。 */
(function(){
    'use strict';
    if(window.AssistantRecovery) return;
    const originalFetch = window.fetch.bind(window);
    let dialog = null, previousFocus = null;
    const seenTasks = new Set();
    function close(){
        if(!dialog) return;
        dialog.close(); dialog.remove(); dialog = null;
        previousFocus?.focus?.();
    }
    function element(tag, text, parent){
        const node=document.createElement(tag);
        if(text) node.textContent=text;
        parent?.appendChild(node);
        return node;
    }
    function notifyChanged(){
        const message={type:'providers-changed',updated_at:Date.now()};
        try{const channel=new BroadcastChannel('studio-api');channel.postMessage(message);channel.close();}catch(_){}
        window.dispatchEvent(new MessageEvent('message',{data:message,origin:location.origin}));
    }
    async function show(detail){
        try{
            if(window.top!==window && window.top.AssistantRecovery){window.top.AssistantRecovery.show(detail);return;}
        }catch(_){}
        if(dialog) return;
        await window.StudioRuntime?.ready();
        if(dialog) return;
        previousFocus=document.activeElement;
        dialog=element('dialog');
        dialog.setAttribute('aria-labelledby','assistant-recovery-title');
        dialog.style.cssText='padding:24px;border:1px solid var(--line,#d9d5ce);border-radius:18px;background:var(--panel,#faf9f6);color:var(--text,#262523);width:min(500px,calc(100vw - 32px));max-height:90vh;box-sizing:border-box;box-shadow:0 24px 90px #0005;';
        const heading=element('h2','AI助手暂不可用',dialog);heading.id='assistant-recovery-title';heading.style.cssText='font-size:20px;margin:0 0 12px';
        if(window.StudioRuntime?.has('platform.enabled') && !window.StudioRuntime.isAdmin()){
            element('p',window.StudioRuntime.providerHint('chat'),dialog);
            const status=element('p','',dialog);
            status.setAttribute('role','status');
            const retry=element('button','返回重试',dialog);
            retry.type='button';retry.onclick=close;
            dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
            document.body.appendChild(dialog);dialog.showModal();
            const response=await originalFetch('/api/platform/provider-errors',{method:'POST'}).catch(()=>null);
            if(response?.ok)status.textContent='已通知管理员';
            return;
        }
        element('p',detail.message || '选定的助手和备用配置均不可用，请更新 API Key 或添加新的 API 配置。',dialog);
        const summary=element('div','',dialog);summary.style.cssText='font-size:13px;opacity:.8;max-height:100px;overflow:auto;margin-bottom:16px';
        for(const attempt of (detail.attempts||[]).slice(0,12)) element('div',`${attempt.provider_id || '未配置'} · ${attempt.model || '无模型'}：${attempt.reason || '不可用'}`,summary);
        const form=element('form','',dialog);
        const selectLabel=element('label','更新已有配置的 API Key',form);
        const select=element('select','',selectLabel);select.setAttribute('aria-label','AI助手配置');
        const keyLabel=element('label','新的 API Key',form);
        const key=element('input','',keyLabel);key.type='password';key.autocomplete='off';key.placeholder='输入新的 API Key';key.required=true;
        const status=element('p','正在读取配置…',form);status.setAttribute('role','status');status.style.cssText='font-size:13px;min-height:20px';
        const actions=element('div','',form);actions.style.cssText='display:flex;gap:8px;flex-wrap:wrap';
        const save=element('button','保存 API Key',actions);save.type='submit';save.disabled=true;
        const add=element('button','添加 API 配置',actions);add.type='button';
        const cancel=element('button','稍后处理',actions);cancel.type='button';cancel.onclick=close;
        for(const input of [select,key]) input.style.cssText='display:block;width:100%;box-sizing:border-box;padding:10px;margin:6px 0 14px;border:1px solid #aaa8;border-radius:8px;background:var(--bg,#fff);color:inherit';
        for(const button of [save,add,cancel]) button.style.cssText='padding:9px 14px;border:1px solid #aaa8;border-radius:8px;background:var(--bg,#fff);color:inherit;cursor:pointer';
        dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
        const currentDialog=dialog;
        document.body.appendChild(dialog);dialog.showModal();
        add.onclick=()=>{
            if(currentDialog.querySelector('iframe')) return;
            currentDialog.style.width='min(1100px,calc(100vw - 32px))';
            form.hidden=true;summary.hidden=true;heading.textContent='添加 AI助手 API 配置';
            const done=element('button','完成并关闭',currentDialog);done.type='button';done.onclick=close;
            done.style.cssText=cancel.style.cssText;
            const frame=element('iframe','',currentDialog);
            frame.title='添加 AI助手 API 配置';frame.src='/static/api-settings.html?category=chat&action=add';
            frame.style.cssText='width:100%;height:65vh;border:1px solid #aaa5;border-radius:10px;margin-top:16px';
        };
        form.onsubmit=async event=>{
            event.preventDefault();
            if(!select.value || !key.value.trim())return;
            save.disabled=true;status.textContent='正在保存…';
            try{
                const response=await originalFetch('/api/providers/cards/'+encodeURIComponent(select.value),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:select.value,api_key:key.value.trim()})});
                const data=await response.json();
                if(!response.ok) throw Error(typeof data.detail==='string'?data.detail:'保存失败，请在 API 设置中检查权限与配置');
                key.value='';notifyChanged();form.hidden=true;
                element('p','API Key 已保存，请关闭弹窗后重新运行原节点。',currentDialog);
                const done=element('button','关闭',currentDialog);done.type='button';done.onclick=close;
            }catch(error){status.textContent=error.message;save.disabled=false;}
        };
        try{
            const response=await originalFetch('/api/providers');
            if(!response.ok)throw Error('读取配置失败，请检查登录状态');
            const data=await response.json();
            if(dialog!==currentDialog)return;
            const providers=(data.providers||[]).filter(item=>item.enabled!==false&&item.chat_models?.length&&item.protocol!=='codex');
            const first=(detail.attempts||[])[0]?.provider_id;
            for(const provider of providers){const option=element('option',provider.name||provider.id,select);option.value=provider.id;}
            if(providers.some(item=>item.id===first))select.value=first;
            save.disabled=!providers.length;
            status.textContent=providers.length?'保存后可重新运行；默认平台保持不变。':'暂无可更新密钥的配置，请添加 AI助手 API 配置。';
            if(providers.length)key.focus();else add.focus();
        }catch(error){if(dialog===currentDialog)status.textContent=error.message;}
    }
    function inspect(data){
        const detail=data?.detail || data?.error_detail;
        if(detail?.code!=='assistant_unavailable')return;
        if(data.task_id || data.id){
            const taskId=data.task_id || data.id;
            if(seenTasks.has(taskId))return;
            seenTasks.add(taskId);
            if(seenTasks.size>200)seenTasks.delete(seenTasks.values().next().value);
        }
        void show(detail);
    }
    function isOpen(){
        try{if(window.top!==window && window.top.AssistantRecovery)return window.top.AssistantRecovery.isOpen();}catch(_){}
        return Boolean(dialog);
    }
    window.AssistantRecovery={show,inspect,close,isOpen};
    window.fetch=async function(input,options){
        const response=await originalFetch(input,options);
        try{
            const path=new URL(typeof input==='string'?input:input.url,location.href).pathname;
            if(path.startsWith('/api/') && (!response.ok || path.startsWith('/api/canvas-prompt-tasks/')) && response.headers.get('content-type')?.includes('application/json')){
                inspect(await response.clone().json());
            }
        }catch(_){}
        return response;
    };
})();
