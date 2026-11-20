(function () {
    'use strict';
    const strengths=[['light','轻'],['standard','标准'],['strong','强']];
    async function api(path){
        const response=await fetch(path,{cache:'no-store'});
        const data=await response.json().catch(()=>({}));
        if(!response.ok)throw Error(typeof data.detail==='string'?data.detail:'无法读取品牌风格');
        return data;
    }
    function photo(ui,url,name){
        const image=ui.node('img');
        image.src=url;image.alt=name;image.loading='lazy';
        return image;
    }
    async function choose(current, onPick) {
        const ui=window.PlatformUI;
        const root=ui.node('div',null,'platform-style-picker');
        const search=ui.input('search','',{placeholder:'搜索风格名称或标签',maxLength:120});
        const category=ui.select([['','所有分类']],'');
        const brand=ui.select([['',ui.t('brand.all')]],'');
        brand.setAttribute('aria-label',ui.t('brand.filter'));
        category.setAttribute('aria-label','风格分类');
        const form=ui.node('form',null,'platform-actions');
        const searchButton=ui.button('查找',()=>{});
        searchButton.type='submit';
        form.append(brand,search,category,searchButton);
        const grid=ui.node('div',null,'platform-style-grid');
        const detail=ui.node('div',null,'platform-style-detail');
        const pager=ui.node('div');
        root.append(form,grid,pager,detail);
        const dialog=ui.drawer({title:'选择品牌风格',content:root});
        let entries=[],serial=0;

        async function open(item){
            const {style}=await api('/api/platform/styles/'+encodeURIComponent(item.id));
            if(!dialog.open)return;
            detail.replaceChildren(ui.node('h3',style.name),ui.node('p',style.analysis.summary));
            const art=style.analysis.artistic;
            const palette=ui.node('div',null,'platform-actions');
            for(const color of art.color.palette){
                const swatch=ui.node('span',color.hex,'platform-style-swatch');
                swatch.style.borderColor=color.hex;
                palette.append(swatch);
            }
            detail.append(palette,ui.node('p',[art.composition.type,art.lighting.type,
                style.analysis.technical.camera.shot,...style.tags].filter(Boolean).join(' · ')));
            const references=ui.node('div',null,'platform-style-grid');
            for(const item of style.references.slice(0,8))references.append(photo(ui,item.url,'风格参考'));
            detail.append(references,ui.button('使用此风格',()=>{
                onPick({template_id:style.id,version:style.version,strength:current?.strength||'standard',
                        style_brand_id:style.style_brand_id,brand_name:style.brand_name,
                        name:style.name,cover_url:style.cover_url});
                dialog.close();
            },'is-primary'));
            detail.scrollIntoView({block:'nearest'});
        }
        async function load(cursor=''){
            const run=++serial;
            const params=new URLSearchParams({q:search.value.trim(),category:category.value,cursor,style_brand_id:brand.value});
            const response=await api('/api/platform/styles?'+params);
            if(run!==serial||!dialog.open)return;
            for(const value of response.items.map(item=>item.category).filter(Boolean)){
                if(![...category.options].some(option=>option.value===value)){
                    const option=ui.node('option',value);option.value=value;category.append(option);
                }
            }
            entries=cursor?[...entries,...response.items]:response.items;
            grid.replaceChildren(...entries.map(item=>{
                const card=ui.button('',()=>void open(item).catch(error=>ui.toast(error.message,{type:'error'})),'platform-style-card');
                if(item.cover_url)card.append(photo(ui,item.cover_url,item.name));
                card.append(ui.node('strong',item.name),ui.node('span',item.brand_name),ui.node('span',item.tags.join(' · ')));
                return card;
            }));
            if(!entries.length)grid.append(ui.node('p','暂无已发布风格','platform-empty'));
            pager.replaceChildren();
            ui.more(pager,response.next_cursor,load);
        }
        const query=()=>void load().catch(error=>ui.toast(error.message,{type:'error'}));
        form.onsubmit=event=>{event.preventDefault();query();};
        category.onchange=query;
        brand.onchange=()=>{category.value='';detail.replaceChildren();query();};
        const {items:brands}=await api('/api/platform/style-brands');
        if(!dialog.open)return;
        for(const item of brands){
            const option=ui.node('option',item.name);option.value=item.id;brand.append(option);
        }
        if(brands.some(item=>item.id===current?.style_brand_id))brand.value=current.style_brand_id;
        await load();
    }
    function mount(element, initial, onChange) {
        if(!element)return;
        void window.StudioRuntime.ready().then(()=>{
            if(!window.StudioRuntime.has('platform.enabled')||!element.isConnected)return;
            const ui=window.PlatformUI;
            let selection=initial||null;
            element.hidden=false;
            function render(){
                const label=ui.node('span','品牌风格','platform-style-label');
                const button=ui.button(selection?.name||'选择风格',()=>void choose(selection,update)
                    .catch(error=>ui.toast(error.message,{type:'error'})));
                element.replaceChildren(label);
                if(selection?.cover_url)element.append(photo(ui,selection.cover_url,selection.name||''));
                element.append(button);
                if(selection){
                    const select=ui.select(strengths,selection.strength);
                    select.setAttribute('aria-label','风格强度');
                    select.onchange=()=>update({...selection,strength:select.value});
                    element.append(select,ui.button('清除',()=>update(null)));
                }
            }
            function update(value){selection=value;onChange(value);render();}
            element.addEventListener('platform-style-selected',event=>update(event.detail));
            render();
        });
    }
    function ref(style){
        return style ? {template_id:style.template_id,version:style.version,strength:style.strength}:null;
    }
    window.PlatformStylePicker={mount,choose,ref};
})();
