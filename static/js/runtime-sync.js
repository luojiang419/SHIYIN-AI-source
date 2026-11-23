(function(){
    const TOPICS = ['canvas','project','asset','prompt','platform','workflow','preference','history','session','task'];
    const STORAGE = {
        theme: ['studio_theme','canvas_theme'],
        language: ['studio_lang'],
        ui_scale: ['studio_ui_scale_mode'],
        default_image_provider: ['studio_default_image_provider'],
        default_image_model: ['studio_default_image_model'],
        default_video_provider: ['studio_default_video_provider'],
        default_video_model: ['studio_default_video_model'],
        default_chat_provider: ['studio_default_chat_provider'],
        default_chat_model: ['studio_default_chat_model'],
        ecommerce_settings: ['studio_ecommerce_settings_v2'],
        canvas_media_toolbar: ['canvas_media_toolbar_items_v1'],
        canvas_quick_toolbar: ['canvas_quick_toolbar_items_v1'],
    };
    const state = { values:{}, allowedKeys:null, revision:0, actorId:'', socket:null, reconnectTimer:null, backoff:1000, applying:false, ready:false, readyPromise:null };
    let localEditSequence=0;
    let pendingPreferenceWrites=0;
    const pendingPreferenceValues={};
    let preferenceWriteChain=Promise.resolve();
    state.actorId = localStorage.getItem('client_id') || localStorage.getItem('canvas_sync_actor_id') || `web-${crypto.randomUUID?.() || Math.random().toString(36).slice(2)}`;
    localStorage.setItem('client_id', state.actorId);
    localStorage.setItem('canvas_sync_actor_id', state.actorId);

    function isTop(){ try { return window.top === window; } catch(e) { return false; } }
    function localValues(){
        const values = {};
        Object.entries(STORAGE).forEach(([name, keys]) => {
            for(const key of keys){
                const accountId=window.StudioPageState?.accountId;
                const storageKey=name==='ecommerce_settings' && window.StudioPageState ? (accountId?`${key}:account:${accountId}`:'') : key;
                const value = storageKey ? localStorage.getItem(storageKey) : null;
                if(value){ values[name] = value; break; }
            }
        });
        return values;
    }
    function allowedValues(values){
        if(!Array.isArray(state.allowedKeys)) return {...(values || {})};
        return Object.fromEntries(Object.entries(values || {}).filter(([name]) => state.allowedKeys.includes(name)));
    }
    function applyValues(values){
        state.applying = true;
        try {
            Object.entries(values || {}).forEach(([name, value]) => {
                const keys = STORAGE[name] || [];
                keys.forEach(key => {
                    localStorage.setItem(key,String(value));
                    const accountId=window.StudioPageState?.accountId;
                    if(name==='ecommerce_settings' && accountId)localStorage.setItem(`${key}:account:${accountId}`,String(value));
                });
            });
            window.dispatchEvent(new CustomEvent('canvas-toolbar-preferences', {detail:values}));
            if(values?.theme) window.StudioTheme?.apply?.(values.theme);
            if(values?.language) window.StudioI18n?.set?.(values.language, {sync:false});
            if(values?.ui_scale) window.StudioScale?.apply?.(values.ui_scale);
            document.querySelectorAll('iframe').forEach(frame => {
                try { frame.contentWindow?.postMessage({type:'canvas.preferences', values}, '*'); } catch(e) {}
            });
        } finally { state.applying = false; }
    }
    async function readPreferences(){
        const readSequence=localEditSequence;
        if(window.StudioPageState)await window.StudioPageState.ready();
        const response = await fetch('/api/preferences', {cache:'no-store'});
        if(!response.ok) throw new Error(`preferences HTTP ${response.status}`);
        const data = await response.json();
        if(readSequence!==localEditSequence || pendingPreferenceWrites>0) return data;
        state.allowedKeys = Array.isArray(data.allowed_keys) ? data.allowed_keys : null;
        state.values = data.values || {};
        state.revision = Number(data.revision || 0);
        if(state.revision === 0){
            const existing = allowedValues(localValues());
            if(Object.keys(existing).length){
                return writePreferences(existing, 0, true);
            }
        }
        applyValues(state.values);
        return data;
    }
    async function writePreferences(values, baseRevision, importIfEmpty, editSequence=localEditSequence){
        values = allowedValues(values);
        const response = await fetch('/api/preferences', {
            method:'PUT', headers:{'Content-Type':'application/json'},
            body:JSON.stringify({values, base_revision:Number(baseRevision || 0), actor_id:state.actorId, import_if_empty:!!importIfEmpty})
        });
        const data = await response.json().catch(() => ({}));
        if(response.status === 409){
            const latest = data.detail || {};
            state.values = latest.values || {};
            state.revision = Number(latest.revision || 0);
            // 冲突阶段不广播旧偏好，避免把正在输入的 iframe 重绘到上一版状态。
            const merged = {...state.values, ...values};
            return writePreferences(merged, state.revision, false, editSequence);
        }
        if(!response.ok) throw new Error(data.detail || `preferences HTTP ${response.status}`);
        state.values = data.values || {};
        state.revision = Number(data.revision || 0);
        if(editSequence===localEditSequence) applyValues(state.values);
        return data;
    }
    function ready(){
        return state.readyPromise || Promise.resolve();
    }
    function setPreference(name, value){
        if(!Object.prototype.hasOwnProperty.call(STORAGE, name)) return Promise.resolve();
        if(!isTop()){
            try { return window.top.RuntimeSync?.setPreference(name, value) || Promise.resolve(); } catch(e) { return Promise.resolve(); }
        }
        // 与服务器值及排队中的最新值相同时不再写入；否则每次写回都会向全部 iframe 广播并触发重绘。
        const latest = Object.prototype.hasOwnProperty.call(pendingPreferenceValues, name) ? pendingPreferenceValues[name] : state.values[name];
        if(state.ready && latest !== undefined && latest !== null && String(latest) === String(value)) return Promise.resolve();
        pendingPreferenceValues[name] = value;
        const editSequence=++localEditSequence;
        pendingPreferenceWrites++;
        const write=async ()=>{
            await ready();
            if(Array.isArray(state.allowedKeys) && !state.allowedKeys.includes(name)) return;
            return writePreferences({...state.values,[name]:value},state.revision,false,editSequence);
        };
        preferenceWriteChain=preferenceWriteChain.then(write,write).finally(()=>{
            pendingPreferenceWrites--;
            if(pendingPreferenceValues[name] === value) delete pendingPreferenceValues[name];
        });
        return preferenceWriteChain.catch(()=>{});
    }
    function dispatchMessage(message){
        window.dispatchEvent(new CustomEvent('canvas-realtime-message', {detail:message}));
        document.querySelectorAll('iframe').forEach(frame => {
            try { frame.contentWindow?.postMessage(message, '*'); } catch(e) {}
        });
    }
    function connectEvents(){
        if(!isTop() || !location.host) return;
        clearTimeout(state.reconnectTimer);
        const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
        const socket = new WebSocket(`${protocol}://${location.host}/ws/events?client_id=${encodeURIComponent(state.actorId)}`);
        state.socket = socket;
        socket.onopen = () => {
            socket.send(JSON.stringify({type:'hello', client_id:state.actorId}));
            state.backoff = 1000;
            ready().then(() => readPreferences()).catch(() => {});
            dispatchMessage({type:'sync.reconnected', topics:TOPICS});
        };
        socket.onmessage = event => {
            let message; try { message = JSON.parse(event.data); } catch(e) { return; }
            if(message.type === 'entity.changed' && message.actor_id === state.actorId) return;
            if(message.type === 'entity.changed' && message.topic === 'preference') readPreferences().catch(() => {});
            dispatchMessage(message);
        };
        socket.onclose = () => {
            if(state.socket !== socket) return;
            state.reconnectTimer = setTimeout(connectEvents, state.backoff);
            state.backoff = Math.min(state.backoff * 2, 8000);
        };
        socket.onerror = () => { try { socket.close(); } catch(e) {} };
    }
    window.RuntimeSync = {state, readPreferences, setPreference, connectEvents, ready};
    window.addEventListener('message', event => {
        if(event.data?.type === 'canvas.preferences') applyValues(event.data.values || {});
    });
    if(isTop()){
        state.readyPromise = readPreferences().catch(() => {}).finally(() => { state.ready = true; });
        connectEvents();
    } else {
        try { state.readyPromise = window.top.RuntimeSync?.ready?.() || Promise.resolve(); }
        catch(e) { state.readyPromise = Promise.resolve(); }
        state.readyPromise.finally(() => { state.ready = true; });
    }
})();
