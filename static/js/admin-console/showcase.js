(function(){
    'use strict';
    const root='/api/admin/platform/showcase';
    const groups=[
        ['assessment','评估解析'],['audience','人群画像'],['consumer','消费画像'],
        ['metrics_index','销售指数与区间'],['metrics_absolute','销量、GMV、ROI 绝对值'],['style','风格名称'],
    ];
    function guard(ctx,action){
        return async (...args)=>{
            try{await action(...args);}
            catch(error){if(!ctx.signal.aborted)ctx.ui.toast(error.message,{type:'error'});}
        };
    }
    async function edit(ctx,sources={},existing=null){
        const {api,ui}=ctx;
        const form=ui.node('div',null,'console-form');
        const title=ui.input('text',existing?.title||'',{maxLength:120,placeholder:'留空使用来源标题'});
        const highlight=ui.input('text',existing?.highlight||'',{maxLength:500});
        const tags=ui.input('text',existing?JSON.parse(existing.tags_json).join('，'):'',{placeholder:'逗号分隔'});
        const sales=ui.input('number',existing?.sales_index??'',{min:0,max:100,step:'0.1'});
        const metrics=ui.node('textarea',null,'platform-input');
        metrics.value=JSON.stringify(existing?JSON.parse(existing.metrics_public_json):{},null,2);
        metrics.rows=4;
        const showPrompt=ui.input('checkbox','',{checked:existing?Boolean(existing.show_prompt):true});
        const pinned=ui.input('checkbox','',{checked:Boolean(existing?.pinned)});
        const status=ui.select([['published','公开'],['hidden','隐藏']],existing?.status||'published');
        const visibility=existing?JSON.parse(existing.visibility_json):{};
        const check=new Map();
        form.append(ui.field('展示标题',title),ui.field('点评',highlight),ui.field('标签',tags),
                    ui.field('销量指数',sales),ui.field('公开指标与区间',metrics),ui.field('公开完整提示词',showPrompt),
                    ui.field('置顶',pinned),ui.field('展示状态',status));
        for(const [key,label] of groups){
            const control=ui.select([['','全局默认'],['true','公开'],['false','隐藏']],
                key in visibility?String(visibility[key]):'');
            check.set(key,control);
            form.append(ui.field(label,control));
        }
        if(!await ui.confirm({title:existing?'编辑爆款展示':'加入爆款展示',body:form}))return;
        const body={
            ...sources,title:title.value.trim(),highlight:highlight.value.trim(),
            tags:tags.value.split(/[,，]/).map(value=>value.trim()).filter(Boolean).slice(0,40),
            sales_index:sales.value===''?null:Number(sales.value),metrics_public:JSON.parse(metrics.value),
            visibility:Object.fromEntries([...check].filter(([,input])=>input.value!=='')
                .map(([key,input])=>[key,input.value==='true'])),
            show_prompt:showPrompt.checked,pinned:pinned.checked,status:status.value,
        };
        const {entry}=await api(existing?root+'/'+existing.id:root,{method:existing?'PUT':'POST',body});
        ui.toast(status.value==='published'?'作品已发布到爆款展示':'展示条目已保存');
        return entry;
    }
    function preview(ctx,entry){
        const {ui}=ctx;
        const content=ui.node('div');
        const scene=ui.node('div',null,'console-resource-grid');
        for(const item of entry.media){
            const picture=ui.node('img');
            picture.src=item.url;
            picture.alt=entry.title;
            scene.append(picture);
        }
        content.append(scene,ui.node('p',`${entry.title} · ${entry.author||''}`));
        content.append(ui.node('pre',JSON.stringify({
            指标:entry.metrics_public,绝对值:entry.metrics_absolute,人群:entry.audience,消费:entry.consumer,
            评分:entry.assessment,风格:entry.style,提示词:entry.generation,
        },null,2),'console-summary'));
        ui.drawer({title:'用户视角预览',content});
    }
    window.AdminConsole.register({
        id:'showcase-admin',group:'content',order:35,title:'爆款展示管理',icon:'gallery-horizontal',
        async mount(content,ctx){
            const {api,ui,signal}=ctx;
            const table=ui.node('div');
            const pager=ui.node('div');
            let rows=[],dragged='';
            async function load(cursor=''){
                const data=await api(root+'?cursor='+encodeURIComponent(cursor));
                if(signal.aborted)return;
                rows=cursor?[...rows,...data.items]:data.items;
                ui.table(table,{rows,columns:[
                    {title:'标题',key:'title'},{title:'作者',key:'author'},{title:'品类',key:'category'},
                    {title:'档位',key:'grade'},{title:'状态',render:item=>ui.badge(item.status)},
                    {title:'应用风格次数',key:'use_style_count'},
                    {title:'操作',render:item=>{
                        const actions=ui.node('div',null,'platform-actions');
                        actions.append(ui.button('编辑',guard(ctx,async()=>{
                            const {entry}=await api(root+'/'+item.id);
                            const values={assessment_id:entry.assessment_id,case_id:entry.case_id,launch_result_id:entry.launch_result_id};
                            if(await edit(ctx,values,entry))await load();
                        })),ui.button('预览',guard(ctx,async()=>{
                            const {entry}=await api(root+'/'+item.id+'/preview');
                            preview(ctx,entry);
                        })));
                        if(item.status==='published')actions.append(ui.button('隐藏',guard(ctx,async()=>{
                            await api(root+'/'+item.id+'/hide',{method:'POST'});await load();
                        })));
                        actions.append(ui.button('删除',guard(ctx,async()=>{
                            if(!await ui.confirm({title:'删除展示条目',body:item.title,danger:true}))return;
                            await api(root+'/'+item.id,{method:'DELETE'});await load();
                        }),'is-danger'));
                        return actions;
                    }},
                ]});
                table.querySelectorAll('tbody tr').forEach((row,index)=>{
                    row.draggable=true;
                    row.ondragstart=event=>{
                        dragged=rows[index].id;
                        event.dataTransfer.setData('text/plain',dragged);
                    };
                    row.ondragover=event=>{if(dragged)event.preventDefault();};
                    row.ondragend=()=>{dragged='';};
                    row.ondrop=guard(ctx,async event=>{
                        event.preventDefault();
                        if(!dragged||dragged===rows[index].id)return;
                        const ordered=rows.map(item=>item.id).filter(id=>id!==dragged);
                        ordered.splice(index,0,dragged);dragged='';
                        await api(root+'/reorder',{method:'POST',body:{ids:ordered}});
                        await load();
                    });
                });
                pager.replaceChildren();ui.more(pager,data.next_cursor,load);
            }
            const add=ui.button('按来源添加',guard(ctx,async()=>{
                const field=ui.input('text','',{required:true,maxLength:80});
                const kind=ui.select([['assessment_id','潜力评估 ID'],['launch_result_id','投放记录 ID'],['case_id','案例 ID']],'assessment_id');
                const box=ui.node('div',null,'platform-actions');box.append(kind,field);
                if(!await ui.confirm({title:'选择爆款来源',body:box}))return;
                if(await edit(ctx,{[kind.value]:field.value.trim()}))await load();
            }),'is-primary');
            content.replaceChildren(add,table,pager);
            await load();
        },
    });
    window.PlatformShowcase={edit};
})();
