// 同源主窗口顶层预览：素材库嵌入iframe时也覆盖整个工作台。
let currentViewer=null;
const EASING='cubic-bezier(.22,1,.36,1)';
const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
export function openImageViewer({items,index=0,onSelect,onClose,comparison=false}){
    if(!items.length)return;
    currentViewer?.destroy();
    let doc=document;
    try{if(window.top.document?.body)doc=window.top.document;}catch(_){}
    const view=doc.defaultView,abort=new view.AbortController(),signal=abort.signal;
    const reduced=view.matchMedia('(prefers-reduced-motion: reduce)');
    const existingStyle=doc.querySelector('link[data-pg-viewer-style]');
    if(existingStyle&&!existingStyle.href.endsWith('v=20261122.1'))existingStyle.href='/static/css/pose-gallery-viewer.css?v=20261122.1';
    if(!existingStyle){
        const link=doc.createElement('link');link.rel='stylesheet';link.href='/static/css/pose-gallery-viewer.css?v=20261122.1';link.dataset.pgViewerStyle='1';doc.head.append(link);
    }
    const dialog=doc.createElement('dialog');dialog.className='pg-viewer';dialog.setAttribute('aria-label','图片全屏浏览');
    dialog.innerHTML=`<header class="pg-viewer-toolbar"><span data-viewer-count></span><div><button type="button" data-viewer-action="out" aria-label="缩小">−</button><button type="button" data-viewer-action="reset" aria-label="适合窗口" data-viewer-zoom>100%</button><button type="button" data-viewer-action="in" aria-label="放大">＋</button><button type="button" data-viewer-action="close" aria-label="退出全屏">×</button></div></header><div class="pg-viewer-stage" tabindex="0" aria-label="滚轮缩放，拖动平移"><div class="pg-viewer-frame"><div class="pg-viewer-transform"><img alt="合成作品" draggable="false"></div></div><div class="pg-viewer-loading" role="status">正在加载图片…</div></div><button class="pg-viewer-arrow previous" type="button" data-viewer-action="previous" aria-label="上一张">‹</button><button class="pg-viewer-arrow next" type="button" data-viewer-action="next" aria-label="下一张">›</button><footer>滚轮缩放 · 拖动平移 · ← → 循环切换 · Esc 退出</footer>`;
    if(comparison&&items.length>1){
        dialog.classList.add('pg-viewer-compare');dialog.setAttribute('aria-label','生成结果与提交参考对比');
        const wrapper=doc.createElement('main');wrapper.className='pg-viewer-comparison';
        const result=doc.createElement('aside'),picture=doc.createElement('img'),label=doc.createElement('span');
        picture.src=items[0].url;picture.alt='生成结果';label.textContent='生成结果';result.append(picture,label);
        const stage=dialog.querySelector('.pg-viewer-stage');stage.before(wrapper);wrapper.append(result,stage);
        const footer=dialog.querySelector('footer');footer.textContent='';
        items.forEach((item,i)=>{const button=doc.createElement('button');button.type='button';button.dataset.viewerItem=String(i);button.textContent=item.name||'参考 '+i;footer.append(button);});
        if(index===0)index=1;
    }
    const stage=dialog.querySelector('.pg-viewer-stage'),frame=dialog.querySelector('.pg-viewer-frame'),transform=dialog.querySelector('.pg-viewer-transform'),image=stage.querySelector('img'),loading=dialog.querySelector('.pg-viewer-loading');
    let zoom=1,x=0,y=0,drag=null,closing=false,disposed=false,switchAnimation,closeAnimation;
    const animate=(element,frames,duration=280)=>!reduced.matches&&element.animate?element.animate(frames,{duration,easing:EASING}):null;
    function bounds(){
        const fit=Math.min(stage.clientWidth/(image.naturalWidth||1),stage.clientHeight/(image.naturalHeight||1));
        return {x:Math.max(0,((image.naturalWidth||0)*fit*zoom-stage.clientWidth)/2),y:Math.max(0,((image.naturalHeight||0)*fit*zoom-stage.clientHeight)/2)};
    }
    function render(){
        const limit=bounds();x=clamp(x,-limit.x,limit.x);y=clamp(y,-limit.y,limit.y);
        transform.style.transform=`translate3d(${x}px,${y}px,0) scale(${zoom})`;
        dialog.querySelector('[data-viewer-zoom]').textContent=Math.round(zoom*100)+'%';
        dialog.dataset.zoom=String(zoom);dialog.dataset.panX=String(x);dialog.dataset.panY=String(y);
        stage.classList.toggle('is-zoomed',zoom>1);
    }
    function setZoom(value,point){
        const next=clamp(value,.25,8),rect=stage.getBoundingClientRect();
        const px=point?point.clientX-rect.left-rect.width/2:0,py=point?point.clientY-rect.top-rect.height/2:0;
        const ratio=next/zoom;x=px+(x-px)*ratio;y=py+(y-py)*ratio;zoom=next;render();
    }
    function reset(){zoom=1;x=0;y=0;render();}
    function select(next,direction=0){
        index=(next+items.length)%items.length;zoom=1;x=0;y=0;drag=null;stage.classList.remove('is-dragging');
        switchAnimation?.cancel();loading.hidden=false;loading.textContent='正在加载图片…';
        image.onload=()=>{
            if(disposed)return;
            loading.hidden=true;render();
            if(direction)switchAnimation=animate(frame,[{opacity:.2,transform:`translateX(${direction*28}px) scale(.985)`},{opacity:1,transform:'translateX(0) scale(1)'}],320);
        };
        image.onerror=()=>{loading.hidden=false;loading.textContent='图片暂时无法加载，请切换图片或稍后重试。';};
        image.src=items[index].url;dialog.querySelector('[data-viewer-count]').textContent=`${index+1} / ${items.length}`;
        if(comparison){
            image.alt=items[index].name||'提交参考';
            dialog.querySelector('[data-viewer-count]').textContent=items[index].name||'提交参考';
            for(const button of dialog.querySelectorAll('[data-viewer-item]'))button.setAttribute('aria-pressed',String(Number(button.dataset.viewerItem)===index));
        }
        dialog.dataset.index=String(index);render();
        if(direction)onSelect?.(items[index]);
        // 提前解码相邻图片，连续按方向键时减少闪烁。
        if(items.length>1)for(const offset of [-1,1]){const img=new view.Image();img.src=items[(index+offset+items.length)%items.length].url;}
    }
    function destroy(){
        if(disposed)return;disposed=true;abort.abort();switchAnimation?.cancel();closeAnimation?.cancel();
        if(dialog.open)dialog.close();dialog.remove();
        if(currentViewer?.dialog===dialog)currentViewer=null;
        onClose?.();
    }
    function close(){
        if(closing||disposed)return;closing=true;
        closeAnimation=animate(dialog,[{opacity:1,transform:'scale(1)'},{opacity:0,transform:'scale(.985)'}],170);
        if(closeAnimation)closeAnimation.finished.then(destroy).catch(destroy);else destroy();
    }
    dialog.addEventListener('cancel',e=>{e.preventDefault();close();},{signal});
    dialog.addEventListener('close',destroy,{signal});
    dialog.addEventListener('click',e=>{
        const item=e.target.closest('[data-viewer-item]');
        if(item){select(Number(item.dataset.viewerItem),1);return;}
        const action=e.target.closest('[data-viewer-action]')?.dataset.viewerAction;
        if(action==='close')close();
        if(action==='previous')select(index-1,-1);
        if(action==='next')select(index+1,1);
        if(action==='in')setZoom(zoom*1.25);
        if(action==='out')setZoom(zoom/1.25);
        if(action==='reset')reset();
    },{signal});
    dialog.addEventListener('keydown',e=>{
        if(e.altKey||e.ctrlKey||e.metaKey)return;
        if(!['Escape','ArrowLeft','ArrowRight','+','=','-','0'].includes(e.key))return;
        e.preventDefault();e.stopPropagation();
        if(e.key==='Escape')close();
        if(e.key==='ArrowLeft')select(index-1,-1);
        if(e.key==='ArrowRight')select(index+1,1);
        if(['+','='].includes(e.key))setZoom(zoom*1.25);
        if(e.key==='-')setZoom(zoom/1.25);
        if(e.key==='0')reset();
    },{signal});
    stage.addEventListener('wheel',e=>{e.preventDefault();setZoom(zoom*Math.exp(-clamp(e.deltaY,-180,180)*.002),e);},{signal,passive:false});
    stage.addEventListener('dblclick',e=>{e.preventDefault();if(zoom>1)reset();else setZoom(2,e);},{signal});
    stage.addEventListener('pointerdown',e=>{
        if(e.button!==0)return;e.preventDefault();
        drag={id:e.pointerId,clientX:e.clientX,clientY:e.clientY,x,y};stage.setPointerCapture(e.pointerId);stage.classList.add('is-dragging');
    },{signal});
    stage.addEventListener('pointermove',e=>{
        if(!drag||drag.id!==e.pointerId)return;
        x=drag.x+e.clientX-drag.clientX;y=drag.y+e.clientY-drag.clientY;render();
    },{signal});
    const release=e=>{if(drag?.id===e.pointerId){drag=null;stage.classList.remove('is-dragging');if(stage.hasPointerCapture(e.pointerId))stage.releasePointerCapture(e.pointerId);render();}};
    stage.addEventListener('pointerup',release,{signal});stage.addEventListener('pointercancel',release,{signal});stage.addEventListener('lostpointercapture',release,{signal});
    view.addEventListener('resize',render,{signal});
    window.addEventListener('pagehide',destroy,{signal});
    doc.body.append(dialog);dialog.showModal();select(index);animate(dialog,[{opacity:0,transform:'scale(.975)'},{opacity:1,transform:'scale(1)'}]);stage.focus();
    currentViewer={dialog,destroy};return currentViewer;
}
