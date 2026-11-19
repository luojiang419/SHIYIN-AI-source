(function () {
    'use strict';
    const kinds=[['image','图片'],['video','视频'],['assessment','评估']];

    window.AdminConsole.register({
        id:'overview', order:0, title:'概览', icon:'layout-dashboard',
        async mount(content,{api,ui,signal}) {
            const state=await api('/api/admin/platform/overview');
            if(signal.aborted)return;
            const metrics=ui.node('div',null,'console-metrics');
            for(const [label,value] of [
                ['注册账号',state.registered_users],['7 日活跃',state.active_users_7d],
                ['今日生成',(state.today.image||0)+(state.today.video||0)],
                ['今日评估',state.today.assessment||0],['队列积压',state.queued_jobs],
                ['待审核素材',state.pending_assets],['24 小时服务错误',state.provider_errors_24h],
            ]){
                const card=ui.node('div',null,'console-metric');
                card.append(ui.node('strong',value),ui.node('span',label));
                metrics.append(card);
            }
            const grid=ui.node('div',null,'console-charts');
            const byDay=ui.node('section',null,'console-card');
            const byModel=ui.node('section',null,'console-card');
            const dayChart=ui.node('div'),modelChart=ui.node('div');
            byDay.append(ui.node('h2','近 30 天生成与评估'),dayChart);
            byModel.append(ui.node('h2','近 7 天模型调用'),modelChart);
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
            const failures=ui.node('section',null,'console-card');
            const jobList=ui.node('div'), errorList=ui.node('div');
            failures.append(ui.node('h2','最近异常'),ui.node('h3','失败任务'),jobList,
                            ui.node('h3','服务错误'),errorList);
            ui.table(jobList,{rows:state.failed_jobs,columns:[
                {title:'任务类型',key:'kind'},{title:'错误',key:'error'},
                {title:'结束时间',render:item=>ui.formatDate(item.finished_at)},
            ]});
            ui.table(errorList,{rows:state.recent_errors,columns:[
                {title:'账号',key:'actor_name'},{title:'状态',key:'status'},
                {title:'时间',render:item=>ui.formatDate(item.created_at)},
            ]});
            content.replaceChildren(metrics,grid,failures);
        },
    });
})();
