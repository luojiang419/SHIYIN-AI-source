(() => {
    let nextId = 0;
    const split = value => Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,，、;；]/) : [];
    function tagsFor(item){
        const classification = item.classification || {};
        return [...new Set([
            ...split(item.tags), ...split(classification.tags),
            ...(classification.flat || []).map(entry => entry.tag),
            ...Object.values(classification.categories || {}).flatMap(split),
        ].map(tag => String(tag || '').trim()).filter(Boolean))];
    }

    function matches(item, query, tag=''){
        const tags = tagsFor(item);
        if(tag && !tags.includes(tag)) return false;
        const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
        if(!words.length) return true;
        const content = [item.id, item.name, item.url, item.kind, item.category, item.source, item.folder, item.group,
            item.canvas_title, item.node_title, item.node_type, item.searchText, item.classification?.summary, ...tags].join(' ').toLocaleLowerCase();
        return words.every(word => content.includes(word));
    }

    function options(select, entries, selected){
        if(selected === undefined) selected = select.value;
        const signature = JSON.stringify(entries);
        if(select.assetOptionSignature !== signature){
            select.replaceChildren(...entries.map(({id,name,count}) => {
                const option = new Option(name, id);
                if(count !== undefined) option.dataset.count = String(count);
                return option;
            }));
            select.assetOptionSignature = signature;
        }
        if([...select.options].some(option => option.value === selected)) select.value = selected;
        else select.selectedIndex = entries.length ? 0 : -1;
        select.disabled = !entries.length;
        return select.value;
    }

    function create({change, reset, placeholder='搜索名称、款式、颜色、材质或英文关键词', chips=true}){
        const id = `asset-filter-fields-${++nextId}`;
        const element = document.createElement('section');
        element.className = 'asset-filters';
        element.setAttribute('aria-label','素材搜索筛选');
        element.innerHTML = `
            <div class="asset-filters-bar">
                <button class="asset-filters-toggle" type="button" aria-expanded="false" aria-controls="${id}">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M7 12h10m-7 6h4"/></svg><span>展开筛选</span>
                    <svg class="asset-filters-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
                </button>
                <label class="asset-filters-search">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/></svg>
                    <input type="search" autocomplete="off" aria-label="搜索素材">
                </label>
                <output class="asset-filters-count" aria-live="polite"></output>
                <button class="asset-filters-reset" type="button">重置</button>
            </div>
            <div class="asset-filters-fields" id="${id}" hidden></div>`;
        const toggle = element.querySelector('button');
        const input = element.querySelector('input');
        const fields = element.querySelector('.asset-filters-fields');
        const count = element.querySelector('output');
        const tag = document.createElement('select');
        const rows = [];
        input.placeholder = placeholder;

        function attach(label, select, showChips){
            const row = document.createElement('div');
            row.className = 'asset-filters-row';
            const caption = document.createElement('span');
            caption.textContent = label;
            select.setAttribute('aria-label', label);
            const group = document.createElement('div');
            group.className = 'asset-filters-chips';
            group.setAttribute('role','group');
            group.setAttribute('aria-label', label);
            row.append(caption,select,group);
            rows.push({row,select,group,showChips,signature:''});
            fields.append(row);
        }

        function setFields(entries){
            fields.replaceChildren();
            rows.length = 0;
            for(const [label,select] of entries) attach(label,select,chips);
            attach('标签',tag,false);
        }

        function syncFields(){
            for(const entry of rows){
                const {row,select,group,showChips} = entry;
                const useChips = showChips && select.options.length > 1 && select.options.length <= 10 && !select.querySelector('optgroup');
                row.classList.toggle('uses-chips',useChips);
                if(!useChips) continue;
                const choices = [...select.options].map(option => [option.value,option.textContent,option.dataset.count,option.disabled]);
                const signature = JSON.stringify(choices);
                if(signature !== entry.signature){
                    entry.signature = signature;
                    group.replaceChildren(...choices.map(([value,label,total,disabled]) => {
                        const button = document.createElement('button');
                        button.type = 'button';
                        button.textContent = label;
                        button.disabled = disabled;
                        if(total !== undefined){
                            const number = document.createElement('small');
                            number.textContent = Number(total).toLocaleString('zh-CN');
                            button.append(number);
                        }
                        button.onclick = () => {
                            select.value = value;
                            select.dispatchEvent(new Event('change',{bubbles:true}));
                        };
                        return button;
                    }));
                }
                [...group.children].forEach((button,index) => button.setAttribute('aria-pressed', String(index === select.selectedIndex)));
            }
        }

        function filter(items){
            const names = [...new Set(items.flatMap(tagsFor))].sort((a,b) => a.localeCompare(b,'zh-CN'));
            options(tag,[{id:'',name:names.length ? '全部标签' : '暂无标签'}, ...names.map(name => ({id:name,name}))]);
            tag.disabled = !names.length;
            syncFields();
            const result = items.filter(item => matches(item,input.value,tag.value));
            count.textContent = `${result.length.toLocaleString('zh-CN')} 项`;
            return result;
        }

        toggle.onclick = () => {
            fields.hidden = !fields.hidden;
            toggle.setAttribute('aria-expanded',String(!fields.hidden));
            toggle.querySelector('span').textContent = fields.hidden ? '展开筛选' : '收起筛选';
        };
        tag.onchange = change;
        input.oninput = event => { if(!event.isComposing) change(); };
        input.oncompositionend = change;
        element.querySelector('.asset-filters-reset').onclick = () => {
            input.value = '';
            tag.value = '';
            (reset || change)();
        };
        setFields([]);
        return {element,input,setFields,filter,syncFields,clearTag:() => {tag.value = '';}, get active(){return Boolean(input.value.trim() || tag.value);}};
    }

    window.AssetFilters = {create,options,matches};
})();
