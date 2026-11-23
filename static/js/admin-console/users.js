(function () {
    'use strict';
    const quotaFields=[['image_daily','每日图片'],['video_daily','每日视频'],['assessment_daily','每日评估']];

    function quotaInputs(ui, quota) {
        const box=ui.node('div',null,'console-quota-fields');
        const fields=new Map();
        for(const [key,label] of quotaFields){
            const input=ui.input('number',quota?.[key]??'',{min:'0',max:'1000000',placeholder:'跟随默认配额'});
            fields.set(key,input);
            box.append(ui.field(label,input));
        }
        return {box,read:()=>Object.fromEntries([...fields].filter(([,input])=>input.value!=='')
            .map(([key,input])=>[key,Number(input.value)]))};
    }

    function accountPath(account) {
        return '/api/admin/accounts/'+encodeURIComponent(account.id);
    }

    async function details(context, account) {
        const {ui,api}=context;
        const data=await api(accountPath(account)+'/resources?limit=100');
        const content=ui.node('div');
        const entries=data.files || [];
        const summary=data.summary || {};
        content.append(ui.node('p',`${summary.file_count||0} 个文件 · ${summary.canvas_count||0} 个画布 · ${summary.work_count||0} 件作品`));
        const grid=ui.node('div',null,'console-resource-grid');
        for(const item of entries){
            const link=ui.node('a');
            link.href=item.url;
            link.target='_blank';
            link.rel='noopener';
            if(item.kind==='image'){
                const image=ui.node('img');
                image.loading='lazy';image.src=item.url;image.alt=item.name;
                link.append(image);
            }
            link.append(ui.node('span',item.name));
            grid.append(link);
        }
        content.append(grid);
        if(!entries.length)content.append(ui.node('p','暂无资源','platform-empty'));
        ui.drawer({title:`${account.display_name} 的资源`,content});
    }

    window.AdminConsole.register({
        id:'users', order:10, title:'用户与权限', icon:'users',
        async mount(content,ctx) {
            const {ui,api,route,go,signal}=ctx;
            const params=route.query;
            const filters=ui.node('form',null,'console-toolbar');
            const query=ui.input('search',params.get('q')||'',{placeholder:'账号或显示名',maxLength:80});
            const role=ui.select([['','所有角色'],['admin','管理员'],['user','普通用户']],params.get('role')||'');
            const state=ui.select([['','全部状态'],['false','启用'],['true','禁用'],['deleted','含已删除']],params.get('state')||'');
            role.setAttribute('aria-label','角色筛选');state.setAttribute('aria-label','状态筛选');
            const submit=ui.button('筛选',()=>{},'is-primary');
            submit.type='submit';
            filters.append(query,role,state,submit);
            filters.onsubmit=event=>{
                event.preventDefault();go('users',{q:query.value.trim(),role:role.value,state:state.value});
            };
            const table=ui.node('div');
            const pager=ui.node('div',null,'platform-actions');
            const selection=new Set();
            const known=new Map();
            let rows=[];
            let sortKey='created_at', descending=false;
            function notify(operation){
                return async ()=>{
                    try {await operation();}
                    catch(error){if(!signal.aborted)ui.toast(error.message,{type:'error'});}
                };
            }

            async function update(account, body){
                await api(accountPath(account),{method:'PUT',body});
                ui.toast('账号设置已保存');
                await load();
            }
            function actions(account){
                const controls=ui.node('div',null,'platform-actions');
                if(account.deleted_at){
                    if(!account.data_purged_at)controls.append(ui.button('清除数据',notify(async()=>{
                        if(!await ui.confirm({title:'永久清除账号数据',body:'账号删除满 30 天后才能执行。',danger:true,typeToConfirm:account.account}))return;
                        await api(accountPath(account)+'/purge',{method:'POST',body:{confirm:true,account:account.account}});
                        ui.toast('账号数据已清除');
                        await load();
                    }),'is-danger'));
                    return controls;
                }
                controls.append(
                    ui.button('编辑',notify(async()=>{
                        const form=ui.node('div',null,'console-user-edit');
                        const name=ui.input('text',account.display_name,{maxLength:20});
                        const accountRole=ui.select([['user','普通用户'],['admin','管理员']],account.role);
                        const quota=quotaInputs(ui,account.quota);
                        form.append(ui.field('显示名',name),ui.field('角色',accountRole),quota.box);
                        if(await ui.confirm({title:`编辑 ${account.account}`,body:form})){
                            await update(account,{display_name:name.value.trim(),role:accountRole.value,quota:quota.read()});
                        }
                    })),
                    ui.button(account.disabled?'启用':'禁用',notify(async()=>{
                        if(!account.disabled && !await ui.confirm({title:'禁用账号',body:`结束 ${account.account} 的登录会话。`,danger:true}))return;
                        await update(account,{disabled:!account.disabled});
                    })),
                    ui.button('重置密码',notify(async()=>{
                        if(!await ui.confirm({title:'重置密码',body:`结束 ${account.account} 的登录会话并生成临时密码。`,danger:true}))return;
                        const data=await api(accountPath(account)+'/reset-password',{method:'POST'});
                        const body=ui.node('div',null,'platform-actions');
                        const password=ui.input('text',data.temporary_password,{readOnly:true,autocomplete:'off'});
                        body.append(password,ui.button('复制',notify(async()=>{
                            await navigator.clipboard.writeText(password.value);
                            ui.toast('临时密码已复制');
                        })));
                        ui.dialog('临时密码仅显示一次',body);
                    })),
                    ui.button('资源',notify(()=>details(ctx,account))),
                );
                if(account.role!=='admin')controls.append(ui.button('删除',notify(async()=>{
                    if(!await ui.confirm({title:'删除账号',body:'账号将无法登录，数据保留 30 天。',danger:true,typeToConfirm:account.account}))return;
                    await api(accountPath(account),{method:'DELETE'});
                    selection.delete(account.id);
                    ui.toast('账号已删除');
                    await load();
                }),'is-danger'));
                return controls;
            }
            const columns=[
                {title:'账号',key:'account',sort:true},{title:'显示名',key:'display_name'},
                {title:'角色',render:account=>account.role==='admin'?'管理员':'普通用户'},
                {title:'状态',render:account=>ui.badge(account.deleted_at?'已删除':account.disabled?'已禁用':'启用')},
                {title:'注册时间',key:'created_at',sort:true,render:account=>ui.formatDate(account.created_at)},
                {title:'最后登录',key:'last_login_at',sort:true,render:account=>ui.formatDate(account.last_login_at)},
                {title:'作品',key:'works_count',sort:true},
                {title:'今日用量',render:account=>Object.entries(account.today_usage||{}).map(([key,value])=>`${key} ${value}`).join(' · ')||'—'},
                {title:'配额',render:account=>quotaFields.filter(([key])=>account.quota?.[key]!==undefined)
                    .map(([key,label])=>`${label} ${account.quota[key]}`).join(' · ')||'默认'},
                {title:'操作',render:actions},
            ];
            let nextCursor;
            function render(){
                const ordered=[...rows].sort((a,b)=>{
                    const left=a[sortKey],right=b[sortKey];
                    const comparison=typeof left==='number'?left-right:String(left??'').localeCompare(String(right??''));
                    return descending?-comparison:comparison;
                });
                ui.table(table,{columns,rows:ordered,selectable:selection,onSort:key=>{
                    descending=sortKey===key?!descending:false;sortKey=key;render();
                }});
                pager.replaceChildren();
                ui.more(pager,nextCursor,load);
            }
            async function load(cursor=''){
                const search=new URLSearchParams({q:params.get('q')||'',cursor,limit:'40'});
                if(params.get('role'))search.set('role',params.get('role'));
                if(['true','false'].includes(params.get('state')))search.set('disabled',params.get('state'));
                if(params.get('state')==='deleted')search.set('include_deleted','true');
                const data=await api('/api/admin/accounts?'+search);
                if(signal.aborted)return;
                rows=cursor?[...rows,...data.accounts]:data.accounts;
                rows.forEach(account=>known.set(account.id,account));
                nextCursor=data.next_cursor;
                render();
            }
            async function batch(body){
                const targets=[...selection].map(id=>known.get(id)).filter(account=>account&&!account.deleted_at);
                if(!targets.length){ui.toast('请先选择账号',{type:'error'});return;}
                const results=await Promise.allSettled(targets.map(account=>api(accountPath(account),{method:'PUT',body})));
                const failures=results.filter(result=>result.status==='rejected');
                ui.toast(`已更新 ${targets.length-failures.length} 个账号${failures.length?`，${failures.length} 个失败`:''}`,
                         {type:failures.length?'error':'success'});
                selection.clear();
                await load();
            }
            filters.append(
                ui.button('批量禁用',notify(async()=>{
                    if(selection.size && await ui.confirm({title:'批量禁用账号',body:`处理已选的 ${selection.size} 个账号。`,danger:true}))await batch({disabled:true});
                    else if(!selection.size)ui.toast('请先选择账号',{type:'error'});
                })),
                ui.button('批量设置配额',notify(async()=>{
                    if(!selection.size){ui.toast('请先选择账号',{type:'error'});return;}
                    const quota=quotaInputs(ui,{});
                    if(await ui.confirm({title:'设置所选账号配额',body:quota.box}))await batch({quota:quota.read()});
                })),
            );
            content.replaceChildren(filters,table,pager);
            await load();
        },
    });
})();
