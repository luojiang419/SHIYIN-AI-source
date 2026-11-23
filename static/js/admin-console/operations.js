(function () {
    'use strict';
    const register=window.AdminConsole.register;
    const quotaKeys=[['image_daily','每日图片'],['video_daily','每日视频'],['assessment_daily','每日评估']];
    const dateString=date=>date.toLocaleDateString('sv-SE');
    const dateAt=(delta=0)=>{const date=new Date();date.setDate(date.getDate()+delta);return dateString(date);};
    const usageLabels={image:'图片', video:'视频', llm:'助手', analysis:'解析', assessment:'评估'};

    function filters(ui, inputs, submit) {
        const form=ui.node('form',null,'console-toolbar');
        const button=ui.button('查询',()=>{},'is-primary');
        button.type='submit';
        form.append(...inputs,button);
        form.onsubmit=event=>{event.preventDefault();void submit();};
        return form;
    }
    function withFeedback(ctx, operation) {
        return async ()=>{
            try {await operation();}
            catch(error){if(!ctx.signal.aborted)ctx.ui.toast(error.message,{type:'error'});}
        };
    }
    function renderQuota(ui, fields, quota) {
        for(const [key,label] of quotaKeys){
            const control=ui.input('number',quota[key]??'',{min:'0',max:'1000000',required:true});
            fields.set(key,control);
            fields.container.append(ui.field(label,control));
        }
    }
    function quotaValues(fields) {
        return Object.fromEntries([...fields].map(([key,input])=>[key,Number(input.value)]));
    }
    function iframeModule(title,path) {
        return (content,{ui})=>{
            const iframe=ui.node('iframe',null,'console-module-page');
            iframe.title=title;
            iframe.src=path+'?embedded=platform';
            content.replaceChildren(iframe);
        };
    }

    register({id:'providers',group:'system',order:50,title:'API 与模型',icon:'plug',mount:iframeModule('API 与模型','/static/api-settings.html')});
    register({id:'app-settings',group:'system',order:51,title:'应用设置',icon:'sliders-horizontal',mount:iframeModule('应用设置','/static/app-settings.html')});

    register({
        id:'usage',group:'system',order:60,title:'用量与配额',icon:'bar-chart-3',
        async mount(content,ctx) {
            const {api,ui,signal}=ctx;
            const group=ui.select([['account','按账号'],['model','按模型'],['day','按天']],'day');
            const period=ui.select([['1','今天'],['7','近 7 天'],['30','近 30 天'],['','自定义']],'30');
            const from=ui.input('date',dateAt(-29)), to=ui.input('date',dateAt());
            const chart=ui.node('div',null,'console-card');
            const table=ui.node('div');
            const columns=[
                {title:'分组',render:item=>item.label||'未标注'},{title:'类型',render:item=>usageLabels[item.kind]||item.kind},
                {title:'状态',render:item=>ui.badge(item.status)},{title:'用量',key:'units'},{title:'调用次数',key:'requests'},
            ];
            let rows=[];
            async function load(){
                const params=new URLSearchParams({group:group.value});
                if(from.value)params.set('from',from.value);
                if(to.value)params.set('to',to.value);
                const data=await api('/api/admin/usage?'+params);
                if(signal.aborted)return;
                rows=data.items;
                ui.table(table,{columns,rows});
                const totals=new Map();
                for(const item of rows)if(item.status==='succeeded'){
                    const key=item.label||'未标注';
                    totals.set(key,(totals.get(key)||0)+item.units);
                }
                if(totals.size)window.PlatformCharts.bar(chart,[...totals.keys()],[{name:'成功调用',values:[...totals.values()]}]);
                else chart.replaceChildren(ui.node('p','所选时间内暂无成功调用','platform-empty'));
            }
            period.onchange=()=>{
                if(period.value){from.value=dateAt(1-Number(period.value));to.value=dateAt();}
                void withFeedback(ctx,load)();
            };
            from.onchange=to.onchange=()=>{period.value='';};
            const controls=filters(ui,[group,period,ui.field('开始日期',from),ui.field('结束日期',to)],withFeedback(ctx,load));
            controls.append(
                ui.button('导出 CSV',()=>ui.csv('platform-usage.csv',[
                    columns.map(column=>column.title),...rows.map(item=>[item.label,item.kind,item.status,item.units,item.requests]),
                ])),
                ui.button('默认配额',withFeedback(ctx,async()=>{
                    const state=await api('/api/admin/platform/settings');
                    const fields=new Map();
                    fields.container=ui.node('div',null,'platform-actions');
                    renderQuota(ui,fields,state.default_quotas);
                    if(!await ui.confirm({title:'全局默认配额',body:fields.container}))return;
                    await api('/api/admin/platform/settings',{method:'PUT',body:{default_quotas:quotaValues(fields)}});
                    ui.toast('默认配额已保存');
                })),
            );
            content.replaceChildren(controls,chart,table);
            await load();
        },
    });

    register({
        id:'audit',group:'system',order:61,title:'审计日志',icon:'shield-check',
        async mount(content,ctx) {
            const {api,ui,signal}=ctx;
            const actor=ui.input('search',ctx.route.query.get('actor')||'',{placeholder:'操作者 ID',maxLength:120});
            const action=ui.input('search','',{placeholder:'操作名称',maxLength:160});
            const from=ui.input('date',dateAt(-29)),to=ui.input('date',dateAt());
            let rows=[];
            const table=ui.node('div'),pager=ui.node('div');
            const columns=[
                {title:'时间',render:item=>ui.formatDate(item.created_at)},{title:'操作者',render:item=>item.actor_name||item.actor},
                {title:'动作',key:'action'},{title:'来源 IP',key:'ip'},{title:'目标',key:'target'},{title:'状态',key:'status'},
                {title:'详情',render:item=>ui.button('查看',()=>{
                    const value=ui.node('pre',JSON.stringify(item.detail,null,2),'console-summary');
                    ui.drawer({title:item.action,content:value});
                })},
            ];
            async function load(cursor=''){
                const params=new URLSearchParams({actor:actor.value.trim(),action:action.value.trim(),limit:'60'});
                if(from.value)params.set('from',from.value);
                if(to.value)params.set('to',to.value);
                if(cursor)params.set('cursor',cursor);
                const data=await api('/api/admin/audit?'+params);
                if(signal.aborted)return;
                rows=cursor?[...rows,...data.items]:data.items;
                ui.table(table,{columns,rows});
                pager.replaceChildren();
                ui.more(pager,data.next_cursor,load);
            }
            const controls=filters(ui,[actor,action,ui.field('开始日期',from),ui.field('结束日期',to)],withFeedback(ctx,()=>load()));
            controls.append(ui.button('导出已加载记录',()=>ui.csv('platform-audit.csv',[
                ['时间','操作者','动作','来源 IP','目标','状态','详情'],
                ...rows.map(item=>[ui.formatDate(item.created_at),item.actor,item.action,item.ip,item.target,item.status,JSON.stringify(item.detail)]),
            ])));
            content.replaceChildren(controls,table,pager);
            await load();
        },
    });

    register({
        id:'jobs',group:'system',order:62,title:'后台任务',icon:'list-checks',
        badge:async()=> (await window.AdminConsole.api('/api/admin/platform/overview')).queued_jobs,
        async mount(content,ctx) {
            const {api,ui,signal}=ctx;
            const status=ui.select([['','全部状态'],['queued','队列中'],['running','运行中'],['failed','失败'],['succeeded','成功'],['cancelled','已取消']],'');
            const kind=ui.input('search','',{placeholder:'任务类型',maxLength:80});
            const table=ui.node('div');
            function tools(item){
                const actions=ui.node('div',null,'platform-actions');
                if(item.error)actions.append(ui.button('查看错误',()=>ui.drawer({title:'任务错误',content:ui.node('p',item.error)})));
                for(const [action,label,allowed] of [['retry','重试',item.status==='failed'],['cancel','取消',['queued','running'].includes(item.status)]]){
                    if(!allowed)continue;
                    actions.append(ui.button(label,withFeedback(ctx,async()=>{
                        if(action==='cancel'&&!await ui.confirm({title:'取消任务',body:item.kind,danger:true}))return;
                        await api('/api/admin/platform/jobs/'+encodeURIComponent(item.id)+'/'+action,{method:'POST'});
                        ui.toast('任务状态已更新');
                        await load();
                    })));
                }
                return actions;
            }
            const columns=[
                {title:'类型',key:'kind'},{title:'账号 ID',key:'account_id'},{title:'状态',render:item=>ui.badge(item.status)},
                {title:'进度',render:item=>`${Math.round(item.progress*100)}% ${item.progress_text||''}`},
                {title:'尝试次数',render:item=>`${item.attempts}/${item.max_attempts}`},
                {title:'创建时间',render:item=>ui.formatDate(item.created_at)},{title:'操作',render:tools},
            ];
            async function load(){
                const params=new URLSearchParams();
                if(status.value)params.set('status',status.value);
                if(kind.value.trim())params.set('kind',kind.value.trim());
                const data=await api('/api/admin/platform/jobs?'+params);
                if(!signal.aborted)ui.table(table,{columns,rows:data.items});
            }
            const controls=filters(ui,[status,kind],withFeedback(ctx,load));
            content.replaceChildren(controls,table);
            await load();
        },
    });

    register({
        id:'settings',group:'system',order:63,title:'系统设置',icon:'settings',
        async mount(content,ctx) {
            const {api,ui,signal}=ctx;
            const data=await api('/api/admin/platform/settings');
            if(signal.aborted)return;
            const form=ui.node('form',null,'console-form console-card');
            const fields=new Map();
            const concurrency=ui.node('p',`当前工作线程数 ${data.running_concurrency}。修改并发数后需重启服务。`,'console-summary');
            for(const [key,label,type,attrs] of [
                ['platform_name','平台名称','text',{maxLength:80}],['session_ttl_days','会话有效期（天）','number',{min:'1',max:'365'}],
                ['upload_max_mb','单个上传上限（MB）','number',{min:'1',max:'200'}],
                ['analysis_concurrency','解析并发数','number',{min:'1',max:'32'}],
                ['analysis_provider_id','解析平台 ID','text',{maxLength:100,required:false}],
                ['analysis_model','解析模型','text',{maxLength:200,required:false}],
                ['auto_assessment_daily','自动评估每日预算','number',{min:'0',max:'10000'}],
            ]){
                const field=ui.input(type,data[key],{required:true,...attrs});
                fields.set(key,field);
                form.append(ui.field(label,field));
            }
            const quota=new Map();
            quota.container=form;
            renderQuota(ui,quota,data.default_quotas);
            const automatic=ui.node('div',null,'platform-actions');
            const surfaces=new Map();
            for(const [key,label] of [['ecommerce','美工工作台'],['canvas','无限画布'],['online','在线生图'],['assistant','AI 助手']]){
                const check=ui.input('checkbox','',{checked:data.auto_assessment_surfaces.includes(key)});
                automatic.append(ui.field(`自动评估 · ${label}`,check));
                surfaces.set(key,check);
            }
            form.append(automatic);
            const showcase=ui.node('div',null,'platform-actions');
            const visibility=new Map();
            for(const [key,label,defaultValue] of [
                ['assessment','评估报告',true],['audience','人群画像',true],['consumer','消费画像',true],
                ['metrics_index','销售指数',true],['metrics_absolute','销售绝对值',false],['style','风格名称',true],
            ]){
                const check=ui.input('checkbox','',{checked:data.showcase_visibility[key]??defaultValue});
                showcase.append(ui.field(`展示公开 · ${label}`,check));
                visibility.set(key,check);
            }
            form.append(showcase);
            const actions=ui.node('div',null,'platform-actions');
            const save=ui.button('保存设置',()=>{},'is-primary');
            save.type='submit';
            actions.append(save,concurrency);
            form.append(actions);
            form.onsubmit=event=>{
                event.preventDefault();
                void withFeedback(ctx,async()=>{
                    const body=Object.fromEntries([...fields].map(([key,input])=>[
                        key,input.type==='number'?Number(input.value):input.value.trim(),
                    ]));
                    body.default_quotas=quotaValues(quota);
                    body.auto_assessment_surfaces=[...surfaces].filter(([,check])=>check.checked).map(([key])=>key);
                    body.showcase_visibility=Object.fromEntries([...visibility].map(([key,check])=>[key,check.checked]));
                    save.disabled=true;
                    try{
                        await api('/api/admin/platform/settings',{method:'PUT',body});
                        window.StudioRuntime.invalidate();
                        ui.toast('系统设置已保存');
                    } finally {save.disabled=false;}
                })();
            };
            content.replaceChildren(form);
        },
    });
})();
