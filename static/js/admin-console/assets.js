(function () {
    'use strict';
    const prefix='/api/admin/platform/assets';
    const parseTags=value=>value.split(/[，,]/).map(tag=>tag.trim()).filter(Boolean).slice(0,30);

    window.AdminConsole.register({
        id:'asset-library', group:'content', order:19, title:'素材库', icon:'folder-open',
        mount(content,{ui}) {
            const iframe=ui.node('iframe',null,'console-module-page');
            iframe.title='素材库';
            iframe.src='/static/asset-manager.html';
            content.replaceChildren(iframe);
        },
    });

    window.AdminConsole.register({
        id:'asset-review', group:'content', order:20, title:'素材审核', icon:'images',
        badge:async()=> (await window.AdminConsole.api(prefix+'/pending-count')).count,
        async mount(content,ctx) {
            const {api,ui,route,go,signal,setTabs}=ctx;
            const state=route.query.get('status') ?? 'pending';
            const count=await api(prefix+'/pending-count');
            const categories=(await api(prefix+'/categories')).items;
            if(signal.aborted)return;
            const active=categories.filter(item=>!item.deleted_at);
            const names=new Map(categories.map(item=>[item.id,item.name]));
            const asOptions=active.map(item=>[item.id,item.name]);
            const tabs=[['pending',`待审核 (${count.count})`],['approved','已通过'],['rejected','已驳回'],
                ['','全部'],['categories','分类管理'],['upload','批量上传']];
            setTabs(tabs,state,key=>go('asset-review',{status:key}));

            function guarded(action) {
                return async (...args)=>{
                    try {await action(...args);}
                    catch(error){if(!signal.aborted)ui.toast(error.message,{type:'error'});}
                };
            }
            if(state==='categories'){
                const table=ui.node('div');
                async function categoryEditor(item) {
                    const form=ui.node('div',null,'platform-actions');
                    const name=ui.input('text',item?.name||'',{required:true,maxLength:80});
                    const sort=ui.input('number',item?.sort??0,{min:'0',max:'10000'});
                    form.append(ui.field('分类名称',name),ui.field('排序',sort));
                    if(!await ui.confirm({title:item?'编辑公共分类':'新建公共分类',body:form}))return;
                    await api(item?prefix+'/categories/'+encodeURIComponent(item.id):prefix+'/categories',{
                        method:item?'PATCH':'POST',body:{name:name.value.trim(),sort:Number(sort.value)},
                    });
                    ui.toast('公共分类已保存');
                    await ctx.refresh();
                }
                ui.table(table,{rows:categories,columns:[
                    {title:'名称',key:'name'},{title:'排序',key:'sort'},
                    {title:'状态',render:item=>ui.badge(item.deleted_at?'archived':'approved')},
                    {title:'操作',render:item=>{
                        const row=ui.node('div',null,'platform-actions');
                        if(!item.deleted_at)row.append(ui.button('编辑',guarded(()=>categoryEditor(item))),
                            ui.button('归档',guarded(async()=>{
                                if(!await ui.confirm({title:'归档公共分类',body:item.name,danger:true}))return;
                                await api(prefix+'/categories/'+encodeURIComponent(item.id),{method:'PATCH',body:{archived:true}});
                                await ctx.refresh();
                            }),'is-danger'));
                        return row;
                    }},
                ]});
                content.replaceChildren(ui.button('新建分类',guarded(()=>categoryEditor()),'is-primary'),table);
                return;
            }
            if(state==='upload'){
                const form=ui.node('div',null,'platform-actions');
                const category=ui.select(asOptions,active[0]?.id||'');
                const tags=ui.input('text','',{placeholder:'逗号分隔',maxLength:2400});
                const upload=ui.node('div');
                const feedback=ui.node('div',null,'platform-actions');
                async function send(file,categoryId,progress) {
                    if(!categoryId)throw Error('请先选择公共分类');
                    const data=new FormData();
                    data.append('category_id',categoryId);
                    data.append('tags',tags.value.trim());
                    data.append('files',file);
                    progress(.2);
                    await api(prefix+'/upload',{method:'POST',body:data});
                    progress(1);
                }
                ui.uploader(upload,{onFile:(file,progress)=>send(file,category.value,progress)});
                const folder=ui.input('file');
                folder.setAttribute('webkitdirectory','');
                folder.multiple=true;
                folder.onchange=guarded(async()=>{
                    const files=[...folder.files].filter(file=>file.type.startsWith('image/')).slice(0,200);
                    const ids=new Map(active.map(item=>[item.name,item.id]));
                    let total=0;
                    for(const file of files){
                        const name=file.webkitRelativePath.split('/').slice(1,-1).at(-1);
                        if(name&&!ids.has(name)){
                            const create=await ui.confirm({title:'新建公共分类',body:`按文件夹名称创建「${name}」？`});
                            if(!create){ids.set(name,null);continue;}
                            const value=await api(prefix+'/categories',{method:'POST',body:{name}});
                            ids.set(name,value.category.id);
                        }
                        const id=name?ids.get(name):category.value;
                        if(!id)continue;
                        await send(file,id,()=>{});
                        total++;
                        feedback.textContent=`已上传 ${total} / ${files.length}`;
                    }
                    folder.value='';
                });
                const importButton=ui.button('从个人素材库导入',guarded(async()=>{
                    const data=await api('/api/asset-library');
                    const libraries=data.library.libraries.filter(item=>item.id!=='public');
                    const library=ui.select(libraries.map(item=>[item.id,item.name]),libraries[0]?.id||'');
                    const box=ui.node('div');
                    const checks=ui.node('div',null,'platform-actions');
                    function choices(){
                        const selected=libraries.find(item=>item.id===library.value);
                        checks.replaceChildren(...(selected?.categories||[]).filter(item=>item.type==='image').map(item=>{
                            const check=ui.input('checkbox',item.id);
                            return ui.field(item.name,check);
                        }));
                    }
                    library.onchange=choices;
                    choices();box.append(ui.field('个人素材库',library),checks);
                    if(!await ui.confirm({title:'导入分类到公共素材库',body:box}))return;
                    const ids=[...checks.querySelectorAll('input:checked')].map(item=>item.value);
                    if(!ids.length)throw Error('请至少选择一个分类');
                    const {job_id}=await api(prefix+'/import-personal',{method:'POST',body:{library_id:library.value,category_ids:ids}});
                    await ui.jobProgress(feedback,job_id,{signal});
                }));
                form.append(ui.field('公共分类',category),ui.field('标签',tags),importButton);
                content.replaceChildren(form,upload,ui.field('按子文件夹上传',folder),feedback);
                return;
            }

            const selected=new Set(), entries=[];
            const grid=ui.node('div',null,'asset-review-grid');
            const toolbar=ui.node('div',null,'console-toolbar');
            const pager=ui.node('div');
            const category=ui.select([['','全部分类'],...asOptions],route.query.get('category')||'');
            let anchor=-1;
            category.onchange=()=>go('asset-review',{status:state,category:category.value});
            async function decision(action, ids, changeCategory=false) {
                if(!ids.length)throw Error('请先选择素材');
                const form=ui.node('div',null,'platform-actions');
                const note=ui.input('text','',{maxLength:500,required:action==='reject',placeholder:'审核说明'});
                const target=ui.select(asOptions,active[0]?.id||'');
                if(action==='reject') {
                    const common=ui.select([['','选择常用理由'],['图片重复','图片重复'],['图片不清晰','图片不清晰'],['与分类不符','与分类不符']],'');
                    common.onchange=()=>{if(common.value)note.value=common.value;};
                    form.append(common);
                }
                if(changeCategory)form.append(ui.field('新分类',target));
                form.append(ui.field(action==='reject'?'驳回理由':'审核说明',note));
                if(!await ui.confirm({title:action==='reject'?'驳回素材':'通过素材',body:form,danger:action==='reject'}))return;
                await api(prefix+'/review',{method:'POST',body:{
                    ids, action, note:note.value.trim(), ...(changeCategory?{category_id:target.value}:{}),
                }});
                ui.toast('审核已提交');
                await ctx.refresh();
            }
            function showLarge(index) {
                const body=ui.node('div');
                const image=ui.node('img',null,'asset-review-large');
                const title=ui.node('p');
                const dialog=ui.drawer({title:'素材预览',content:body});
                function draw(){
                    const value=entries[index];
                    image.src=value.url;image.alt=value.name;
                    title.textContent=`${value.name} · ${value.owner_name} · ${names.get(value.category_id)||''}`;
                }
                body.append(image,title);
                draw();
                dialog.onkeydown=event=>{
                    if(event.key==='ArrowRight'||event.key==='ArrowLeft'){
                        event.preventDefault();
                        index=(index+(event.key==='ArrowRight'?1:-1)+entries.length)%entries.length;
                        draw();
                    }
                    if(entries[index].review_status==='pending' && /^[ar]$/i.test(event.key)){
                        const id=entries[index].id;
                        dialog.close();
                        void guarded(decision)(event.key.toLowerCase()==='a'?'approve':'reject',[id]);
                    }
                };
            }
            function render() {
                grid.replaceChildren();
                entries.forEach((item,index)=>{
                    const card=ui.node('article',null,'asset-review-card');
                    const check=ui.input('checkbox','',{checked:selected.has(item.id)});
                    check.setAttribute('aria-label',`选择 ${item.name}`);
                    check.onclick=event=>{
                        if(event.shiftKey&&anchor>=0) {
                            for(const value of entries.slice(Math.min(anchor,index),Math.max(anchor,index)+1)){
                                if(check.checked)selected.add(value.id);else selected.delete(value.id);
                            }
                        } else if(check.checked)selected.add(item.id);
                        else selected.delete(item.id);
                        anchor=index;
                        render();
                    };
                    const image=ui.node('img');
                    image.src=item.thumbnail_url;image.alt=item.name;image.loading='lazy';
                    const preview=ui.node('button');
                    preview.type='button';preview.className='platform-button';preview.onclick=()=>showLarge(index);
                    preview.append(image);
                    card.append(preview,check,ui.node('strong',item.name),ui.badge(item.review_status),
                                ui.node('span',`${item.owner_name} · ${names.get(item.category_id)||''}`),
                                ui.node('span',ui.formatDate(item.created_at)));
                    if(item.submit_note)card.append(ui.node('span',item.submit_note));
                    if(item.review_note)card.append(ui.node('span',item.review_note));
                    if(item.similar?.length){
                        const warning=ui.node('span','疑似重复');
                        const comparison=ui.node('div',null,'console-resource-grid');
                        for(const match of item.similar){
                            const thumb=ui.node('img');
                            thumb.src=match.thumbnail_url;thumb.alt=match.name;thumb.loading='lazy';
                            comparison.append(thumb);
                        }
                        card.append(warning,comparison);
                    }
                    grid.append(card);
                });
                if(!entries.length)grid.append(ui.node('p','没有符合条件的素材','platform-empty'));
            }
            async function load(cursor=''){
                const query=new URLSearchParams({status:state,category:category.value,cursor});
                const data=await api(prefix+'/review?'+query);
                if(signal.aborted)return;
                entries.push(...data.items);
                render();
                pager.replaceChildren();
                ui.more(pager,data.next_cursor,load);
            }
            toolbar.append(category,ui.button('全选当前列表',()=>{entries.forEach(item=>selected.add(item.id));render();}),
                ui.button('清空选择',()=>{selected.clear();render();}));
            if(state==='pending')toolbar.append(ui.button('通过',guarded(()=>decision('approve',[...selected])),'is-primary'),
                ui.button('通过并改分类',guarded(()=>decision('approve',[...selected],true))),
                ui.button('驳回',guarded(()=>decision('reject',[...selected])),'is-danger'));
            toolbar.append(ui.button('打标签',guarded(async()=>{
                if(!selected.size)throw Error('请先选择素材');
                const tags=ui.input('text','',{placeholder:'逗号分隔',maxLength:2400});
                if(!await ui.confirm({title:'设置素材标签',body:ui.field('标签',tags)}))return;
                await api(prefix+'/items',{method:'PATCH',body:{ids:[...selected],tags:parseTags(tags.value)}});
                await ctx.refresh();
            })));
            content.replaceChildren(toolbar,grid,pager);
            await load();
        },
    });
})();
