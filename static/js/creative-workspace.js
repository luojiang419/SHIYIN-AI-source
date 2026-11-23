/* 创意设计与角色设计共用工作台骨架；业务状态与生成流程由各模块保留。 */
(function(global){
    'use strict';
    function element(tag,className){const node=document.createElement(tag);node.className=className;return node;}
    function mount(root,{brief,content,references,footer,label='设计工作台'}={}){
        if(!root||!brief||!content||!references||!footer) throw new Error('设计工作台缺少必要区域');
        const old=root.querySelector(':scope > .cd-layout');
        const layout=element('div','cd-layout'),main=element('section','cd-main'),bottom=element('div','cd-bottom');
        root.classList.add('cd-root');brief.classList.add('cd-brief');content.classList.add('cd-tab-pane');
        references.classList.add('cd-reference-dock');footer.classList.add('cd-footer');
        main.setAttribute('aria-label',label);bottom.append(references,footer);main.append(content,bottom);layout.append(brief,main);
        if(old)old.replaceWith(layout);else root.append(layout);
        return {root,layout,brief,main,content,references,footer};
    }
    function adopt(root){
        return mount(root,{brief:root.querySelector('.cd-brief'),content:root.querySelector('#cdDesignPane'),
            references:root.querySelector('#cdReferenceDock'),footer:root.querySelector('.cd-footer'),label:'套图设计'});
    }
    global.CreativeWorkspace={mount,adopt};
})(window);
