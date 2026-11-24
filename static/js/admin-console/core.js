(function () {
    'use strict';
    const ui=window.PlatformUI;
    const modules=new Map();
    const labels={content:'内容',system:'系统'};
    const toolboxModules=new Set(['brand-styles','viral-cases','scoring-model','assessment-records','launch-feedback','brand-dna','asset-review']);
    let current=null;
    let requestController=null;
    const $=selector=>document.querySelector(selector);

    function register(module) {
        if(!module.id || modules.has(module.id))throw Error('管理模块 ID 必须唯一');
        modules.set(module.id,module);
    }

    function route() {
        const [page='overview',search='']=location.hash.replace(/^#\/?/,'').split('?');
        const module=modules.get(page);
        return {id:module&&(!module.visible||module.visible())?page:'overview',query:new URLSearchParams(search)};
    }

    function go(id, query={}) {
        const params=new URLSearchParams(query);
        const next=`#/${id}${params.size?'?'+params:''}`;
        if(location.hash===next)void mount();
        else location.hash=next;
    }

    async function api(path, options={}) {
        const headers={...options.headers};
        if(options.body && !(options.body instanceof FormData))headers['Content-Type']='application/json';
        const body=options.body instanceof FormData || typeof options.body==='string'
            ? options.body : options.body ? JSON.stringify(options.body) : undefined;
        const response=await fetch(path,{...options,headers,body,cache:'no-store'});
        const data=await response.json().catch(()=>({}));
        if(!response.ok)throw Error(typeof data.detail==='string'?data.detail:`请求失败 (${response.status})`);
        return data;
    }

    function nav(active) {
        const list=$('#console-navigation');
        const ordered=[...modules.values()].filter(module=>!module.visible||module.visible())
            .sort((a,b)=>(a.order||0)-(b.order||0));
        let group;
        list.replaceChildren();
        for(const module of ordered){
            if(toolboxModules.has(module.id))continue;
            if(group!==module.group && labels[module.group])list.append(ui.node('p',labels[module.group],'console-group'));
            group=module.group;
            const link=ui.node('a',null,'console-module');
            link.href=`#/${module.id}`;
            link.title=module.title;
            link.setAttribute('aria-label',module.title);
            if(module.id===active || (module.id==='toolbox'&&toolboxModules.has(active)))link.setAttribute('aria-current','page');
            const icon=ui.node('i');
            icon.dataset.lucide=module.icon || 'layout-grid';
            link.append(icon,ui.node('span',module.title));
            if(module.badge){
                Promise.resolve().then(module.badge).then(count=>{
                    if(count>0 && link.isConnected)link.append(ui.badge(String(count)));
                }).catch(()=>{});
            }
            list.append(link);
        }
        window.lucide?.createIcons();
    }

    async function mount() {
        const destination=route();
        const module=modules.get(destination.id);
        const content=$('#console-content');
        if(!module || !content)return;
        requestController?.abort();
        current?.unmount?.();
        const controller=new AbortController();
        requestController=controller;
        current=module;
        $('#console-title').textContent=module.title;
        const headingIcon=ui.node('i');
        headingIcon.dataset.lucide=module.icon||'layout-grid';
        $('.console-heading-icon').replaceChildren(headingIcon);
        nav(module.id);
        const tabs=$('#console-tabs');
        tabs.replaceChildren();
        tabs.hidden=true;
        $('#console-module-actions').replaceChildren();
        content.setAttribute('aria-busy','true');
        content.replaceChildren(ui.node('p','正在加载…','platform-empty'));
        try {
            await module.mount(content,{
                api:(path,options={})=>api(path,{signal:controller.signal,...options}),
                ui,route:destination,go,signal:controller.signal,refresh:mount,
                setHeaderActions(...items){
                    if(controller.signal.aborted)return;
                    $('#console-module-actions').replaceChildren(...items);
                    window.lucide?.createIcons();
                },
                setTabs(items,active,select){
                    if(controller.signal.aborted)return;
                    tabs.replaceChildren(...items.map(([key,label])=>
                        ui.button(label,()=>select(key),key===active?'is-primary':'')));
                    tabs.hidden=!items.length;
                },
            });
        } catch(error) {
            if(controller.signal.aborted)return;
            content.replaceChildren(ui.node('p',error.message,'platform-empty'),ui.button('重新加载',mount));
        } finally {
            if(!controller.signal.aborted)content.setAttribute('aria-busy','false');
        }
    }

    window.AdminConsole={register,open:go,api};
    document.addEventListener('DOMContentLoaded',async()=>{
        const runtime=await window.StudioRuntime.ready();
        if(!runtime.account?.is_admin || !runtime.capabilities.platform?.enabled){
            $('#console-content').textContent='管理控制台暂不可用。';
            return;
        }
        $('#console-search-form').onsubmit=event=>{event.preventDefault();go('users',{q:$('#console-search').value.trim()});};
        $('#console-theme').value=window.StudioTheme.getMode();
        $('#console-theme').onchange=event=>window.StudioTheme.set(event.target.value);
        $('#console-refresh').onclick=mount;
        $('#console-collapse').onclick=event=>{
            const collapsed=document.body.classList.toggle('console-collapsed');
            event.currentTarget.setAttribute('aria-expanded',String(!collapsed));
            event.currentTarget.setAttribute('aria-label',collapsed?'展开模块导航':'折叠模块导航');
        };
        window.addEventListener('hashchange',mount);
        window.addEventListener('message',event=>{
            if(event.origin===location.origin && event.source===window.parent && event.data?.type==='admin-console-open'){
                const [id,params]=String(event.data.route || '').replace(/^#\/?/,'').split('?');
                if(modules.has(id))go(id,new URLSearchParams(params));
            }
        });
        await mount();
    },{once:true});
})();
