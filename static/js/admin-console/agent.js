(function(){
    'use strict';
    const endpoint='/api/admin/platform/agent/tokens';
    const commands=[
        'python -m pip install -r tools/mcp/shiying-platform-mcp/requirements.txt',
        '[mcp_servers.shiying]',
        'command = "python"',
        'args = ["<工作树>/tools/mcp/shiying-platform-mcp/server.py"]',
        `env = { SHIYING_BASE_URL = ${JSON.stringify(location.origin)}, SHIYING_TOKEN_FILE = "C:/Users/<you>/.shiying/token" }`,
    ];
    window.AdminConsole.register({
        id:'agent-tokens',group:'system',order:58,title:'智能体接入',icon:'bot',
        visible:()=>window.StudioRuntime.has('server'),
        async mount(content,ctx){
            const {ui,api,signal}=ctx;
            const {items,scopes,presets}=await api(endpoint);
            if(signal.aborted)return;
            const table=ui.node('div');
            function guard(action){
                return async (...args)=>{
                    try{await action(...args);}
                    catch(error){if(!signal.aborted)ui.toast(error.message,{type:'error'});}
                };
            }
            async function issue(){
                const form=ui.node('div');
                const name=ui.input('text','',{required:true,maxLength:80});
                const expiration=ui.select([['30','30 天'],['90','90 天'],['180','180 天'],['0','永久']],'90');
                const role=ui.select([['read_only','只读助手'],['content','内容运营'],['all','完全控制']],'read_only');
                form.append(ui.field('令牌名称',name),ui.field('有效期',expiration),ui.field('权限预设',role));
                const notes=ui.node('p');
                expiration.onchange=()=>{notes.textContent=expiration.value==='0'?'永久令牌在撤销之前一直有效。':'';};
                form.append(notes);
                const choices=ui.node('div',null,'console-form');
                const boxes=new Map();
                for(const scope of scopes){
                    const check=ui.input('checkbox','',{checked:presets.read_only.includes(scope)});
                    boxes.set(scope,check);
                    choices.append(ui.field(scope,check));
                }
                role.onchange=()=>{
                    for(const [scope,input] of boxes)input.checked=presets[role.value].includes(scope);
                };
                form.append(choices);
                if(!await ui.confirm({title:'签发个人访问令牌',body:form}))return;
                const permissions=[...boxes].filter(([,check])=>check.checked).map(([scope])=>scope);
                if(!permissions.length)throw Error('请至少选择一项权限');
                const signed=await api(endpoint,{method:'POST',body:{
                    name:name.value.trim(),days:Number(expiration.value),scopes:permissions,
                }});
                const secret=ui.input('text',signed.token,{readOnly:true,autocomplete:'off'});
                const details=ui.node('div',null,'platform-actions');
                details.append(secret,ui.button('复制令牌',guard(async()=>{
                    await navigator.clipboard.writeText(secret.value);
                    ui.toast('令牌已复制');
                })));
                const dialog=ui.dialog('令牌仅显示一次',details);
                dialog.addEventListener('close',()=>void ctx.refresh(),{once:true});
            }
            ui.table(table,{rows:items,columns:[
                {title:'名称',key:'name'},{title:'前缀',key:'prefix'},
                {title:'权限',render:item=>item.scopes.join(' · ')},
                {title:'过期时间',render:item=>item.expires_at?ui.formatDate(item.expires_at):'永久'},
                {title:'最近使用',render:item=>ui.formatDate(item.last_used_at)},
                {title:'来源 IP',key:'last_used_ip'},{title:'近 7 天调用',key:'calls_7d'},
                {title:'状态',render:item=>item.revoked_at?'已吊销':item.expires_at&&item.expires_at<Date.now()?'已过期':'有效'},
                {title:'操作',render:item=>{
                    const actions=ui.node('div',null,'platform-actions');
                    actions.append(ui.button('审计记录',()=>ctx.go('audit',{actor:'token:'+item.id})));
                    if(!item.revoked_at)actions.append(ui.button('吊销',guard(async()=>{
                        if(!await ui.confirm({title:'吊销访问令牌',body:item.name,danger:true}))return;
                        await api(endpoint+'/'+item.id,{method:'DELETE'});
                        await ctx.refresh();
                    }),'is-danger'));
                    return actions;
                }},
            ]});
            const config=ui.node('section',null,'console-card');
            config.append(ui.node('h2','Codex 连接示例'),ui.node('pre',commands.join('\n'),'console-summary'));
            content.replaceChildren(ui.button('签发令牌',guard(issue),'is-primary'),table,config);
        },
    });
})();
