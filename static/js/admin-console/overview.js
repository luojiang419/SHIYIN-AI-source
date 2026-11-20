(function () {
    'use strict';
    const kinds=[['image','图片'],['video','视频'],['assessment','评估']];

    window.AdminConsole.register({
        id:'overview', order:0, title:'概览', icon:'layout-dashboard',
        async mount(content,{api,ui,signal}) {
            const state=await api('/api/admin/platform/overview');
            if(signal.aborted)return;
            const metrics=ui.node('div',null,'console-metrics');
            function icon(name,className) {
                const holder=ui.node('span',null,className);
                holder.setAttribute('aria-hidden','true');
                const glyph=ui.node('i');
                glyph.dataset.lucide=name;
                holder.append(glyph);
                return holder;
            }
            function heading(text,name) {
                const title=ui.node('h2');
                title.append(icon(name),ui.node('span',text));
                return title;
            }
            for(const [label,value,glyph,alert] of [
                ['注册账号',state.registered_users,'users'],['7 日活跃',state.active_users_7d,'activity'],
                ['今日生成',(state.today.image||0)+(state.today.video||0),'image'],
                ['今日评估',state.today.assessment||0,'scan-line'],['队列积压',state.queued_jobs,'layers'],
                ['待审核素材',state.pending_assets,'shield-check'],['24 小时服务错误',state.provider_errors_24h,'circle-alert',true],
            ]){
                const card=ui.node('div',null,'console-metric');
                const labelRow=ui.node('div',null,'console-metric-heading');
                labelRow.append(icon(glyph,'console-metric-icon'),ui.node('span',label));
                if(alert&&Number(value)>0)card.classList.add('is-alert');
                card.append(labelRow,ui.node('strong',value));
                metrics.append(card);
            }
            const grid=ui.node('div',null,'console-charts');
            const byDay=ui.node('section',null,'console-card');
            const byModel=ui.node('section',null,'console-card');
            const dayChart=ui.node('div'),modelChart=ui.node('div');
            byDay.append(heading('近 30 天生成与评估','chart-no-axes-combined'),dayChart);
            byModel.append(heading('近 7 天模型调用','chart-pie'),modelChart);
            grid.append(byDay,byModel);
            const days=Array.from({length:30},(_,index)=>{
                const date=new Date();
                date.setDate(date.getDate()-29+index);
                return date.toLocaleDateString('sv-SE');
            });
            const successful=state.usage_by_day.filter(item=>item.status==='succeeded');
            window.PlatformCharts.line(dayChart,days.map(day=>day.slice(5)),kinds.map(([kind,name])=>({
                name,values:days.map(day=>successful.find(item=>item.label===day&&item.kind===kind)?.units||0),
            })),{title:'近 30 天生成与评估'});
            const models=new Map();
            for(const item of state.usage_by_model)if(item.status==='succeeded'){
                const name=item.label||'未标注';
                models.set(name,(models.get(name)||0)+item.units);
            }
            if(models.size)window.PlatformCharts.donut(modelChart,[...models.keys()],[...models.values()],{title:'模型调用占比'});
            else modelChart.append(ui.node('p','暂无模型调用','platform-empty'));
            const failures=ui.node('div',null,'console-failures');
            const jobsCard=ui.node('section',null,'console-card');
            const errorsCard=ui.node('section',null,'console-card');
            const jobList=ui.node('div'), errorList=ui.node('div');
            jobsCard.append(heading('失败任务','list-restart'),jobList);
            errorsCard.append(heading('服务错误','circle-alert'),errorList);
            failures.append(jobsCard,errorsCard);
            ui.table(jobList,{rows:state.failed_jobs,columns:[
                {title:'任务类型',key:'kind'},{title:'错误',key:'error'},
                {title:'结束时间',render:item=>ui.formatDate(item.finished_at)},
            ]});
            ui.table(errorList,{rows:state.recent_errors,columns:[
                {title:'账号',key:'actor_name'},{title:'状态',key:'status'},
                {title:'时间',render:item=>ui.formatDate(item.created_at)},
            ]});
            content.replaceChildren(metrics,grid,failures);
            window.lucide?.createIcons();
        },
    });
})();
