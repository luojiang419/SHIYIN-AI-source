/* 电商工作台外壳：仅跟随现有功能状态，不干预任务、素材和生成链路。 */
(function(){
    'use strict';
    const tabs = document.getElementById('operationTabs');
    const title = document.getElementById('studioModeTitle');
    const hint = document.getElementById('studioModeHint');
    const label = document.getElementById('studioModeLabel');
    if(!tabs || !title || !hint || !label) return;
    const copy = {
        universal:['让灵感，成为商品的主角。','连接产品、人物与风格参考，创作属于你的商品视觉。'],
        batch_outfit:['一组风格，演绎更多新款。','按款号整理素材，批量创作，让系列视觉保持一致。'],
        try_on:['搭配的想象，即刻上身。','为人物自由组合服饰，细致预览每一套造型。'],
        pose_transfer:['换个姿态，保留每处细节。','以姿态参考重塑画面，认真保留服装版型与面料。'],
        creative_design:['从商品，到完整的视觉提案。','整合参考与创作要求，为主副图和 A+ 页面统一设计。'],
    };
    let current = '';
    function sync(){
        const active = tabs.querySelector('[data-operation].active');
        if(!active) return;
        const operation = active.dataset.operation;
        const next = copy[operation] || copy.universal;
        title.textContent = next[0];
        hint.textContent = next[1];
        label.textContent = active.querySelector('b')?.textContent || '';
        if(current && current !== operation) {
            window.EcommerceMotion?.animate(title.parentElement,
                [{opacity:.35, transform:'translateY(5px)'},{opacity:1, transform:'translateY(0)'}],
                {duration:360,easing:'cubic-bezier(.22,1,.36,1)'});
        }
        current = operation;
    }
    new MutationObserver(sync).observe(tabs,{subtree:true,attributes:true,attributeFilter:['class'],childList:true,characterData:true});
    sync();
})();
