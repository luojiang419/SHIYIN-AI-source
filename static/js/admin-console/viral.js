(function () {
    'use strict';
    const apiRoot='/api/admin/platform/viral';
    const labels=[['','全部档位'],['hit','爆款'],['potential','潜力'],['normal','普通'],['poor','滞销']];
    function guard(ctx,action){
        return async (...args)=>{
            try{await action(...args);}
            catch(error){if(!ctx.signal.aborted)ctx.ui.toast(error.message,{type:'error'});}
        };
    }
    function photo(ui,media){
        const image=ui.node('img');
        image.src=`/platform-media/${media.sha}.${media.ext}?w=400`;
        image.alt='案例图片';image.loading='lazy';
        return image;
    }
    function jsonInput(ui,value,rows=12){
        const area=ui.node('textarea',null,'platform-input console-summary');
        area.value=JSON.stringify(value,null,2);area.rows=rows;
        return area;
    }
    function dictionarySelect(ui,dict,kind,all){
        const options=dict[kind]?.map(item=>[item.value,item.value])||[];
        return ui.select(all?[[ '',kind==='category'?'全部品类':'全部渠道' ],...options]:options,all?'':options[0]?.[0]);
    }
    window.AdminConsole.register({
        id:'viral-cases',group:'content',order:28,title:'爆款数据库',icon:'database',
        async mount(content,ctx){
            const {ui,api,signal}=ctx;
            const {items:dict}=await api(apiRoot+'/dicts');
            if(signal.aborted)return;
            const category=dictionarySelect(ui,dict,'category',true);
            const channel=dictionarySelect(ui,dict,'channel',true);
            const label=ui.select(labels,'');
            const status=ui.select([['','全部解析状态'],['pending','待解析'],['ready','已解析']],'');
            const settings=ui.node('div',null,'console-toolbar');
            const results=ui.node('div');
            const pager=ui.node('div');
            const progress=ui.node('div');
            const selected=new Set();
            let rows=[];
            function readMetrics(form){
                return Object.fromEntries(Object.entries(form)
                    .filter(([,input])=>input.value!=='').map(([key,input])=>[key,Number(input.value)]));
            }
            async function edit(row){
                const box=ui.node('div',null,'console-form');
                const fields={
                    title:ui.input('text',row?.title||'',{required:true,maxLength:120}),
                    sku:ui.input('text',row?.sku||'',{maxLength:120}),
                    category:dictionarySelect(ui,dict,'category',false),channel:dictionarySelect(ui,dict,'channel',false),
                    period:ui.input('text',row?.period||'',{maxLength:120}),label:ui.select(labels.slice(1),row?.label||'normal'),
                    label_source:ui.select([['manual','人工标注'],['rule','按阈值规则']],row?.label_source||'manual'),
                };
                if(row){fields.category.value=row.category;fields.channel.value=row.channel;}
                const captions={title:'案例标题',sku:'SKU',category:'品类',channel:'渠道',period:'统计周期',label:'案例档位',label_source:'标注方式'};
                for(const [key,input] of Object.entries(fields))box.append(ui.field(captions[key],input));
                const metrics={sales:ui.input('number',row?.metrics.sales??'',{min:0}),
                    conversion:ui.input('number',row?.metrics.conversion??'',{min:0,max:1,step:'0.001'}),
                    gmv:ui.input('number',row?.metrics.gmv??'',{min:0,step:'0.01'})};
                box.append(ui.field('销量',metrics.sales),ui.field('转化率 0–1',metrics.conversion),ui.field('GMV',metrics.gmv));
                const brands=await api('/api/admin/platform/styles/brands');
                const brand=ui.select(brands.items.map(b=>[b.id,b.name]),row?.style_brand_id||'default');
                box.append(ui.field('所属品牌',brand));
                const audience=jsonInput(ui,row?.audience||{},3);
                const consumer=jsonInput(ui,row?.consumer||{},3);
                box.append(ui.field('人群画像',audience),ui.field('消费画像',consumer));
                const files=ui.input('file');files.accept='image/*';files.multiple=true;files.required=true;
                if(!row)box.append(ui.field('案例图片',files));
                if(!await ui.confirm({title:row?'编辑案例':'录入案例',body:box}))return;
                const body={
                    ...Object.fromEntries(Object.entries(fields).map(([key,input])=>[key,input.value.trim()])),
                    style_brand_id:brand.value,metrics:readMetrics(metrics),audience:JSON.parse(audience.value),consumer:JSON.parse(consumer.value),
                };
                if(row)await api(apiRoot+'/cases/'+row.id,{method:'PUT',body});
                else{
                    const form=new FormData();
                    form.append('payload_json',JSON.stringify(body));
                    for(const file of files.files)form.append('files',file);
                    await api(apiRoot+'/cases',{method:'POST',body:form});
                }
                await load();
            }
            async function details(row){
                const box=ui.node('div');
                const images=ui.node('div',null,'console-resource-grid');
                images.append(...row.media.map(item=>photo(ui,item)));
                const data=ui.node('pre',JSON.stringify({
                    销售数据:row.metrics,人群画像:row.audience,消费画像:row.consumer,特征:row.features,
                },null,2),'console-summary');
                const dialog=ui.drawer({title:row.title,content:box});
                box.append(images,data,ui.button('编辑',guard(ctx,async()=>{dialog.close();await edit(row);})),
                    ui.button('归档',guard(ctx,async()=>{
                        if(!await ui.confirm({title:'归档案例',body:row.title,danger:true}))return;
                        await api(apiRoot+'/cases/'+row.id,{method:'DELETE'});dialog.close();await load();
                    }),'is-danger'));
            }
            async function importCases(){
                const box=ui.node('div',null,'platform-actions');
                const csv=ui.input('file');csv.accept='.csv';csv.required=true;
                const zip=ui.input('file');zip.accept='.zip';zip.required=true;
                const mapping=jsonInput(ui,{},4);
                const template=ui.node('a','下载 CSV 模板','platform-button');
                template.href=apiRoot+'/import-template';
                box.append(template,ui.field('CSV 表格',csv),ui.field('图片 ZIP',zip),ui.field('自定义列映射（选填）',mapping));
                if(!await ui.confirm({title:'预检案例导入',body:box}))return;
                const data=new FormData();
                data.append('csv_file',csv.files[0]);data.append('images',zip.files[0]);data.append('mapping',mapping.value);
                const preview=await api(apiRoot+'/import/preview',{method:'POST',body:data});
                const table=ui.node('div');
                ui.table(table,{rows:preview.rows,columns:[{title:'行号',key:'line'},{title:'状态',key:'status'},{title:'说明',key:'message'}]});
                if(!await ui.confirm({title:`导入 ${preview.ready} 条有效案例`,body:table}))return;
                const {job_id,report}=await api(apiRoot+'/import/'+preview.id+'/commit',{method:'POST'});
                if(job_id)await ui.jobProgress(progress,job_id,{signal});
                const outcome=report||await api(apiRoot+'/import/'+preview.id);
                ui.toast(`导入 ${outcome.ok} 条，跳过 ${outcome.skipped||0} 条，失败 ${outcome.failed} 条`);
                await load();
            }
            async function load(cursor=''){
                const query=new URLSearchParams({category:category.value,channel:channel.value,label:label.value,status:status.value,cursor});
                const data=await api(apiRoot+'/cases?'+query);
                if(signal.aborted)return;
                rows=cursor?[...rows,...data.items]:data.items;
                ui.table(results,{rows,selectable:selected,columns:[
                    {title:'案例',render:row=>ui.button(row.title,guard(ctx,()=>details(row)))},
                    {title:'品类',key:'category'},{title:'渠道',key:'channel'},
                    {title:'档位',render:row=>labels.find(([key])=>key===row.label)?.[1]},
                    {title:'销量',render:row=>row.metrics.sales??'—'},
                    {title:'解析',render:row=>ui.badge(row.analysis_status==='ready'?'succeeded':'pending')},
                ]});
                pager.replaceChildren();
                ui.more(pager,data.next_cursor,load);
            }
            settings.append(category,channel,label,status,ui.button('筛选',guard(ctx,()=>load())),
                ui.button('录入案例',guard(ctx,()=>edit()),'is-primary'),ui.button('批量导入',guard(ctx,importCases)),
                ui.button('提取所选特征',guard(ctx,async()=>{
                    if(!selected.size)throw Error('请先选择案例');
                    const jobs=await api(apiRoot+'/cases/reanalyze',{method:'POST',body:{ids:[...selected]}});
                    for(const id of jobs.job_ids)await ui.jobProgress(progress,id,{signal});
                    await load();
                })),
                ui.button('导出当前列表',()=>ui.csv('爆款案例.csv',[
                    ['案例','品类','渠道','档位','销量','转化率'],...rows.map(row=>[
                        row.title,row.category,row.channel,row.label,row.metrics.sales,row.metrics.conversion,
                    ]),
                ])));
            content.replaceChildren(settings,progress,results,pager);
            await load();
        },
    });

    window.AdminConsole.register({
        id:'scoring-model',group:'content',order:29,title:'评分模型',icon:'gauge',
        async mount(content,ctx){
            const {ui,api,signal}=ctx;
            const {items}=await api(apiRoot+'/models');
            if(signal.aborted)return;
            const active=items.find(item=>item.status==='active');
            const table=ui.node('div');
            const progress=ui.node('div');
            const create=ui.button('另存为草稿',guard(ctx,async()=>{
                const field=jsonInput(ui,active.config);
                if(!await ui.confirm({title:'编辑维度权重和评分细则',body:ui.field('评分配置',field)}))return;
                await api(apiRoot+'/models',{method:'POST',body:{spec:JSON.parse(field.value)}});
                await ctx.refresh();
            }),'is-primary');
            const rules=ui.button('爆款判定规则',guard(ctx,async()=>{
                const {items:dict}=await api(apiRoot+'/dicts');
                const box=ui.node('div',null,'console-form');
                const category=dictionarySelect(ui,dict,'category',true);
                const channel=dictionarySelect(ui,dict,'channel',true);
                const metric=ui.select([['sales','销量'],['conversion','转化率']],'sales');
                const absolute=ui.input('number','',{min:0,step:'0.01',placeholder:'选填'});
                box.append(ui.field('品类',category),ui.field('渠道',channel),ui.field('排序指标',metric),
                           ui.field('爆款绝对阈值',absolute));
                if(!await ui.confirm({title:'按规则更新案例档位',body:box}))return;
                const result=await api(apiRoot+'/case-rules',{method:'POST',body:{
                    category:category.value,channel:channel.value,metric:metric.value,
                    absolute_hit:absolute.value===''?null:Number(absolute.value),
                }});
                ui.toast(`处理 ${result.updated} 条，样本不足的分组 ${result.small_groups} 个`);
            }));
            function operations(item){
                const buttons=ui.node('div',null,'platform-actions');
                const path=apiRoot+'/models/'+item.id+'/'+item.version;
                buttons.append(ui.button('运行回测',guard(ctx,async()=>{
                    const {job_id}=await api(path+'/backtest',{method:'POST'});
                    const result=await ui.jobProgress(progress,job_id,{signal});
                    if(result?.status!=='succeeded')throw Error(result?.error||'回测失败');
                    await ctx.refresh();
                })));
                buttons.append(ui.button('预测表现',guard(ctx,async()=>{
                    const data=await api(path+'/performance');
                    window.PlatformFeedback.prediction(data,ctx,item);
                })));
                if(item.backtest)buttons.append(ui.button('查看报告',()=>{
                    const content=ui.node('div');
                    const metrics=item.backtest;
                    content.append(ui.node('p',`AUC ${metrics.auc?.toFixed(3)??'—'} · 斯皮尔曼 ${metrics.spearman?.toFixed(3)??'—'} · 样本 ${metrics.sample_count}`));
                    if(!metrics.eligible)content.append(ui.node('p','模型区分度不足，请补充案例。'));
                    const canvas=ui.node('div');
                    window.PlatformCharts.bar(canvas,Object.keys(metrics.dimension_auc),[
                        {name:'维度 AUC',values:Object.values(metrics.dimension_auc).map(value=>value??0)},
                    ]);
                    content.append(canvas);
                    ui.drawer({title:`v${item.version} 回测报告`,content});
                }));
                if(item.status!=='active')buttons.append(ui.button('启用',guard(ctx,async()=>{
                    if(!await ui.confirm({title:'启用评分版本',body:item.backtest?.eligible
                        ? `启用 v${item.version}` : '尚未达到回测门槛。启用后，新评估会使用此版本。'}))return;
                    await api(path+'/activate',{method:'POST'});await ctx.refresh();
                })));
                return buttons;
            }
            ui.table(table,{rows:items,columns:[
                {title:'版本',render:item=>`v${item.version}`},{title:'状态',render:item=>item.status==='active'?'生效中':item.status==='draft'?'草稿':'已停用'},
                {title:'AUC',render:item=>item.backtest?.auc?.toFixed(3)??'—'},
                {title:'斯皮尔曼',render:item=>item.backtest?.spearman?.toFixed(3)??'—'},
                {title:'操作',render:operations},
            ]});
            const tools=ui.node('div',null,'platform-actions');
            tools.append(create,rules);
            content.replaceChildren(tools,progress,table);
        },
    });

    window.AdminConsole.register({
        id:'assessment-records',group:'content',order:31,title:'潜力评估记录',icon:'trending-up',
        async mount(content,ctx){
            const {ui,api,signal}=ctx;
            const {items}=await api(apiRoot+'/assessments?limit=100');
            if(signal.aborted)return;
            const table=ui.node('div');
            ui.table(table,{rows:items,columns:[
                {title:'账号',key:'account_id'},{title:'作品',key:'work_id'},{title:'分数',key:'overall'},{title:'等级',key:'grade'},
                {title:'状态',render:item=>ui.badge(item.status)},{title:'时间',render:item=>ui.formatDate(item.created_at)},
                {title:'操作',render:item=>{
                    const actions=ui.node('div',null,'platform-actions');
                    actions.append(ui.button('查看',()=>window.PlatformAssessment.show(item)));
                    if(item.status==='succeeded')actions.append(
                        ui.button('标记已投放',guard(ctx,()=>window.PlatformFeedback.mark(item,ctx))),
                        ui.button('录入投放数据',guard(ctx,()=>window.PlatformFeedback.edit(item,ctx))),
                        ui.button('加入爆款展示',guard(ctx,()=>window.PlatformShowcase.edit(ctx,{assessment_id:item.id}))),
                    );
                    return actions;
                }},
            ]});
            content.replaceChildren(table);
        },
    });
})();
