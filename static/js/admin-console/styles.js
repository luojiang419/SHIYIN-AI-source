(function () {
    'use strict';
    const endpoint='/api/admin/platform/styles';
    const parseTags=value=>value.split(/[，,]/).map(item=>item.trim()).filter(Boolean).slice(0,40);
    function textarea(ui,value,rows){
        const input=ui.node('textarea',null,'platform-input');
        input.value=value||'';input.rows=rows;
        return input;
    }
    function photo(ui,item){
        const img=ui.node('img');
        img.src=item.url;
        img.alt='风格参考图';
        img.loading='lazy';
        return img;
    }
    window.AdminConsole.register({
        id:'brand-styles',group:'content',title:'品牌风格库',icon:'palette',order:24,
        async mount(content,ctx) {
            const {ui,api,route,go,signal,setTabs,setHeaderActions}=ctx;
            function guard(action){
                return async (...args)=>{
                    try{await action(...args);}
                    catch(error){if(!signal.aborted)ui.toast(error.message,{type:'error'});}
                };
            }
            const status=route.query.get('status')||'';
            const brandId=route.query.get('brand')||'';
            const {items:brands}=await api(endpoint+'/brands');
            if(signal.aborted)return;
            const selectedBrand=brands.find(brand=>brand.id===brandId);
            if(brandId&&!selectedBrand)throw Error(ui.t('brand.notFound'));
            const navigate=values=>go('brand-styles',{...(brandId?{brand:brandId}:{}),...values});
            setTabs([['','全部'],['draft','草稿'],['published','已发布'],['archived','已归档']],status,
                value=>navigate({status:value}));
            const controls=ui.node('div',null,'platform-actions');
            const table=ui.node('div');
            const feedback=ui.node('div',null,'platform-actions');
            const editId=route.query.get('style');
            const task=route.query.get('job');
            async function editBrand(brand=null){
                const form=ui.node('div',null,'console-brand-form');
                const name=ui.input('text',brand?.name||'',{required:true,maxLength:80,placeholder:ui.t('brand.namePlaceholder')});
                name.oninput=()=>name.setCustomValidity('');
                const description=textarea(ui,brand?.description||'',3);
                description.maxLength=1000;description.placeholder=ui.t('brand.descriptionPlaceholder');
                form.append(ui.field(ui.t('brand.name'),name),ui.field(ui.t('brand.description'),description));
                const profile={};
                for(const [key,label,max] of [['copy_rules','文案规则',4000],['tone','品牌调性',2000],['story','品牌故事',8000],['visual_direction','图片风格与视觉禁忌',4000]]){
                    const field=textarea(ui,brand?.[key],2);
                    field.maxLength=max;
                    profile[key]=field;
                    form.append(ui.field(label,field));
                }
                if(!await ui.confirm({title:ui.t(brand?'brand.edit':'brand.add'),body:form,
                    confirmText:ui.t(brand?'brand.save':'brand.create'),validate:()=>{
                        if(name.value.trim())return true;
                        name.setCustomValidity(ui.t('brand.nameRequired'));name.reportValidity();return false;
                    }}))return;
                const {brand:saved}=await api(endpoint+'/brands'+(brand?'/'+encodeURIComponent(brand.id):''),{
                    method:brand?'PUT':'POST',body:{name:name.value.trim(),description:description.value.trim(),...Object.fromEntries(Object.entries(profile).map(([key,input])=>[key,input.value.trim()]))},
                });
                ui.toast(ui.t(brand?'brand.saved':'brand.created'));
                go('brand-styles',{brand:saved.id});
            }
            if(!editId&&!task)setHeaderActions(ui.button(ui.t('brand.add'),guard(()=>editBrand()),'is-primary'));
            const brandGrid=ui.node('div',null,'console-brands-grid');
            const allCount=brands.reduce((total,brand)=>total+brand.style_count,0);
            for(const brand of [{id:'',name:ui.t('brand.all'),description:ui.t('brand.allDescription'),style_count:allCount},...brands]){
                const card=ui.button('',()=>go('brand-styles',{...(brand.id?{brand:brand.id}:{}),...(status?{status}:{})}),'console-brand-card');
                card.setAttribute('aria-pressed',String(brand.id===brandId));
                card.append(ui.node('strong',brand.name),ui.node('span',brand.description||ui.t('brand.noDescription')),
                            ui.node('small',ui.t('brand.styleCount',{count:brand.style_count})));
                brandGrid.append(card);
            }
            content.replaceChildren(brandGrid,controls,feedback,table);
            async function processJob(jobId){
                const job=await ui.jobProgress(feedback,jobId,{signal});
                if(job?.status==='succeeded'&&job.result?.template_id)navigate({style:job.result.template_id});
                else if(job?.status==='failed')ui.toast(job.error||'解析失败',{type:'error'});
            }
            async function pushSource(){
                const form=ui.node('div',null,'console-source-body');
                const layout=ui.node('div',null,'console-source-layout');
                const textFields=ui.node('div',null,'console-source-fields');
                const title=ui.input('text','',{required:true,maxLength:80,placeholder:ui.t('styleSource.namePlaceholder')});
                const sourceBrand=ui.select(brands.map(brand=>[brand.id,brand.name]),brandId||'default');
                const prompt=textarea(ui,'',5);
                prompt.maxLength=20000;
                prompt.placeholder=ui.t('styleSource.promptPlaceholder');
                const note=ui.input('text','',{maxLength:1000,placeholder:ui.t('styleSource.notePlaceholder')});
                const files=ui.input('file');
                files.accept='image/*';files.multiple=true;
                files.dataset.maxFiles='12';
                const warning=ui.node('p',null,'console-source-error');
                warning.setAttribute('role','alert');warning.hidden=true;
                const clearWarning=()=>{warning.hidden=true;title.setCustomValidity('');};
                title.addEventListener('input',clearWarning);
                prompt.addEventListener('input',clearWarning);
                files.addEventListener('change',clearWarning);
                textFields.append(ui.field(ui.t('brand.belongsTo'),sourceBrand),ui.field(ui.t('styleSource.name'),title),ui.field(ui.t('styleSource.prompt'),prompt),
                                  ui.field(ui.t('styleSource.note'),note));
                layout.append(ui.field(ui.t('styleSource.images'),files),textFields);
                form.append(ui.node('p',ui.t('styleSource.intro'),'console-source-intro'),layout,warning);
                if(!await ui.confirm({title:ui.t('styleSource.title'),body:form,className:'console-source-dialog',
                    confirmText:ui.t('styleSource.submit'),validate:()=>{
                        if(!title.value.trim()){
                            title.setCustomValidity(ui.t('styleSource.nameRequired'));title.reportValidity();return false;
                        }
                        if(!files.files.length&&!prompt.value.trim()){
                            warning.textContent=ui.t('styleSource.contentRequired');warning.hidden=false;prompt.focus();return false;
                        }
                        return true;
                    }}))return;
                const data=new FormData();
                data.append('title',title.value.trim());data.append('prompt',prompt.value.trim());data.append('note',note.value.trim());
                data.append('style_brand_id',sourceBrand.value);
                for(const file of files.files)data.append('files',file);
                const {source}=await api(endpoint+'/sources',{method:'POST',body:data});
                const {job_id}=await api(endpoint+'/sources/'+source.id+'/analyze',{method:'POST',body:{}});
                go('brand-styles',{brand:sourceBrand.value,job:job_id});
            }
            async function editor(id) {
                const url=endpoint+'/templates/'+encodeURIComponent(id);
                const {template}=await api(url);
                const draft=template.draft;
                const form=ui.node('div',null,'console-form');
                const name=ui.input('text',draft.name,{required:true,maxLength:80});
                const brandName=ui.input('text',template.brand_name,{readOnly:true});
                const category=ui.input('text',draft.category,{maxLength:80});
                const tags=ui.input('text',draft.tags.join('，'));
                const disclose=ui.input('checkbox','',{checked:draft.disclose_prompt});
                const positive=textarea(ui,draft.compiled.positive,6);
                const negative=textarea(ui,draft.compiled.negative,3);
                const analysis=textarea(ui,JSON.stringify(draft.analysis,null,2),12);
                analysis.classList.add('console-summary');
                let cover=draft.cover;
                const samples=ui.node('div',null,'platform-style-grid');
                const result=ui.node('div');
                function body(){
                    return {
                        ...draft,name:name.value.trim(),category:category.value.trim(),tags:parseTags(tags.value),
                        disclose_prompt:disclose.checked,cover,analysis:JSON.parse(analysis.value),
                        compiled:{...draft.compiled,positive:positive.value.trim(),negative:negative.value.trim()},
                    };
                }
                async function save(){
                    await api(url,{method:'PUT',body:body()});
                    ui.toast('风格草稿已保存');
                }
                const actions=ui.node('div',null,'platform-actions');
                const publish=ui.button('发布新版本',guard(async()=>{
                    const note=ui.input('text','',{maxLength:500,placeholder:'选填'});
                    if(!await ui.confirm({title:'发布品牌风格',body:ui.field('版本说明',note)}))return;
                    await save();
                    const {style}=await api(url+'/publish',{method:'POST',body:{change_note:note.value}});
                    ui.toast(`已发布版本 ${style.version}`);
                }),'is-primary');
                const trial=ui.button('试生成',guard(async()=>{
                    const options=ui.node('div',null,'platform-actions');
                    const prompt=ui.input('text','',{placeholder:'输入样张主题'});
                    const provider=ui.input('text','',{placeholder:'留空使用默认平台'});
                    const model=ui.input('text','',{placeholder:'留空使用默认模型'});
                    const count=ui.input('number','2',{min:'1',max:'4'});
                    options.append(ui.field('样张主题',prompt),ui.field('平台 ID',provider),ui.field('模型',model),ui.field('数量',count));
                    if(!await ui.confirm({title:'试生成样张',body:options}))return;
                    await save();
                    const {items}=await api(url+'/trial-generate',{method:'POST',body:{
                        prompt:prompt.value,provider_id:provider.value,model:model.value,count:Number(count.value),
                    }});
                    samples.replaceChildren(...items.map(item=>{
                        const card=ui.node('div');
                        card.append(photo(ui,item),ui.button('设为封面',()=>{
                            cover={sha:item.sha,ext:item.ext};
                            result.textContent='已选择样张作为封面，保存或发布后生效。';
                        }),ui.button('用于风格参考',()=>{
                            const images=draft.compiled.reference_images;
                            if(images.some(image=>image.sha===item.sha))return;
                            if(images.length>=12){ui.toast('最多保留 12 张风格参考图',{type:'error'});return;}
                            images.push({sha:item.sha,ext:item.ext,role:'style',usage:'color_light'});
                            result.textContent='已加入风格参考图。';
                        }));
                        return card;
                    }));
                }));
                const history=ui.button('版本记录',guard(async()=>{
                    const {items}=await api(url+'/versions');
                    const view=ui.node('div');
                    ui.table(view,{rows:items,columns:[
                        {title:'版本',key:'version'},{title:'解析模型',key:'model'},
                        {title:'发布时间',render:item=>ui.formatDate(item.published_at)},{title:'修改说明',key:'change_note'},
                    ]});
                    ui.drawer({title:'风格版本记录',content:view});
                }));
                actions.append(ui.button('保存草稿',guard(save)),publish,trial,history,
                    ui.button('追加风格样本',guard(async()=>{
                        const input=ui.input('file');input.multiple=true;input.accept='image/*';
                        if(!await ui.confirm({title:'追加样本并重新解析',body:ui.field('每批 1–12 张，累计最多 120 张',input),validate:()=>input.files.length>0&&input.files.length<=12}))return;
                        await save();
                        const data=new FormData();for(const file of input.files)data.append('files',file);
                        const {job_id}=await api(url+'/samples',{method:'POST',body:data});
                        navigate({job:job_id});
                    })),
                    ui.button('归档',guard(async()=>{
                        if(!await ui.confirm({title:'归档风格',body:name.value,danger:true}))return;
                        await api(url+'/archive',{method:'POST'});
                        go('brand-styles',{brand:template.style_brand_id,status:'archived'});
                    }),'is-danger'));
                form.append(ui.field(ui.t('brand.belongsTo'),brandName),ui.field('名称',name),ui.field('分类',category),ui.field('标签',tags),
                            ui.field('对用户公开提示词',disclose),ui.field('正面风格提示词',positive),
                            ui.field('负面提示词',negative),ui.field('多维解析 JSON',analysis),actions);
                content.replaceChildren(ui.button('返回风格库',()=>go('brand-styles',{brand:template.style_brand_id})),form,samples,result);
            }
            if(editId){await editor(editId);return;}
            controls.append(ui.button('提交风格来源',guard(pushSource),'is-primary'));
            if(selectedBrand)controls.append(ui.button(ui.t('brand.edit'),guard(()=>editBrand(selectedBrand))));
            if(task){await processJob(task);return;}
            const {items}=await api(endpoint+'/templates?'+new URLSearchParams({status,style_brand_id:brandId}));
            if(signal.aborted)return;
            ui.table(table,{rows:items,empty:ui.t(brandId?'brand.emptyBrand':'brand.emptyLibrary'),columns:[
                {title:ui.t('brand.belongsTo'),key:'brand_name'},{title:'名称',key:'name'},{title:'状态',render:item=>ui.badge(item.status)},
                {title:'当前版本',key:'current_version'},{title:'使用次数',key:'use_count'},
                {title:'最近更新',render:item=>ui.formatDate(item.updated_at)},
                {title:'操作',render:item=>ui.button('编辑',()=>go('brand-styles',{brand:item.style_brand_id,style:item.id}))},
            ]});
        },
    });
})();
