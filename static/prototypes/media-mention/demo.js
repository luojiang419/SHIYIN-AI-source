(function(){
    'use strict';
    const $=id=>document.getElementById(id);
    const editor=$('editor'),picker=$('picker'),preview=$('hoverPreview');
    const {profiles,compile}=window.MediaReferenceCore;
    const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const base=new URL('../../img/lookbook-covers/',location.href);
    const defaults=[
        {id:'model',name:'白衣模特',kind:'image',url:new URL('standard-advertising.webp',base).href,origin:'节点输入'},
        {id:'scene',name:'暖色街景',kind:'image',url:new URL('fw-cream-cyan-film.webp',base).href,origin:'节点输入'},
        {id:'style',name:'黑白胶片',kind:'image',url:new URL('levis-black-white.webp',base).href,origin:'素材库'},
        {id:'outfit',name:'丹宁穿搭',kind:'image',url:new URL('levis-high-key-color.webp',base).href,origin:'素材库'},
        {id:'fashion',name:'时尚构图',kind:'image',url:new URL('fashion-advertising.webp',base).href,origin:'素材库'},
        {id:'motion',name:'镜头推进',kind:'video',url:new URL('motion.mp4',location.href).href,poster:new URL('fashion-advertising.webp',base).href,origin:'素材库'}
    ];
    const types=[
        {id:'classic-image',title:'图片生成',subtitle:'经典画布',short:'图片',kind:'image'},
        {id:'smart-image',title:'图片生成',subtitle:'智能画布',short:'智能图片',kind:'image'},
        {id:'film-storyboard',title:'分镜合成',subtitle:'影视制作',short:'分镜合成',kind:'image'},
        {id:'classic-video',title:'视频生成',subtitle:'经典画布',short:'视频',kind:'video'},
        {id:'smart-video',title:'视频生成',subtitle:'智能画布',short:'智能视频',kind:'video'},
        {id:'film-video',title:'视频生成',subtitle:'影视制作',short:'影视视频',kind:'video'}
    ];
    const uid=()=>crypto.randomUUID();
    const text=value=>({type:'text',text:value});
    const ref=assetId=>({type:'ref',assetId,instanceId:uid()});
    const createDoc=type=>({
        parts:type.kind==='image'
            ?[text('让 '),ref('model'),text(' 置身于 '),ref('scene'),text(' 的光线中，保留人物特征与服装细节。')]
            :[text('以 '),ref('model'),text(' 为主角，在 '),ref('scene'),text(' 中缓慢转身，镜头运动参考 '),ref('motion'),text('，保持人物与光线连续。')],
        model:type.kind==='image'?'image':'seedance',ratio:'16:9',history:[],redo:[],result:null,error:''
    });
    let assets=defaults.map(asset=>({...asset}));
    let docs=Object.fromEntries(types.map(type=>[type.id,createDoc(type)]));
    let active=types[0].id;
    let composing=false, savedCaret=null,dragged=null,pickState=null,pickIndex=0,pickSource='all',pickItems=[];
    let toastTimer, previewTimer;
    const doc=()=>docs[active];
    const assetFor=id=>assets.find(asset=>asset.id===id);
    const media=(asset,large=false)=>asset.kind==='video'&&!asset.poster
        ?`<video src="${esc(asset.url)}" muted playsinline preload="metadata" ${large?'autoplay loop':''}></video>`
        :`<img src="${esc(asset.poster||asset.url)}" alt="" draggable="false">`;
    function tokenHtml(part){
        const asset=assetFor(part.assetId);
        return `<span class="ref-token" contenteditable="false" draggable="true" tabindex="0" role="img" aria-label="${esc(asset?.name||'失效素材')}，可拖动调整位置" data-asset-id="${esc(part.assetId)}" data-instance-id="${esc(part.instanceId)}" data-kind="${esc(asset?.kind||'image')}">${asset?media(asset):'?'}<span class="token-index"></span></span>`;
    }
    function renderParts(parts){
        editor.innerHTML=parts.map(part=>part.type==='text'?esc(part.text):tokenHtml(part)).join('');
        // Chromium 需要结尾占位换行，才能把光标保留在最后一个空行。
        if(parts.at(-1)?.type==='text'&&parts.at(-1).text.endsWith('\n'))editor.insertAdjacentHTML('beforeend','<br data-editor-end>');
        refreshIndices();
    }
    function readParts(container=editor){
        const parts=[];
        function addText(value){if(!value)return;const last=parts.at(-1);if(last?.type==='text')last.text+=value;else parts.push(text(value));}
        function walk(node){
            if(node.nodeType===Node.TEXT_NODE){addText(node.textContent);return;}
            if(node.nodeType!==Node.ELEMENT_NODE&&node.nodeType!==Node.DOCUMENT_FRAGMENT_NODE)return;
            if(node.classList?.contains('ref-token')){parts.push({type:'ref',assetId:node.dataset.assetId,instanceId:node.dataset.instanceId});return;}
            if(node.hasAttribute?.('data-editor-end'))return;
            if(node.nodeName==='BR'){addText('\n');return;}
            const block=['DIV','P'].includes(node.nodeName);
            if(block&&parts.length&&!parts.at(-1)?.text?.endsWith('\n'))addText('\n');
            node.childNodes.forEach(walk);
        }
        container.childNodes.forEach(walk);return parts;
    }
    const length=parts=>parts.reduce((sum,part)=>sum+(part.type==='text'?part.text.length:1),0);
    function selection(){
        const sel=window.getSelection();
        if(!sel.rangeCount)return null;
        const range=sel.getRangeAt(0);
        return editor.contains(range.startContainer)&&editor.contains(range.endContainer)?range:null;
    }
    function offsetFor(container,offset){
        const range=document.createRange();range.selectNodeContents(editor);range.setEnd(container,offset);
        return length(readParts(range.cloneContents()));
    }
    function currentCaret(){
        const range=selection();
        return range?{start:offsetFor(range.startContainer,range.startOffset),end:offsetFor(range.endContainer,range.endOffset)}:savedCaret||{start:length(doc().parts),end:length(doc().parts)};
    }
    function pointAt(offset){
        let remain=Math.max(0,offset),found=null;
        function walk(parent){
            for(const node of parent.childNodes){
                if(found)return;
                if(node.nodeType===Node.TEXT_NODE){if(remain<=node.length){found=[node,remain];return;}remain-=node.length;}
                else if(node.classList?.contains('ref-token')){
                    if(remain===0){found=[parent,Array.prototype.indexOf.call(parent.childNodes,node)];return;}remain--;
                }else walk(node);
            }
        }
        walk(editor);return found||[editor,editor.childNodes.length];
    }
    function setCaret(start,end=start){
        editor.focus({preventScroll:true});const a=pointAt(start),b=pointAt(end),range=document.createRange();
        range.setStart(...a);range.setEnd(...b);const sel=window.getSelection();sel.removeAllRanges();sel.addRange(range);savedCaret={start,end};
    }
    function snapshot(){return {parts:structuredClone(doc().parts),caret:currentCaret()};}
    function remember(){doc().history.push(snapshot());if(doc().history.length>100)doc().history.shift();doc().redo=[];}
    function refreshIndices(){
        const seen=new Map(),counts={image:0,video:0};
        editor.querySelectorAll('.ref-token').forEach(token=>{
            const asset=assetFor(token.dataset.assetId),key=asset?`${asset.kind}:${asset.url}`:token.dataset.assetId;
            if(!seen.has(key))seen.set(key,++counts[asset?.kind||'image']);
            token.querySelector('.token-index').textContent=seen.get(key);
        });
        const count=doc().parts.filter(part=>part.type==='ref').length;
        $('refCount').textContent=`${count} 个引用`;
        $('undo').disabled=!doc().history.length;$('redo').disabled=!doc().redo.length;
    }
    function changed(){
        doc().parts=readParts();doc().result=null;doc().error='';renderOutput();refreshIndices();
        savedCaret=currentCaret();
    }
    function replace(start,end,parts){
        // 从末尾切分会使引用与普通文字始终作为不同的数据单元保留。
        const original=doc().parts, result=[];let pos=0,inserted=false;
        for(const part of original){
            const size=part.type==='text'?part.text.length:1,next=pos+size;
            if(next<=start)result.push(part);
            else if(pos>=end){if(!inserted){result.push(...parts);inserted=true;}result.push(part);}
            else if(part.type==='text'){
                if(pos<start)result.push(text(part.text.slice(0,start-pos)));
                if(!inserted){result.push(...parts);inserted=true;}
                if(next>end)result.push(text(part.text.slice(end-pos)));
            }
            pos=next;
        }
        if(!inserted)result.push(...parts);
        doc().parts=result;renderParts(result);setCaret(start+length(parts));changed();
    }
    function insertParts(parts,start=null,end=null){
        remember();const caret=currentCaret();replace(start??caret.start,end??caret.end,parts);
    }
    function undo(redo=false){
        const from=redo?doc().redo:doc().history,to=redo?doc().history:doc().redo;
        const value=from.pop();if(!value)return;to.push(snapshot());doc().parts=value.parts;
        renderParts(value.parts);setCaret(value.caret.start,value.caret.end);changed();closePicker();hidePreview();
    }
    function caretState(){
        const range=selection();if(!range?.collapsed)return null;
        const prefix=document.createRange();prefix.selectNodeContents(editor);prefix.setEnd(range.startContainer,range.startOffset);
        // 不跨越已有素材向前匹配 @，中文紧邻 @ 也能调用。
        const before=readParts(prefix.cloneContents()).map(part=>part.type==='text'?part.text:'\uFFFC').join('');
        const hit=before.match(/@([^@\s\uFFFC]{0,60})$/);
        if(!hit)return null;return {start:before.length-hit[0].length,end:before.length,query:hit[1]};
    }
    function closePicker(){picker.hidden=true;editor.setAttribute('aria-expanded','false');editor.removeAttribute('aria-activedescendant');pickState=null;pickItems=[];}
    function positionPicker(){
        const range=selection();let rect=range?.getBoundingClientRect();
        if(!rect?.height){const point=pointAt(pickState?.start||0),r=document.createRange();r.setStart(...point);r.collapse(true);rect=r.getBoundingClientRect();}
        if(!rect?.height)rect=editor.getBoundingClientRect();
        const width=picker.offsetWidth,height=picker.offsetHeight;
        const left=Math.max(10,Math.min(innerWidth-width-10,rect.left));
        let top=rect.bottom+7;if(top+height>innerHeight-10)top=Math.max(10,rect.top-height-7);
        picker.style.left=`${left}px`;picker.style.top=`${top}px`;
    }
    function renderPicker(state=caretState()){
        if(!state){closePicker();return;}
        pickState=state;
        const query=state.query.toLocaleLowerCase();
        pickItems=assets.filter(asset=>(pickSource!=='input'||['model','scene'].includes(asset.id))&&asset.name.toLocaleLowerCase().includes(query));
        pickIndex=Math.max(0,Math.min(pickIndex,pickItems.length-1));
        picker.innerHTML=`<div class="picker-heading"><span>${query?'搜索「'+esc(state.query)+'」':'引用素材'} · ${pickItems.length}</span><span><kbd>↑↓</kbd> 选择 <kbd>Enter</kbd> 插入 <kbd>Esc</kbd></span></div><div class="picker-tabs"><button data-source="all" class="${pickSource==='all'?'active':''}">全部素材</button><button data-source="input" class="${pickSource==='input'?'active':''}">当前节点输入</button></div>${pickItems.length?pickItems.map((asset,index)=>`<button id="mention-option-${index}" role="option" aria-selected="${index===pickIndex}" class="picker-row ${index===pickIndex?'active':''}" data-pick="${index}" data-preview-id="${esc(asset.id)}">${media(asset)}<span><strong>${esc(asset.name)}</strong><small>${asset.kind==='video'?'视频':'图片'} · ${esc(asset.origin)}</small></span><span>${index===pickIndex?'↵':''}</span></button>`).join(''):'<div class="picker-empty">没有匹配的素材，换个名称试试</div>'}`;
        picker.hidden=false;editor.setAttribute('aria-expanded','true');
        if(pickItems.length)editor.setAttribute('aria-activedescendant',`mention-option-${pickIndex}`);
        positionPicker();
    }
    function choose(index){
        const asset=pickItems[index],state=pickState;if(!asset||!state)return;
        const replaceEnd=state.end;closePicker();hidePreview();
        insertParts([ref(asset.id),text(' ')],state.start,replaceEnd);
    }
    function showPicker(){
        const caret=currentCaret();setCaret(caret.start,caret.end);pickSource='all';pickIndex=0;
        renderPicker({start:caret.start,end:caret.end,query:''});
    }
    function hidePreview(){clearTimeout(previewTimer);preview.hidden=true;const video=preview.querySelector('video');video?.pause();preview.replaceChildren();}
    function showPreview(asset,target){
        hidePreview();if(!asset)return;
        previewTimer=setTimeout(()=>{
            preview.innerHTML=(asset.kind==='video'?`<video src="${esc(asset.url)}" ${asset.poster?`poster="${esc(asset.poster)}"`:''} muted autoplay loop playsinline></video>`:media(asset,true))+`<strong>${esc(asset.name)}</strong><small>${asset.kind==='video'?'视频 · 静音循环预览':'图片 · 引用原始素材'}${target.classList.contains('ref-token')?' · 可拖动':''}</small>`;
            preview.hidden=false;
            const rect=target.getBoundingClientRect(),width=preview.offsetWidth,height=preview.offsetHeight;
            preview.style.left=`${Math.max(8,Math.min(innerWidth-width-8,rect.left))}px`;
            preview.style.top=`${rect.bottom+height+10<=innerHeight?rect.bottom+9:Math.max(8,rect.top-height-9)}px`;
            preview.querySelector('video')?.play().catch(()=>{});
        },180);
    }
    function toast(message){clearTimeout(toastTimer);$('toast').textContent=message;$('toast').hidden=false;toastTimer=setTimeout(()=>$('toast').hidden=true,2800);}
    function renderLibrary(){
        const query=$('librarySearch').value.toLocaleLowerCase();
        $('libraryItems').innerHTML=assets.filter(asset=>asset.name.toLocaleLowerCase().includes(query)).map(asset=>`<button class="asset-card" draggable="true" data-library-id="${esc(asset.id)}" data-preview-id="${esc(asset.id)}" title="点击在光标处插入，也可拖入提示词"><div class="asset-image">${media(asset)}${asset.kind==='video'?'<span class="media-badge">▶ 视频</span>':''}</div><strong>${esc(asset.name)}</strong><small>${esc(asset.origin)}</small></button>`).join('')||'<p class="muted">没有匹配的素材</p>';
    }
    function renderOutput(){
        const result=doc().result,error=doc().error;
        $('output').hidden=!result;$('outputEmpty').hidden=!!result||!!error;$('compileError').hidden=!error;$('compileError').textContent=error;
        $('compileStatus').textContent=error?'需要调整':result?'已转换':doc().submitted?'草稿已修改':'尚未提交';
        if(!result)return;
        $('compiledPrompt').textContent=result.prompt;
        $('attachments').innerHTML=result.references.map(asset=>`<div class="attachment" data-preview-id="${esc(asset.id)}">${media(asset)}<div><code>${esc(asset.label)}</code><p>${esc(asset.name)}</p></div></div>`).join('')||'<p class="muted">本次为纯文字生成，无引用附件。</p>';
        $('requestJson').textContent=JSON.stringify({node:active,model:doc().model,aspect_ratio:doc().ratio,...result},null,2);
    }
    function renderNode(){
        closePicker();hidePreview();savedCaret=null;
        const type=types.find(item=>item.id===active);
        $('nodeTabs').innerHTML=types.map(item=>`<button data-node="${item.id}" class="${item.id===active?'active':''}" aria-pressed="${item.id===active}" title="${item.subtitle} · ${item.title}">${item.short}</button>`).join('');
        $('nodeTitle').textContent=type.title;$('nodeSubtitle').textContent=type.subtitle;$('nodeIcon').textContent=type.kind==='image'?'▧':'▷';
        $('model').innerHTML=Object.entries(profiles).filter(([id])=>type.kind==='image'?id==='image':id!=='image').map(([id,profile])=>`<option value="${id}">${esc(profile.name)}</option>`).join('');
        $('model').value=doc().model;$('ratio').value=doc().ratio;
        $('connectedItems').innerHTML=['model','scene'].map(id=>`<button class="connected-thumb" data-connected-id="${id}" data-preview-id="${id}" title="引用 ${esc(assetFor(id).name)}">${media(assetFor(id))}</button>`).join('');
        renderParts(doc().parts);renderOutput();
    }
    editor.addEventListener('beforeinput',event=>{
        if(event.inputType==='historyUndo'||event.inputType==='historyRedo'){event.preventDefault();undo(event.inputType==='historyRedo');return;}
        if(!composing&&!event.isComposing)remember();
    });
    editor.addEventListener('input',event=>{changed();if(!composing&&!event.isComposing){pickIndex=0;renderPicker();}});
    editor.addEventListener('compositionstart',()=>{remember();composing=true;closePicker();});
    editor.addEventListener('compositionend',()=>{composing=false;changed();pickIndex=0;renderPicker();});
    editor.addEventListener('keydown',event=>{
        if(event.isComposing||composing||event.keyCode===229)return;
        if((event.ctrlKey||event.metaKey)&&['z','y'].includes(event.key.toLowerCase())){event.preventDefault();undo(event.key.toLowerCase()==='y'||event.shiftKey);return;}
        if(!picker.hidden){
            if(['ArrowDown','ArrowUp'].includes(event.key)){event.preventDefault();if(pickItems.length)pickIndex=(pickIndex+(event.key==='ArrowDown'?1:pickItems.length-1))%pickItems.length;renderPicker(pickState);picker.querySelector('.active[data-pick]')?.scrollIntoView({block:'nearest'});return;}
            if(event.key==='Enter'){event.preventDefault();choose(pickIndex);return;}
            if(event.key==='Escape'){event.preventDefault();closePicker();return;}
            if(event.key==='Tab'){closePicker();return;}
        }
        if(event.key==='Enter'){event.preventDefault();insertParts([text('\n')]);return;}
        if(event.key==='Escape'){closePicker();hidePreview();}
        if(['Backspace','Delete'].includes(event.key)){
            const caret=currentCaret();if(caret.start!==caret.end){event.preventDefault();insertParts([]);return;}
            const pos=event.key==='Backspace'?caret.start-1:caret.start;let at=0;
            for(const part of doc().parts){const n=part.type==='text'?part.text.length:1;if(part.type==='ref'&&at===pos){event.preventDefault();insertParts([],pos,pos+1);hidePreview();return;}at+=n;}
        }
    });
    editor.addEventListener('paste',event=>{event.preventDefault();insertParts([text(event.clipboardData.getData('text/plain'))]);pickIndex=0;renderPicker();});
    editor.addEventListener('cut',event=>{
        const range=selection();if(!range||range.collapsed)return;event.preventDefault();
        event.clipboardData.setData('text/plain',readParts(range.cloneContents()).map(part=>part.type==='text'?part.text:`@${assetFor(part.assetId)?.name||'素材'}`).join(''));insertParts([]);
    });
    editor.addEventListener('copy',event=>{
        const range=selection();if(!range||range.collapsed)return;event.preventDefault();event.clipboardData.setData('text/plain',readParts(range.cloneContents()).map(part=>part.type==='text'?part.text:`@${assetFor(part.assetId)?.name||'素材'}`).join(''));
    });
    editor.addEventListener('keyup',event=>{if(!composing&&!['ArrowDown','ArrowUp','Escape','Enter'].includes(event.key)&&!picker.hidden)renderPicker();});
    editor.addEventListener('mouseup',()=>{savedCaret=currentCaret();if(!picker.hidden)renderPicker();});
    document.addEventListener('selectionchange',()=>{if(selection())savedCaret=currentCaret();});
    picker.addEventListener('mousedown',event=>event.preventDefault());
    picker.addEventListener('click',event=>{
        const row=event.target.closest('[data-pick]'),tab=event.target.closest('[data-source]');
        if(row)choose(Number(row.dataset.pick));else if(tab){pickSource=tab.dataset.source;pickIndex=0;renderPicker(pickState);}
    });
    document.addEventListener('pointerdown',event=>{if(!picker.contains(event.target)&&!editor.contains(event.target)&&!event.target.closest('#addReference'))closePicker();});
    document.addEventListener('mouseover',event=>{const target=event.target.closest('.ref-token,[data-preview-id]');if(target&&!target.contains(event.relatedTarget))showPreview(assetFor(target.dataset.assetId||target.dataset.previewId),target);});
    document.addEventListener('mouseout',event=>{const target=event.target.closest('.ref-token,[data-preview-id]');if(target&&!target.contains(event.relatedTarget))hidePreview();});
    editor.addEventListener('focusin',event=>{const token=event.target.closest('.ref-token');if(token)showPreview(assetFor(token.dataset.assetId),token);});
    editor.addEventListener('focusout',hidePreview);
    function dropOffset(event){
        let range=document.caretRangeFromPoint?.(event.clientX,event.clientY);
        if(!range){const point=document.caretPositionFromPoint?.(event.clientX,event.clientY);if(point){range=document.createRange();range.setStart(point.offsetNode,point.offset);}}
        if(!range||!editor.contains(range.startContainer))return length(doc().parts);
        const token=(range.startContainer.nodeType===1?range.startContainer:range.startContainer.parentElement)?.closest('.ref-token');
        if(token){const r=document.createRange();r.selectNode(token);const rect=token.getBoundingClientRect();return offsetFor(r.startContainer,r.startOffset)+(event.clientX>rect.left+rect.width/2?1:0);}
        return offsetFor(range.startContainer,range.startOffset);
    }
    document.addEventListener('dragstart',event=>{
        const token=event.target.closest('.ref-token'),asset=event.target.closest('[data-library-id]');
        if(!token&&!asset)return;
        dragged={assetId:token?.dataset.assetId||asset.dataset.libraryId,instanceId:token?.dataset.instanceId||'',node:active};
        event.dataTransfer.setData('application/x-shiyin-reference',JSON.stringify(dragged));event.dataTransfer.setData('text/plain',`@${assetFor(dragged.assetId).name}`);event.dataTransfer.effectAllowed=token?'move':'copy';token?.classList.add('dragging');closePicker();hidePreview();
    });
    editor.addEventListener('dragover',event=>{
        if(dragged||event.dataTransfer.types.includes('Files')){event.preventDefault();event.dataTransfer.dropEffect=dragged?.instanceId?'move':'copy';}
    });
    editor.addEventListener('drop',async event=>{
        event.preventDefault();event.stopPropagation();let target=dropOffset(event);
        if(event.dataTransfer.files.length){const imported=await importFiles(event.dataTransfer.files);if(imported.length)insertParts(imported.flatMap(asset=>[ref(asset.id),text(' ')]),target,target);return;}
        if(!dragged||dragged.node!==active)return;
        const source=dragged;dragged=null;remember();
        if(source.instanceId){
            let sourcePos=0;const index=doc().parts.findIndex(part=>{if(part.type==='ref'&&part.instanceId===source.instanceId)return true;sourcePos+=part.type==='text'?part.text.length:1;return false;});
            if(index<0)return;
            doc().parts.splice(index,1);if(target>sourcePos)target--;renderParts(doc().parts);
        }
        replace(target,target,[{type:'ref',assetId:source.assetId,instanceId:source.instanceId||uid()}]);hidePreview();
    });
    document.addEventListener('dragend',()=>{dragged=null;editor.querySelectorAll('.dragging').forEach(token=>token.classList.remove('dragging'));});
    async function importFiles(files){
        const imported=[];
        for(const file of files){
            if(!file.type.startsWith('image/')&&!file.type.startsWith('video/')){toast('请选择图片或视频文件');continue;}
            const asset={id:uid(),name:file.name.replace(/\.[^.]+$/,''),kind:file.type.startsWith('video/')?'video':'image',url:URL.createObjectURL(file),origin:'本机导入'};
            assets.push(asset);imported.push(asset);
        }
        renderLibrary();if(imported.length)toast(`已导入 ${imported.length} 个素材，输入 @ 即可调用`);return imported;
    }
    $('fileInput').addEventListener('change',async event=>{await importFiles(event.target.files);event.target.value='';});
    $('import').addEventListener('click',()=>$('fileInput').click());
    $('librarySearch').addEventListener('input',renderLibrary);
    $('libraryItems').addEventListener('click',event=>{const target=event.target.closest('[data-library-id]');if(target){insertParts([ref(target.dataset.libraryId),text(' ')]);toast('素材已插入光标位置');}});
    $('connectedItems').addEventListener('mousedown',event=>event.preventDefault());
    $('connectedItems').addEventListener('click',event=>{const target=event.target.closest('[data-connected-id]');if(target)insertParts([ref(target.dataset.connectedId),text(' ')]);});
    $('addReference').addEventListener('mousedown',event=>event.preventDefault());$('addReference').addEventListener('click',showPicker);
    $('undo').addEventListener('mousedown',event=>event.preventDefault());$('redo').addEventListener('mousedown',event=>event.preventDefault());
    $('undo').addEventListener('click',()=>undo());$('redo').addEventListener('click',()=>undo(true));
    $('clear').addEventListener('mousedown',event=>event.preventDefault());$('clear').addEventListener('click',()=>{remember();doc().parts=[];renderParts([]);setCaret(0);changed();closePicker();});
    $('nodeTabs').addEventListener('click',event=>{const tab=event.target.closest('[data-node]');if(tab){doc().parts=readParts();active=tab.dataset.node;renderNode();}});
    $('model').addEventListener('change',event=>{doc().model=event.target.value;doc().result=null;doc().error='';renderOutput();});
    $('ratio').addEventListener('change',event=>{doc().ratio=event.target.value;doc().result=null;renderOutput();});
    $('submit').addEventListener('click',()=>{
        closePicker();hidePreview();doc().parts=readParts();doc().submitted=true;
        try{doc().result=compile(doc().parts,assets,doc().model,['model','scene']);doc().error='';toast('已完成引用转换，可在右侧核对提示词与素材');}
        catch(error){doc().result=null;doc().error=error.message;toast('请先处理引用问题');}
        renderOutput();if(innerWidth<=650)$('compileStatus').scrollIntoView({behavior:'smooth',block:'center'});
    });
    $('copyPrompt').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(doc().result.prompt);toast('模型提示词已复制');}catch{toast('复制失败，可在预览中选中文字复制');}});
    $('download').addEventListener('click',()=>{
        const blob=new Blob([$('requestJson').textContent],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`shiyin-references-${active}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    });
    $('reset').addEventListener('click',()=>{
        assets.filter(asset=>asset.url.startsWith('blob:')).forEach(asset=>URL.revokeObjectURL(asset.url));assets=defaults.map(asset=>({...asset}));docs=Object.fromEntries(types.map(type=>[type.id,createDoc(type)]));active=types[0].id;$('librarySearch').value='';renderLibrary();renderNode();toast('已恢复示例素材和各节点草稿');
    });
    window.addEventListener('resize',()=>{hidePreview();if(!picker.hidden)positionPicker();});
    window.addEventListener('scroll',()=>{hidePreview();if(!picker.hidden)positionPicker();},true);
    // 仅用于隔离演示验收读取状态，不向业务页面或模型服务写入。
    window.MediaMentionDemo={getState:()=>structuredClone({active,parts:doc().parts,model:doc().model,result:doc().result,assets})};
    renderLibrary();renderNode();
})();
