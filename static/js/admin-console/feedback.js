(function () {
    'use strict';
    const root='/api/admin/platform';
    function guard(ctx,action){
        return async (...args)=>{
            try{await action(...args);}
            catch(error){if(!ctx.signal.aborted)ctx.ui.toast(error.message,{type:'error'});}
        };
    }
    function dateToday(){
        return new Date().toLocaleDateString('sv-SE');
    }
    async function edit(report,ctx){
        const {api,ui}=ctx;
        const defaults=await api('/api/platform/assessment-context/defaults');
        const box=ui.node('div',null,'console-form');
        const inputs={
            sku:ui.input('text','',{maxLength:120}),
            category:ui.select(defaults.category.map(v=>[v,v]),report.context?.category||defaults.category[0]),
            channel:ui.select(defaults.channel.map(v=>[v,v]),report.context?.channel||defaults.channel[0]),
            period_start:ui.input('date',dateToday(),{required:true}),
            period_end:ui.input('date',dateToday(),{required:true}),
            label:ui.select([['','按规则'],['hit','爆款'],['potential','潜力'],['normal','普通'],['poor','滞销']],''),
        };
        for(const [key,label] of Object.entries({sku:'SKU',category:'品类',channel:'渠道',period_start:'周期开始',
                                                  period_end:'周期结束',label:'档位'}))box.append(ui.field(label,inputs[key]));
        const measures={sales:'销量',conversion:'转化率',exposure:'曝光',gmv:'GMV',return_rate:'退货率',roi:'ROI'};
        const numeric={};
        for(const [key,label] of Object.entries(measures)){
            const control=ui.input('number','',{min:0,step:'0.001'});
            numeric[key]=control;
            box.append(ui.field(label,control));
        }
        const note=ui.input('text','',{maxLength:1000});
        box.append(ui.field('备注',note));
        if(!await ui.confirm({title:'录入投放数据',body:box}))return;
        const payload=Object.fromEntries(Object.entries(inputs).map(([key,input])=>[key,input.value]));
        payload.label=payload.label||null;
        payload.assessment_id=report.id;
        payload.metrics=Object.fromEntries(Object.entries(numeric).filter(([,input])=>input.value!=='')
            .map(([key,input])=>[key,Number(input.value)]));
        payload.note=note.value;
        const result=await api(root+'/feedback',{method:'POST',body:payload});
        const progress=ui.node('div');
        const dialog=ui.drawer({title:'正在同步投放数据',content:progress});
        const job=await ui.jobProgress(progress,result.job_id,{signal:ctx.signal});
        if(dialog.open)dialog.close();
        if(job?.status!=='succeeded')throw Error(job?.error||'投放数据同步失败');
        ui.toast('投放数据已同步');
        if(job.result?.label==='hit')ui.toast('已标注为爆款，可从爆款展示管理中发布。');
        if(ctx.route.id==='launch-feedback')await ctx.refresh();
    }
    async function mark(report,ctx){
        const work=report.work_id||report.media_url?.split('/').pop()?.split('.')[0];
        if(!work)throw Error('找不到作品标识');
        await ctx.api(root+'/works/'+encodeURIComponent(report.account_id)+'/'+encodeURIComponent(work)+'/mark-launched',{
            method:'POST',body:{assessment_id:report.id},
        });
        ctx.ui.toast('作品已标记为已投放');
    }
    function prediction(report,ctx,model){
        const {ui}=ctx;
        const content=ui.node('div');
        content.append(ui.node('p',`样本 ${report.sample_count} · AUC ${report.auc?.toFixed(3)??'—'} · 斯皮尔曼 ${report.spearman?.toFixed(3)??'—'}`));
        const graph=ui.node('div');
        const labels=Object.keys(report.dimension_correlations);
        if(labels.length)window.PlatformCharts.bar(graph,labels,[{
            name:'维度相关性',values:labels.map(key=>Math.max(0,report.dimension_correlations[key]||0)),
        }]);
        content.append(graph);
        const plot=ui.node('div');
        const chart=document.createElementNS('http://www.w3.org/2000/svg','svg');
        chart.setAttribute('viewBox','0 0 390 210');
        chart.setAttribute('class','platform-chart');
        chart.setAttribute('role','img');
        chart.setAttribute('aria-label','预测分数与实际销量百分位散点');
        for(const row of report.points){
            const dot=document.createElementNS(chart.namespaceURI,'circle');
            dot.setAttribute('cx',String(20+row.score*3.5));
            dot.setAttribute('cy',String(190-row.sales_percentile*170));
            dot.setAttribute('r','3.2');
            dot.setAttribute('class',row.hit?'fill':'mark');
            chart.append(dot);
        }
        plot.append(chart);content.append(plot);
        const dialog=ui.drawer({title:`v${model.version} 预测表现`,content});
        content.append(ui.button('生成校准草稿',guard(ctx,async()=>{
            const {job_id}=await ctx.api(root+'/viral/models/'+model.id+'/calibrate?version='+model.version,{method:'POST'});
            const wait=ui.node('div');content.append(wait);
            const job=await ui.jobProgress(wait,job_id,{signal:ctx.signal});
            if(job?.status!=='succeeded')throw Error(job?.error||'校准失败');
            ui.toast(`已生成 v${job.result.version} 草稿`);
            dialog.close();
            await ctx.refresh();
        }),'is-primary'));
    }
    window.AdminConsole.register({
        id:'launch-feedback',group:'content',order:32,title:'投放回填',icon:'clipboard-check',
        async mount(content,ctx){
            const {ui,api,route,setTabs,go,signal}=ctx;
            const status=route.query.get('status')||'ready';
            setTabs([['ready','已回填'],['pending','待回填']],status,key=>go('launch-feedback',{status:key}));
            const data=await api(root+'/feedback'+(status==='pending'?'/pending':''));
            if(signal.aborted)return;
            const table=ui.node('div');
            const importButton=ui.button('批量导入回填',guard(ctx,async()=>{
                const field=ui.input('file');field.accept='.csv';field.required=true;
                const box=ui.node('div');
                box.append(ui.node('p','使用评估ID、作品ID或已录入的SKU关联作品。CSV 需包含品类、渠道、周期开始、周期结束及销量或转化率。'),
                           ui.field('CSV 表格',field));
                if(!await ui.confirm({title:'预检投放回填',body:box}))return;
                const body=new FormData();body.append('csv_file',field.files[0]);
                const preview=await api(root+'/feedback/import/preview',{method:'POST',body});
                const out=ui.node('div');
                ui.table(out,{rows:preview.rows,columns:[{title:'行号',key:'line'},{title:'状态',key:'status'},{title:'问题',key:'message'}]});
                if(!await ui.confirm({title:`提交 ${preview.ready} 行回填数据`,body:out}))return;
                const {job_id}=await api(root+'/feedback/import/'+preview.id+'/commit',{method:'POST'});
                const progress=ui.node('div');content.append(progress);
                const job=await ui.jobProgress(progress,job_id,{signal});
                if(job?.status!=='succeeded')throw Error(job?.error||'回填批次未完成');
                ui.toast(`已提交 ${job.result.ok} 条回填任务`);
                await ctx.refresh();
            }));
            ui.table(table,{rows:data.items,columns:status==='pending'?[
                {title:'作品',key:'work_id'},{title:'账号',key:'account_id'},
                {title:'操作',render:item=>ui.button('录入投放数据',guard(ctx,async()=>{
                    if(!item.assessment_id)throw Error('请先完成该作品的潜力评估');
                    const {report}=await api(root+'/viral/assessments/'+item.assessment_id);
                    await edit(report,ctx);
                }))},
            ]:[
                {title:'作品',key:'work_id'},{title:'SKU',key:'sku'},{title:'渠道',key:'channel'},
                {title:'销量',render:item=>item.metrics.sales??'—'},{title:'档位',key:'label'},
                {title:'进度',render:item=>ui.badge(item.status==='ready'?'succeeded':'pending')},
                {title:'操作',render:item=>{
                    const actions=ui.node('div',null,'platform-actions');
                    actions.append(ui.button('更新数据',guard(ctx,async()=>{
                        const {report}=await api(root+'/viral/assessments/'+item.assessment_id);
                        await edit(report,ctx);
                    })),ui.button('加入爆款展示',guard(ctx,()=>window.PlatformShowcase.edit(ctx,{launch_result_id:item.id}))));
                    return actions;
                }},
            ]});
            content.replaceChildren(importButton,table);
        },
    });
    window.AdminConsole.register({
        id:'brand-dna',group:'content',order:33,title:'品牌风格基因',icon:'dna',
        async mount(content,ctx){
            const {ui,api,signal}=ctx;
            const data=await api(root+'/brand-dna/reports');
            const {items:brands}=await api(root+'/styles/brands');
            const brand=ui.select(brands.map(b=>[b.id,b.name]),'default');
            const values=await api('/api/platform/assessment-context/defaults');
            if(signal.aborted)return;
            const panel=ui.node('div',null,'platform-actions');
            const progress=ui.node('div');
            const table=ui.node('div');
            const category=ui.select([['','全部品类'],...values.category.map(v=>[v,v])],'');
            const channel=ui.select([['','全部渠道'],...values.channel.map(v=>[v,v])],'');
            async function open(report){
                const body=ui.node('div');
                const stats=ui.node('div');
                ui.table(stats,{rows:report.result,columns:[
                    {title:'特征',key:'kind'},{title:'取值',key:'value'},{title:'提升度',render:item=>item.lift?.toFixed(2)??'—'},
                    {title:'样本',key:'samples'},{title:'p 值',render:item=>item.p_value.toFixed(3)},
                ]});
                const choices=ui.node('div',null,'platform-actions');
                const ids=[...new Set(report.result.filter(item=>item.direction==='positive').flatMap(item=>item.representatives))];
                choices.append(...ids.map(id=>ui.field(id.slice(0,8),ui.input('checkbox',id))));
                const dialog=ui.drawer({title:'风格基因报告',content:body});
                body.append(stats,choices,ui.button('生成风格模板草稿',guard(ctx,async()=>{
                    const case_ids=[...choices.querySelectorAll('input:checked')].map(item=>item.value);
                    if(case_ids.length<4||case_ids.length>8)throw Error('请选择 4 到 8 张正向特征代表图');
                    const {job_id}=await api(root+'/brand-dna/reports/'+report.id+'/to-style',{method:'POST',body:{case_ids}});
                    dialog.close();
                    ctx.go('brand-styles',{job:job_id});
                })));
            }
            panel.append(ui.field('品牌',brand),category,channel,ui.button('运行分析',guard(ctx,async()=>{
                const {job_id}=await api(root+'/brand-dna/run',{method:'POST',body:{style_brand_id:brand.value,category:category.value,channel:channel.value}});
                await ui.jobProgress(progress,job_id,{signal});
                await ctx.refresh();
            }),'is-primary'));
            ui.table(table,{rows:data.items,columns:[
                {title:'品类',render:item=>item.category||'全部'},{title:'渠道',render:item=>item.channel||'全部'},
                {title:'品牌',render:item=>brands.find(b=>b.id===item.style_brand_id)?.name||'默认品牌'},{title:'特征数',render:item=>item.result.length},{title:'生成时间',render:item=>ui.formatDate(item.created_at)},
                {title:'报告',render:item=>ui.button('查看',guard(ctx,()=>open(item)))},
            ]});
            content.replaceChildren(panel,progress,table);
        },
    });
    window.PlatformFeedback={edit,mark,prediction};
})();
