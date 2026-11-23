(function(){
    'use strict';
    const navigation = document.getElementById('settingsNavigation');
    const search = document.getElementById('settingsSearch');
    const container = document.getElementById('settingsCards');
    if(!navigation || !search || !container) return;
    const categories = {
        common:['常用设置','把最常调整的设置放在手边。'],
        general:['通用设置','控制窗口关闭后的运行方式。'],
        canvas:['画布与生成','调整生成偏好和节点整理效果。'],
        save:['保存与下载','分别管理生成输出、批量换款与快捷下载。'],
        models:['模型与组件','选择深度处理方式，管理外部视频增强组件。'],
        keys:['快捷键','搜索快捷操作，点击按键区域录入组合键；同一使用场景内检查冲突。'],
        updates:['更新与网络','管理更新策略、网络连接与组件下载源。'],
        storage:['存储维护','查看媒体占用，先预览再清理内部孤立文件。'],
    };
    const cards = [...container.querySelectorAll('.app-settings-card')];
    const indexes = new Map(cards.map(card => [card,card.textContent + ' ' + card.dataset.keywords]));
    const shortcutCard = cards.find(card => card.dataset.category === 'keys');
    const title = document.getElementById('settingsCategoryTitle');
    const description = document.getElementById('settingsCategoryDescription');
    const summary = document.getElementById('settingsSearchSummary');
    const clear = document.getElementById('clearSettingsSearch');
    const commonLinks = document.getElementById('settingsCommonLinks');
    const updateButton = document.getElementById('checkDesktopUpdate');
    let category = 'common', composing = false;
    const query = () => search.value.trim().toLocaleLowerCase();
    const shortcutAPI = () => window.AppSettingsShortcuts;
    const checkpoint = () => window.StudioPageState?.session('app-settings')?.checkpoint();

    cards.forEach(card => {
        const breadcrumb = document.createElement('div');
        breadcrumb.className = 'app-settings-card-location';
        breadcrumb.hidden = true;
        const path = document.createElement('span');
        path.textContent = categories[card.dataset.category][0];
        const locate = document.createElement('button');
        locate.type = 'button';
        locate.textContent = '前往所属分类 ↗';
        locate.addEventListener('click', () => {
            const previousQuery = search.value;
            navigate(card.dataset.category);
            if(card === shortcutCard && previousQuery) shortcutAPI()?.search(previousQuery);
            if(card.querySelector('#topazDetails')) document.getElementById('topazDetails').open = true;
            card.scrollIntoView({block:'nearest'});
            const heading = card.querySelector('h2');
            heading?.setAttribute('tabindex','-1');
            heading?.focus({preventScroll:true});
        });
        breadcrumb.append(path,locate);
        card.prepend(breadcrumb);
    });

    function matches(card,term){
        if(card === shortcutCard) return shortcutAPI()?.matchCount(term) > 0;
        const values = [...card.querySelectorAll('input:not([type="radio"]):not([type="checkbox"]),select')].map(input => {
            return input.tagName === 'SELECT' ? input.selectedOptions[0]?.textContent || '' : input.value;
        }).join(' ');
        return `${indexes.get(card)} ${categories[card.dataset.category][0]} ${values}`.toLocaleLowerCase().includes(term);
    }

    function highlight(card,term){
        // 只改文本节点，保留输入控件、状态元素和现有事件监听。
        const parents = new Set();
        card.querySelectorAll('mark[data-settings-match]').forEach(mark => {
            parents.add(mark.parentNode);
            mark.replaceWith(document.createTextNode(mark.textContent));
        });
        parents.forEach(parent => parent.normalize());
        if(!term || card === shortcutCard) return;
        const labels = card.querySelectorAll('h2,label,.app-settings-note');
        labels.forEach(label => {
            const walker = document.createTreeWalker(label,NodeFilter.SHOW_TEXT,{
                acceptNode:node => node.parentElement.closest('button,input,select,textarea,mark') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
            });
            const nodes = []; while(walker.nextNode()) nodes.push(walker.currentNode);
            nodes.forEach(node => {
                const text = node.textContent, lower = text.toLocaleLowerCase();
                if(!lower.includes(term)) return;
                const fragment = document.createDocumentFragment();
                let start = 0, match = lower.indexOf(term);
                while(match !== -1){
                    fragment.append(document.createTextNode(text.slice(start,match)));
                    const mark = document.createElement('mark');
                    mark.dataset.settingsMatch = '1';
                    mark.textContent = text.slice(match,match + term.length);
                    fragment.append(mark);
                    start = match + term.length;
                    match = lower.indexOf(term,start);
                }
                fragment.append(document.createTextNode(text.slice(start)));
                node.replaceWith(fragment);
            });
        });
    }

    function refresh(){
        const term = query(), searching = Boolean(term);
        shortcutAPI()?.setGlobalQuery(term);
        let resultCount = 0;
        const ordered = !searching && category === 'common'
            ? [...cards].sort((a,b) => Number(a.dataset.common || 99) - Number(b.dataset.common || 99)) : cards;
        ordered.forEach(card => {
            const show = searching ? matches(card,term) : category === 'common' ? Boolean(card.dataset.common) : card.dataset.category === category;
            card.hidden = !show;
            card.querySelector('.app-settings-card-location').hidden = !searching;
            if(show){
                resultCount += card === shortcutCard ? shortcutAPI()?.matchCount(term) || 0 : 1;
                if(searching && card.querySelector('#topazDetails')) document.getElementById('topazDetails').open = true;
            }
            highlight(card,show && searching ? term : '');
            container.append(card);
        });
        navigation.querySelectorAll('[data-settings-category]').forEach(button => {
            if(!searching && button.dataset.settingsCategory === category) button.setAttribute('aria-current','page');
            else button.removeAttribute('aria-current');
            const counter = button.querySelector('small');
            if(counter){
                const id = button.dataset.settingsCategory;
                counter.textContent = id === 'keys' ? String(shortcutAPI()?.matchCount(searching ? term : '') || 0)
                    : String(cards.filter(card => card.dataset.category === id && (!searching || matches(card,term))).length);
            }
        });
        title.textContent = searching ? '搜索结果' : categories[category][0];
        description.textContent = searching ? '搜索全部分类 · 可直接修改，也可前往所属分类' : categories[category][1];
        document.querySelector('.app-settings-content').dataset.view = searching ? 'search' : category;
        clear.hidden = !search.value;
        summary.hidden = !searching;
        summary.textContent = `找到 ${resultCount} 项设置或快捷操作`;
        commonLinks.hidden = searching || category !== 'common';
        document.getElementById('settingsEmpty').hidden = !searching || resultCount > 0;
        updateButton.hidden = searching ? !cards.some(card => !card.hidden && card.getAttribute('aria-labelledby') === 'updateSettingsTitle') : category !== 'updates';
        syncConditionalFields();
    }

    function syncConditionalFields(){
        // 搜索代理或地址时允许看见尚未启用的字段，但不改变真实配置。
        const searching = Boolean(query());
        const proxy = document.getElementById('updateManualProxy');
        const lan = document.getElementById('updateLanUrl');
        proxy.closest('label').hidden = !searching && document.getElementById('updateNetworkMode').value !== 'manualProxy';
        lan.closest('label').hidden = !searching && !document.getElementById('updateLanEnabled').checked;
    }

    function navigate(id){
        if(!categories[id]) return;
        shortcutAPI()?.cancelRecording();
        category = id;
        search.value = '';
        composing = false;
        refresh();
        document.querySelector('.app-settings-scroll').scrollTop = 0;
        checkpoint();
    }
    navigation.addEventListener('click',event => {
        const button = event.target.closest('[data-settings-category]');
        if(button) navigate(button.dataset.settingsCategory);
    });
    commonLinks.addEventListener('click',event => {
        const button = event.target.closest('[data-settings-open]');
        if(button) navigate(button.dataset.settingsOpen);
    });
    search.addEventListener('compositionstart',() => { composing = true; });
    search.addEventListener('compositionend',() => { composing = false; refresh(); checkpoint(); });
    search.addEventListener('input',event => {
        if(composing || event.isComposing) return;
        shortcutAPI()?.cancelRecording();
        refresh(); checkpoint();
    });
    function clearSearch(){ search.value = ''; composing = false; refresh(); search.focus(); checkpoint(); }
    clear.addEventListener('click',clearSearch);
    document.getElementById('resetSettingsSearch').addEventListener('click',clearSearch);
    document.addEventListener('keydown',event => {
        if(event.isComposing) return;
        if((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k'){
            event.preventDefault(); search.focus(); search.select();
        }
        if(event.key === 'Escape' && event.target === search){ event.preventDefault(); clearSearch(); }
    });
    document.addEventListener('app-settings-updates-applied',syncConditionalFields);
    document.addEventListener('change',event => {
        if(event.target.matches('#updateNetworkMode,#updateLanEnabled')) syncConditionalFields();
    });
    document.addEventListener('app-settings-shortcuts-rendered',event => {
        if(!query()) return;
        shortcutCard.hidden = event.detail.matches === 0;
        const count = cards.filter(card => card !== shortcutCard && !card.hidden).length + event.detail.matches;
        summary.textContent = `找到 ${count} 项设置或快捷操作`;
        document.getElementById('settingsEmpty').hidden = count > 0;
    });
    window.AppSettingsNavigation = {
        capture:() => ({category,query:search.value,topazOpen:document.getElementById('topazDetails').open}),
        restore:saved => {
            if(!saved) return;
            if(categories[saved.category]) category = saved.category;
            if(typeof saved.query === 'string') search.value = saved.query;
            refresh();
            if(typeof saved.topazOpen === 'boolean') document.getElementById('topazDetails').open = saved.topazOpen;
        },
        open:navigate,
    };
    refresh();
    window.lucide?.createIcons();
})();
