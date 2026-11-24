(function () {
    'use strict';
    const endpoint='/api/platform/assessments';
    const confidence={low:'置信度低',medium:'置信度中',high:'置信度高'};
    async function api(path,body){
        const response=await fetch(path,{cache:'no-store',...(body?{
            method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
        }:{})});
        const data=await response.json().catch(()=>({}));
        if(!response.ok)throw Error(typeof data.detail==='string'?data.detail:'评估请求失败');
        return data;
    }
    function exportReport(report) {
        const canvas=document.createElement('canvas');
        canvas.width=920;
        const dimensions=Object.values(report.dimensions||{});
        canvas.height=240+dimensions.length*39;
        const context=canvas.getContext('2d');
        context.fillStyle='#fff';context.fillRect(0,0,canvas.width,canvas.height);
        context.fillStyle='#222';
        context.font='700 31px "Microsoft YaHei", sans-serif';
        context.fillText('爆款潜力预评估',34,55);
        context.font='700 46px monospace';
        context.fillText(`${report.grade} ${report.overall}`,34,120);
        context.font='20px "Microsoft YaHei", sans-serif';
        context.fillText(report.notice,34,162,850);
        dimensions.forEach((item,index)=>{
            const y=208+index*39;
            context.fillStyle='#222';context.fillText(item.name,34,y,260);
            context.fillStyle='#ead8c4';context.fillRect(310,y-16,375,16);
            context.fillStyle='#9a6636';context.fillRect(310,y-16,item.score*3.75,16);
            context.fillStyle='#222';context.fillText(String(item.score),714,y);
        });
        const anchor=document.createElement('a');
        anchor.download='爆款潜力预评估.png';
        anchor.href=canvas.toDataURL('image/png');
        anchor.click();
    }
    function show(report,{rerun}={}) {
        const ui=window.PlatformUI;
        const content=ui.node('div',null,'platform-assessment');
        const score=ui.node('div',null,'platform-actions platform-assessment-score');
        score.append(ui.node('strong',report.overall??'—'),ui.badge(report.grade||report.status),
                     ui.node('span',confidence[report.confidence]||''));
        content.append(score,ui.node('p',report.notice));
        if(report.comparison_scope)content.append(ui.node('p','案例范围 · '+report.comparison_scope));
        if(report.probability!=null){
            content.append(ui.node('p',`校准爆款概率约 ${Math.round(report.probability*100)}%`));
        }
        if(report.status!=='succeeded'){
            content.append(ui.node('p',report.error||'评估尚未完成。'));
            return ui.drawer({title:'爆款潜力',width:'480px',content});
        }
        const dimensions=Object.entries(report.dimensions||{});
        if(dimensions.length){
            const gauge=ui.node('div'),radar=ui.node('div');
            window.PlatformCharts.gauge(gauge,report.overall,{title:'爆款潜力总分'});
            window.PlatformCharts.radar(radar,dimensions.map(([id,value])=>value.name||id),[
                {name:'作品评分',values:dimensions.map(([,value])=>value.score)},
            ],{title:'各维度评分'});
            content.append(gauge,radar);
            for(const [id,value] of dimensions){
                const section=ui.node('details',null,'platform-assessment-dimension');
                const bar=ui.node('progress');
                bar.max=100;bar.value=value.score;
                bar.setAttribute('aria-label',value.name||id);
                section.append(ui.node('summary',`${value.name||id} · ${value.score} 分`),bar,ui.node('p',value.evidence));
                content.append(section);
            }
        }
        if(report.suggestions?.length){
            content.append(ui.node('h3','改进建议'));
            for(const item of report.suggestions)content.append(ui.node('p',`${item.change} · ${item.expected_impact}`));
        }
        if(report.similar?.length){
            content.append(ui.node('h3','相似案例'),ui.node('p',`检索到 ${report.similar.length} 条相似爆款案例`));
        }
        if(report.percentile!=null)content.append(ui.node('p',`超过本品类 ${Math.round(report.percentile*100)}% 已评估作品`));
        content.append(ui.node('p',`评分模型 ${report.model_id} v${report.model_version} · ${ui.formatDate(report.finished_at)}`));
        const actions=ui.node('div',null,'platform-actions');
        const dialog=ui.drawer({title:'爆款潜力',width:'480px',content});
        actions.append(ui.button('导出 PNG',()=>exportReport(report)));
        if(rerun)actions.append(ui.button('重新评估',async()=>{
            if(await ui.confirm({title:'重新评估作品',body:'重新评估会使用一次评估额度。'})){
                dialog.close();void rerun().catch(error=>ui.toast(error.message,{type:'error'}));
            }
        }));
        content.append(actions);
        return dialog;
    }
    async function run(target, context, force=false){
        const ui=window.PlatformUI;
        const requested=await api(endpoint,{...target,context,force});
        if(requested.job_id && requested.status!=='succeeded'){
            const progress=ui.node('div',null,'platform-actions');
            const dialog=ui.drawer({title:'正在分析爆款潜力',width:'480px',content:progress});
            const job=await ui.jobProgress(progress,requested.job_id);
            if(!dialog.open)return;
            dialog.close();
            if(job?.status!=='succeeded')throw Error(job?.error||'评估任务未完成');
        }
        const {report}=await api(endpoint+'/'+encodeURIComponent(requested.assessment_id));
        show(report,{rerun:()=>run(target,context,true)});
    }
    async function start({workId='',url=''}){
        const ui=window.PlatformUI;
        const target=workId?{work_id:workId}:{media_url:url};
        if(workId){
            const {items}=await api(endpoint+'?work_id='+encodeURIComponent(workId));
            const prior=items.find(item=>item.status==='succeeded');
            if(prior){show(prior,{rerun:()=>run(target,prior.context,true)});return;}
        }
        const values=await api('/api/platform/assessment-context/defaults');
        const box=ui.node('div',null,'platform-actions');
        const categories=values.category.map(value=>[value,value]);
        const category=ui.select([['','未指定'],...categories],'');
        const channels=values.channel.map(value=>[value,value]);
        const channel=ui.select([['','未指定'],...channels],'');
        const audience=ui.input('text','',{placeholder:'选填',maxLength:500});
        box.append(ui.field('目标品类',category),ui.field('投放渠道',channel),ui.field('目标人群',audience));
        if(!await ui.confirm({title:'分析爆款潜力',body:box}))return;
        await run(target,{category:category.value,channel:channel.value,target_audience:audience.value.trim()});
    }
    window.PlatformAssessment={start,show};
})();
