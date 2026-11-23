(function () {
    'use strict';
    const endpoint='/api/platform/showcase';
    const ui=window.PlatformUI;
    let items=[];
    let serial=0;
    async function api(path,method='GET'){
        const response=await fetch(path,{method,cache:'no-store'});
        const data=await response.json().catch(()=>({}));
        if(!response.ok)throw Error(typeof data.detail==='string'?data.detail:'爆款展示请求失败');
        return data;
    }
    function description(values){
        const list=ui.node('dl');
        for(const [key,value] of Object.entries(values||{})){
            if(value===null||value===''||value===undefined)continue;
            const row=ui.node('div');
            row.append(ui.node('dt',key),ui.node('dd',Array.isArray(value)?value.join(' · '):String(value)));
            list.append(row);
        }
        return list;
    }
    function image(url,title){
        const element=ui.node('img');element.src=url;element.alt=title;element.loading='lazy';return element;
    }
    function download(item,url){
        const naming=window.ShiyinResourceNaming;
        const filename=naming? naming.build({title:item.title,ext:naming.extensionOf(url)}):'SHIYIN';
        const link=ui.node('a');
        link.href='/api/download-output?'+new URLSearchParams({url,name:filename});
        link.download=filename;link.click();
    }
    async function view(index){
        const dialog=ui.node('dialog',null,'output-lightbox showcase-preview');
        dialog.dataset.previewMode='detailed';
        const shell=ui.node('div',null,'output-lightbox-shell');
        const media=ui.node('div',null,'output-preview');
        const pic=ui.node('img');
        media.append(pic);
        const side=ui.node('aside',null,'output-prompt-panel');
        const heading=ui.node('h2');
        const author=ui.node('small');
        const header=ui.node('header',null,'fullscreen-detail-head');
        const title=ui.node('div');title.append(heading,author);
        header.append(title,ui.button('关闭',()=>dialog.close()));
        const nav=ui.node('nav',null,'platform-actions');
        const body=ui.node('div',null,'fullscreen-detail-content showcase-details');
        const footer=ui.node('footer',null,'platform-actions');
        side.append(header,nav,body,footer);
        shell.append(media,side);dialog.append(shell);document.body.append(dialog);
        dialog.addEventListener('close',()=>dialog.remove(),{once:true});
        dialog.setAttribute('aria-label','爆款作品详情');
        dialog.showModal();
        const zoom=window.StudioImagePreview?.attach?.(media,{img:pic,maxZoom:8});
        let active='data',entry,requestSerial=0;
        function changeTab(key){
            active=key;
            if(!entry)return;
            nav.replaceChildren(...[['data','数据'],['analysis','解析'],['style','风格'],['info','作品信息']].map(([id,label])=>
                ui.button(label,()=>changeTab(id),id===active?'is-primary':'')));
            body.replaceChildren();
            if(key==='data'){
                body.append(description({'投放渠道':entry.channel,'开始日期':entry.period_start,'结束日期':entry.period_end,
                                         '销量指数':entry.sales_index,...entry.metrics_public,...entry.metrics_absolute}));
                const audience=entry.audience;
                if(audience){
                    for(const [field,caption] of [['gender_share','性别占比'],['age_share','年龄分布'],['city_share','城市等级']]){
                        const points=Object.entries(audience[field]||{});
                        if(!points.length)continue;
                        const chart=ui.node('div');
                        body.append(ui.node('h3',caption),chart);
                        if(field==='gender_share')window.PlatformCharts.donut(chart,points.map(p=>p[0]),points.map(p=>p[1]));
                        else window.PlatformCharts.bar(chart,points.map(p=>p[0]),[{name:caption,values:points.map(p=>p[1])}]);
                    }
                }
                if(entry.consumer)body.append(description({'客单价区间':entry.consumer.order_value_range,'动机':entry.consumer.motives}));
                return;
            }
            if(key==='analysis'){
                if(!entry.assessment){body.append(ui.node('p','未公开评估解析'));return;}
                body.append(ui.node('p',entry.assessment.notice),ui.node('h3',`${entry.assessment.grade} · ${entry.assessment.overall}`));
                const chart=ui.node('div');
                const dims=Object.entries(entry.assessment.dimensions||{});
                if(dims.length)window.PlatformCharts.radar(chart,dims.map(([id,d])=>d.name||id),[
                    {name:'维度分',values:dims.map(([,d])=>d.score)},
                ]);
                body.append(chart);
                for(const [id,dim] of dims){
                    const detail=ui.node('details');
                    detail.append(ui.node('summary',dim.name||id),ui.node('p',dim.evidence));
                    body.append(detail);
                }
                return;
            }
            if(key==='style'){
                if(!entry.style){body.append(ui.node('p','未公开风格'));return;}
                body.append(ui.node('h3',entry.style.name));
                if(entry.style.cover_url)body.append(image(entry.style.cover_url,entry.style.name));
                body.append(ui.button('应用此风格',async()=>{
                    try{
                        const {style}=await api(endpoint+'/'+entry.id+'/use-style','POST');
                        if(window.parent!==window)window.parent.postMessage({type:'studio-apply-style',style},location.origin);
                        else {sessionStorage.setItem('platform.pending_style',JSON.stringify(style));location.href='/';}
                        dialog.close();
                    }catch(error){ui.toast(error.message,{type:'error'});}
                },'is-primary'));
                return;
            }
            const settings=entry.generation;
            body.append(description({'作者':entry.author,'发布日期':ui.formatDate(entry.created_at),'模型':settings?.model,
                                     '尺寸':settings?.size,'质量':settings?.quality,'参考图数量':settings?.reference_count}));
            if(!settings){body.append(ui.node('p','作者提示词未公开'));return;}
            const prompt=settings.effective_prompt||settings.prompt;
            if(prompt){
                body.append(ui.node('h3','生成提示词'),ui.node('pre',prompt),ui.button('复制提示词',async()=>{
                    await navigator.clipboard.writeText(prompt);
                    ui.toast('提示词已复制');
                }));
                if(settings.prompt&&settings.prompt!==prompt)body.append(ui.node('h3','原始提示词'),ui.node('pre',settings.prompt));
            } else body.append(ui.node('p','作品没有可展示的提示词记录'));
        }
        async function draw(){
            const request=++requestSerial;
            const result=await api(endpoint+'/'+items[index].id);
            if(request!==requestSerial||!dialog.open)return;
            entry=result.entry;
            heading.textContent=entry.title;
            author.textContent=[entry.author,entry.category].filter(Boolean).join(' · ');
            pic.src=entry.media[0].url;pic.alt=entry.title;
            zoom?.reset?.();
            footer.replaceChildren(ui.button('下载图片',()=>download(entry,entry.media[0].url)));
            changeTab(active);
        }
        dialog.onkeydown=event=>{
            if(!['ArrowLeft','ArrowRight'].includes(event.key))return;
            event.preventDefault();
            index=(index+(event.key==='ArrowRight'?1:-1)+items.length)%items.length;
            void draw().catch(error=>ui.toast(error.message,{type:'error'}));
        };
        try{await draw();}catch(error){dialog.close();throw error;}
    }
    document.addEventListener('DOMContentLoaded',async()=>{
        await window.StudioRuntime.ready();
        if(!window.StudioRuntime.has('platform.showcase'))return;
        const filter=document.getElementById('showcase-filter'),grid=document.getElementById('showcase-grid');
        const more=document.getElementById('showcase-more');
        const [catalog,styles]=await Promise.all([api('/api/platform/assessment-context/defaults'),api('/api/platform/styles')]);
        const select=(values,placeholder)=>ui.select([['',placeholder],...values.map(value=>[value,value])],'');
        const category=select(catalog.category,'全部品类'),channel=select(catalog.channel,'全部渠道');
        const grade=select(['S','A','B','C'],'全部等级');
        const style=ui.select([['','全部风格'],...styles.items.map(item=>[item.id,item.name])],'');
        const sort=ui.select([['latest','最新'],['sales','销量指数'],['score','潜力分']],'latest');
        const search=ui.input('search','',{placeholder:'标题、标签或作者',maxLength:120});
        const submit=ui.button('筛选',()=>{},'is-primary');submit.type='submit';
        filter.append(category,channel,style,grade,sort,search,submit);
        async function load(cursor=''){
            const request=++serial;
            const params=new URLSearchParams({category:category.value,channel:channel.value,grade:grade.value,
                                             style:style.value,sort:sort.value,q:search.value.trim(),cursor});
            const response=await api(endpoint+'?'+params);
            if(request!==serial)return;
            items=cursor?[...items,...response.items]:response.items;
            grid.replaceChildren(...items.map((item,index)=>{
                const card=ui.node('button',null,'showcase-card');
                card.type='button';card.title=item.highlight||item.title;
                card.onclick=()=>void view(index).catch(error=>ui.toast(error.message,{type:'error'}));
                card.append(image(item.media[0].url+'?w=400',item.title));
                if(item.grade)card.append(ui.badge(`${item.grade} ${item.score}`));
                if(item.pinned)card.append(ui.node('span','置顶','showcase-pin'));
                const body=ui.node('div',null,'showcase-card-body');
                body.append(ui.node('strong',item.title));
                if(item.author){
                    const name=ui.node('span',null,'showcase-author');
                    name.append(ui.node('span',Array.from(item.author)[0],'showcase-avatar'),ui.node('span',item.author));
                    body.append(name);
                }
                body.append(ui.node('span',[item.category,item.sales_index!=null?`销量指数 ${item.sales_index}`:null].filter(Boolean).join(' · ')));
                card.append(body);return card;
            }));
            if(!items.length)grid.append(ui.node('p','暂无爆款作品','platform-empty'));
            more.replaceChildren();ui.more(more,response.next_cursor,load);
        }
        filter.onsubmit=event=>{event.preventDefault();void load().catch(error=>ui.toast(error.message,{type:'error'}));};
        await load().catch(error=>ui.toast(error.message,{type:'error'}));
    },{once:true});
})();
