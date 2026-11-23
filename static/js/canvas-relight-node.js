(function(){
    'use strict';
    const escape = text => String(text||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    let active = null;
    function bodyHtml(node){
        const url=node.outputUrl||node.relightSourceUrl;
        return `<div class="relight-node-content"><div class="relight-preview"><img data-relight-preview ${url?`src="${escape(url)}"`:''} alt="重新打光预览" ${url?'':'hidden'}><div data-relight-empty ${url?'hidden':''}>连接一张图片，开始布光</div><span class="relight-preview-badge">${node.outputUrl?'打光结果':'原始图片'}</span></div><div class="relight-node-caption">移动光源 · 调整色彩 · 实时预览</div><button type="button" data-relight-open>打开打光编辑器</button><div data-relight-status>复用现有深度模型，保存后输出 PNG</div><button type="button" data-relight-export ${node.outputUrl?'':'hidden'}>导出打光结果</button></div>`;
    }
    function bind(el,node,options){
        const source=options.getInputImage();
        const url=source?.url||'';
        // 换源立即使旧输出失效，不能把上一张图的结果继续传给下游。
        if(node.relightSourceUrl && node.relightSourceUrl!==url){
            node.outputUrl='';node.outputName='';node.relightSettings=null;
            options.onOutput?.();options.onChange?.(node);
        }
        node.relightSourceUrl=url;
        const preview=el.querySelector('[data-relight-preview]');
        const shown=node.outputUrl||url;
        preview.hidden=!shown;
        if(shown)preview.src=options.resolveUrl?.(shown)||shown;
        el.querySelector('[data-relight-empty]').hidden=!!shown;
        el.querySelector('.relight-preview-badge').textContent=node.outputUrl?'打光结果':'原始图片';
        const open=el.querySelector('[data-relight-open]');
        open.disabled=!url;
        const exportButton=el.querySelector('[data-relight-export]');
        exportButton.hidden=!node.outputUrl;
        exportButton.onclick=event=>{event.stopPropagation();if(node.outputUrl)options.exportImage?.();};
        open.onclick=event=>{
            event.stopPropagation();
            const sourceUrl=options.getInputImage()?.url;
            if(!sourceUrl)return options.toast('请先连接图片');
            active?.close();
            const overlay=document.createElement('div');overlay.className='relight-editor-overlay';
            const frame=document.createElement('iframe');overlay.setAttribute('role','dialog');overlay.setAttribute('aria-modal','true');overlay.setAttribute('aria-label','重新打光');frame.title='重新打光编辑器';frame.src='/static/relight-editor/index.html';
            overlay.append(frame);document.body.append(overlay);
            const previousFocus=document.activeElement;
            const close=()=>{window.removeEventListener('message',receive);window.removeEventListener('keydown',escapeEditor,true);overlay.remove();if(active?.frame===frame)active=null;previousFocus?.focus?.();};
            const escapeEditor=event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();}};
            const receive=event=>{
                if(event.origin!==location.origin||event.source!==frame.contentWindow)return;
                const data=event.data||{};
                if(data.type==='relight:ready')frame.contentWindow.postMessage({type:'relight:load',sourceUrl,fetchUrl:options.resolveUrl?.(sourceUrl)||sourceUrl,settings:node.relightSettings,theme:document.documentElement.classList.contains('theme-dark')?'dark':'light'},location.origin);
                else if(data.type==='relight:cancel')close();
                else if(data.sourceUrl===sourceUrl && data.type==='relight:saved'){
                    if((options.isAlive&&!options.isAlive())||options.getInputImage()?.url!==sourceUrl){options.toast('图片已更换，已忽略过期结果');close();return;}
                    if(!data.file?.url)return;
                    options.saveResult(data.file,data.settings);close();
                }else if(data.sourceUrl===sourceUrl && data.type==='relight:settings'){
                    // 草稿只在 iframe 内保留；取消不改变节点上次保存的灯光与结果。
                }
            };
            window.addEventListener('message',receive);window.addEventListener('keydown',escapeEditor,true);
            active={frame,close};frame.focus();
        };
    }
    window.CanvasRelightNode={bodyHtml,bind};
})();
