(function(global){
    'use strict';
    const MARKER=/⟦ref:([a-zA-Z0-9_-]{1,96})⟧/g;
    const instances=new WeakMap();
    const editorInstances=new WeakMap();
    const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    let active=null,dragged=null;
    class ReferenceEditor {
        constructor(input,options){
            this.input=input;this.options=options;this.refs=new Map((options.references||[]).map(item=>[item.id,{...item}]));this.history=[];this.future=[];this.composing=false;this.query=null;this.queryId=0;this.index=0;this.items=[];
            this.controller=new AbortController();this.signal=this.controller.signal;
            this.wrap=document.createElement('div');this.wrap.className='pre-wrap';
            this.editor=document.createElement('div');this.editor.className='pre-editor '+(input.classList.contains('ec-universal-instruction')?'pre-editor-universal':'');this.editor.contentEditable='true';this.editor.spellcheck=false;this.editor.setAttribute('role','textbox');this.editor.setAttribute('aria-multiline','true');this.editor.setAttribute('aria-label',input.getAttribute('aria-label')||'生成提示词，输入 @ 引用素材');this.editor.dataset.placeholder=(input.placeholder||'补充生成要求')+' · @ 引用素材';
            this.toolbar=document.createElement('div');this.toolbar.className='pre-toolbar';this.toolbar.innerHTML='<button type="button" data-pre-add>@ 素材</button><span>拖动缩略图调整位置</span><button type="button" data-pre-undo title="撤销 Ctrl+Z">↶</button><button type="button" data-pre-redo title="重做 Ctrl+Shift+Z">↷</button>';
            input.hidden=true;input.after(this.wrap);this.wrap.append(this.editor,this.toolbar);
            this.popup=document.createElement('div');this.popup.className='pre-picker';this.popup.hidden=true;this.popup.setAttribute('role','dialog');this.popup.setAttribute('aria-label','引用素材');document.body.append(this.popup);
            this.preview=document.createElement('div');this.preview.className='pre-preview';this.preview.hidden=true;this.preview.setAttribute('role','tooltip');document.body.append(this.preview);
            editorInstances.set(this.editor,this);
            this.render(input.value);this.bind();
        }
        on(target,event,handler){target.addEventListener(event,handler,{signal:this.signal});}
        media(ref){return ref.kind==='video'&&!ref.thumbnail_url&&!ref.poster?`<video src="${esc(ref.url)}" muted playsinline preload="metadata"></video>`:`<img src="${esc(ref.thumbnail_url||ref.preview_url||ref.poster||ref.url)}" alt="" draggable="false">`;}
        read(root=this.editor){
            let text='';const walk=node=>{if(node.nodeType===3){text+=node.textContent;return;}if(node.dataset?.refId){text+=`⟦ref:${node.dataset.refId}⟧`;return;}if(node.hasAttribute?.('data-pre-end'))return;if(node.nodeName==='BR'){text+='\n';return;}if(['DIV','P'].includes(node.nodeName)&&text&&!text.endsWith('\n'))text+='\n';node.childNodes.forEach(walk);};root.childNodes.forEach(walk);return text;
        }
        render(value){
            let html='',last=0;for(const match of String(value||'').matchAll(MARKER)){html+=esc(value.slice(last,match.index));const ref=this.refs.get(match[1]);html+=`<span class="pre-token" contenteditable="false" draggable="true" data-ref-id="${esc(match[1])}" aria-label="${esc(ref?.name||'失效素材')}，可拖动" role="img">${ref?this.media(ref):'?'}${ref?.kind==='video'?'<small class="pre-video-mark">▶</small>':''}</span>`;last=match.index+match[0].length;}html+=esc(String(value||'').slice(last));this.editor.innerHTML=html;
            if(String(value||'').endsWith('\n'))this.editor.insertAdjacentHTML('beforeend','<br data-pre-end>');
            this.updateTools();
        }
        range(){const sel=getSelection();if(!sel.rangeCount)return null;const r=sel.getRangeAt(0);return this.editor.contains(r.startContainer)&&this.editor.contains(r.endContainer)?r:null;}
        offset(node,offset){const r=document.createRange();r.selectNodeContents(this.editor);r.setEnd(node,offset);return this.read(r.cloneContents()).length;}
        caret(){const r=this.range();return r?{start:this.offset(r.startContainer,r.startOffset),end:this.offset(r.endContainer,r.endOffset)}:this.savedCaret||{start:this.input.value.length,end:this.input.value.length};}
        point(offset){let left=offset,result=null;const walk=parent=>{for(const node of parent.childNodes){if(result)return;if(node.nodeType===3){if(left<=node.length){result=[node,left];return;}left-=node.length;}else if(node.dataset?.refId){if(left===0){result=[parent,[...parent.childNodes].indexOf(node)];return;}const size=`⟦ref:${node.dataset.refId}⟧`.length;if(left<size){result=[parent,[...parent.childNodes].indexOf(node)+1];return;}left-=size;}else walk(node);}};walk(this.editor);return result||[this.editor,this.editor.childNodes.length];}
        select(start,end=start){this.editor.focus({preventScroll:true});const r=document.createRange();r.setStart(...this.point(start));r.setEnd(...this.point(end));const sel=getSelection();sel.removeAllRanges();sel.addRange(r);this.savedCaret={start,end};}
        snapshot(){return {value:this.input.value,refs:[...this.refs.values()].map(item=>({...item})),caret:this.caret()};}
        remember(){this.history.push(this.snapshot());if(this.history.length>80)this.history.shift();this.future=[];}
        change(){
            const next=this.read();
            if(this.input.maxLength>0&&next.replace(MARKER,'\uFFFC').length>this.input.maxLength){this.render(this.input.value);this.select(this.input.value.length);this.options.onError?.(`补充要求不能超过${this.input.maxLength}字`);return;}
            this.input.value=next;const ids=new Set([...this.input.value.matchAll(MARKER)].map(match=>match[1]));const refs=[...ids].map(id=>this.refs.get(id)).filter(Boolean);
            this.options.onChange?.(this.input.value,refs);this.input.dispatchEvent(new Event('input',{bubbles:true}));this.savedCaret=this.caret();this.updateTools();
        }
        updateTools(){this.toolbar.querySelector('[data-pre-undo]').disabled=!this.history.length;this.toolbar.querySelector('[data-pre-redo]').disabled=!this.future.length;}
        replace(value,start=null,end=null){const caret=this.caret();start??=caret.start;end??=caret.end;const current=this.input.value;this.render(current.slice(0,start)+value+current.slice(end));this.select(start+value.length);this.change();}
        insert(item,start=null,end=null){
            this.remember();
            const source=this.options.referenceSource
                ? {referenceOrigin:item.referenceOrigin,referenceAssetId:item.referenceAssetId}
                : {};
            let ref=[...this.refs.values()].find(ref=>ref.url===item.url && Object.entries(source).every(([key,value])=>ref[key]===value));
            if(!ref){
                ref={id:crypto.randomUUID(),url:item.url,name:item.name||'素材',kind:item.kind||'image',thumbnail_url:item.thumbnail_url||(item.kind==='video'?item.poster||'':item.preview_url||item.poster||''),...source};
                this.refs.set(ref.id,ref);
            }
            this.replace(`⟦ref:${ref.id}⟧ `,start,end);
        }
        syncReferences(value,refs){
            const caret=this.range() ? this.caret() : null;
            this.refs=new Map(refs.map(ref=>[ref.id,ref]));
            this.input.value=value;
            if(this.read()!==value){
                this.render(value);
                if(caret && document.activeElement===this.editor) this.select(Math.min(caret.start,value.length),Math.min(caret.end,value.length));
                this.close();
            }
        }
        undo(redo=false){const from=redo?this.future:this.history,to=redo?this.history:this.future,item=from.pop();if(!item)return;to.push(this.snapshot());this.refs=new Map(item.refs.map(ref=>[ref.id,ref]));this.render(item.value);this.input.value=item.value;this.select(item.caret.start,item.caret.end);this.change();this.close();}
        state(){const r=this.range();if(!r?.collapsed)return null;const end=this.caret().start;const value=this.input.value.slice(0,end);const match=value.match(/@([^@\s⟦⟧]{0,60})$/);return match?{start:end-match[0].length,end,query:match[1]}:null;}
        close(){this.query=null;this.queryId++;this.popup.hidden=true;this.editor.setAttribute('aria-expanded','false');this.hidePreview();}
        async open(query=this.state()){
            if(!query){this.close();return;}this.query=query;const ticket=++this.queryId;
            if(active&&active!==this)active.close();active=this;
            this.items=[];this.popup.hidden=false;this.popup.textContent='正在加载素材…';this.position();
            try{
                const items=await this.options.candidates();if(this.signal.aborted||ticket!==this.queryId||!this.wrap.isConnected)return;
                const unique=new Map();for(const item of items||[]){if(item?.url&&(this.options.kinds||['image']).includes(item.kind||'image')&&!unique.has(item.url))unique.set(item.url,item);}
                this.mountPicker([...unique.values()],query.query);
                this.editor.setAttribute('aria-expanded','true');this.position();
            }catch(error){if(ticket===this.queryId){this.popup.textContent='素材库加载失败，可重新输入 @ 重试';this.position();}}
        }
        mountPicker(items, query){
            this.popup.innerHTML='<div class="pre-picker-head"><b>引用素材</b><span>↑↓ 选择 · Enter 插入 · Esc 关闭</span></div><div class="pre-picker-results"></div>';
            const results=this.popup.querySelector('.pre-picker-results');
            const source=document.createElement('select');
            const category=document.createElement('select');
            const sourceOf=item=>(item.group || '素材库').split(' / ')[0];
            const categoryOf=item=>item.category || (item.group || '').split(' / ')[1] || '';
            const choices=(values,label)=>[{id:'',name:label},...[...new Set(values.filter(Boolean))].map(name=>({id:name,name}))];
            const draw=()=>{
                const inSource=source.value ? items.filter(item=>sourceOf(item)===source.value) : items;
                window.AssetFilters.options(category,choices(inSource.map(categoryOf),'全部分类'));
                this.items=filters.filter(inSource.filter(item=>!category.value || categoryOf(item)===category.value));
                this.index=Math.min(this.index,Math.max(0,this.items.length-1));
                results.innerHTML=this.items.map((item,index)=>`<button type="button" class="pre-option ${index===this.index?'active':''}" data-pre-index="${index}">${this.media(item)}<span><b>${esc(item.name||'图片素材')}</b><small>${item.kind==='video'?'视频 · ':''}${esc(item.group||'素材库')}</small></span></button>`).join('') || '<p class="pre-empty">没有匹配素材，可先上传或保存到素材库</p>';
                this.position();
            };
            const filters=window.AssetFilters.create({change:draw,reset:()=>{source.value='';category.value='';draw();}});
            filters.input.value=query;
            filters.setFields([['来源',source],['分类',category]]);
            window.AssetFilters.options(source,choices(items.map(sourceOf),'全部来源'));
            source.onchange=draw;
            category.onchange=draw;
            results.before(filters.element);
            draw();
        }
        position(){let rect=this.range()?.getBoundingClientRect();if(!rect?.height)rect=this.editor.getBoundingClientRect();const w=this.popup.offsetWidth,h=this.popup.offsetHeight;this.popup.style.left=Math.max(8,Math.min(innerWidth-w-8,rect.left))+'px';this.popup.style.top=(rect.bottom+h+8<innerHeight?rect.bottom+6:Math.max(8,rect.top-h-6))+'px';}
        choose(index){const item=this.items[index],query=this.query;if(!item||!query)return;this.close();this.insert(item,query.start,query.end);}
        hidePreview(){clearTimeout(this.previewTimer);this.preview.querySelector('video')?.pause();this.preview.hidden=true;this.preview.replaceChildren();}
        hover(ref,target){if(!ref)return;this.hidePreview();this.previewTimer=setTimeout(()=>{this.preview.innerHTML=(ref.kind==='video'?`<video src="${esc(ref.url)}" muted autoplay loop playsinline></video>`:`<img src="${esc(ref.url)}" alt="">`)+`<b>${esc(ref.name||'引用素材')}</b>`;this.preview.hidden=false;const rect=target.getBoundingClientRect(),w=this.preview.offsetWidth,h=this.preview.offsetHeight;this.preview.style.left=Math.max(8,Math.min(innerWidth-w-8,rect.left))+'px';this.preview.style.top=(rect.bottom+h+8<innerHeight?rect.bottom+7:Math.max(8,rect.top-h-7))+'px';this.preview.querySelector('video')?.play().catch(()=>{});},160);}
        dropOffset(event){const r=document.caretRangeFromPoint?.(event.clientX,event.clientY);if(!r||!this.editor.contains(r.startContainer))return this.input.value.length;const el=(r.startContainer.nodeType===1?r.startContainer:r.startContainer.parentElement).closest('.pre-token');if(el){const range=document.createRange(),rect=el.getBoundingClientRect();range.selectNode(el);return this.offset(range.startContainer,range.startOffset)+(event.clientX>rect.left+rect.width/2?`⟦ref:${el.dataset.refId}⟧`.length:0);}return this.offset(r.startContainer,r.startOffset);}
        bind(){
            for(const name of ['pointerdown','mousedown','click','wheel'])this.on(this.wrap,name,event=>event.stopPropagation());
            this.on(this.input,'input',()=>{if(this.read()!==this.input.value)this.render(this.input.value);});
            this.on(this.editor,'focus',()=>{if(active&&active!==this)active.close();active=this;});
            this.on(this.editor,'beforeinput',event=>{if(event.inputType==='historyUndo'||event.inputType==='historyRedo'){event.preventDefault();this.undo(event.inputType==='historyRedo');}else if(!this.composing&&!event.isComposing)this.remember();});
            this.on(this.editor,'input',event=>{event.stopPropagation();if(this.composing||event.isComposing)return;this.change();this.index=0;void this.open();});
            this.on(this.editor,'compositionstart',()=>{this.remember();this.composing=true;this.close();});this.on(this.editor,'compositionend',()=>{this.composing=false;this.change();void this.open();});
            this.on(this.editor,'keydown',event=>{
                if(event.isComposing||this.composing||event.keyCode===229)return;
                if((event.ctrlKey||event.metaKey)&&event.key==='Enter'){event.preventDefault();event.stopPropagation();this.close();this.input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',ctrlKey:event.ctrlKey,metaKey:event.metaKey,shiftKey:event.shiftKey,bubbles:true,cancelable:true}));return;}
                if((event.ctrlKey||event.metaKey)&&['z','y'].includes(event.key.toLowerCase())){event.preventDefault();this.undo(event.shiftKey||event.key.toLowerCase()==='y');return;}
                if(!this.popup.hidden){if(['ArrowDown','ArrowUp'].includes(event.key)){event.preventDefault();if(this.items.length)this.index=(this.index+(event.key==='ArrowDown'?1:this.items.length-1))%this.items.length;this.popup.querySelectorAll('[data-pre-index]').forEach((el,i)=>el.classList.toggle('active',i===this.index));this.popup.querySelector('.active')?.scrollIntoView({block:'nearest'});return;}if(event.key==='Enter'){event.preventDefault();this.choose(this.index);return;}if(['Escape','Tab'].includes(event.key)){if(event.key==='Escape')event.preventDefault();this.close();return;}}
                if(event.key==='Enter'){event.preventDefault();this.remember();this.replace('\n');return;}
                if(['Backspace','Delete'].includes(event.key)){const caret=this.caret();if(caret.start!==caret.end){event.preventDefault();this.remember();this.replace('');return;}for(const match of this.input.value.matchAll(MARKER)){const end=match.index+match[0].length;if((event.key==='Backspace'&&caret.start===end)||(event.key==='Delete'&&caret.start===match.index)){event.preventDefault();this.remember();this.replace('',match.index,end);this.hidePreview();return;}}}
            });
            this.on(this.editor,'paste',event=>{event.preventDefault();this.remember();this.replace(event.clipboardData.getData('text/plain').replace(MARKER,''));void this.open();});
            for(const type of ['copy','cut'])this.on(this.editor,type,event=>{const r=this.range();if(!r||r.collapsed)return;event.preventDefault();event.clipboardData.setData('text/plain',this.read(r.cloneContents()).replace(MARKER,(_,id)=>'@'+(this.refs.get(id)?.name||'素材')));if(type==='cut'){this.remember();this.replace('');}});
            this.on(document,'selectionchange',()=>{if(this.range())this.savedCaret=this.caret();});
            this.on(this.editor,'mouseup',()=>{if(!this.popup.hidden)void this.open();});
            this.on(this.popup,'mousedown',event=>{if(event.target.closest('[data-pre-index]'))event.preventDefault();});
            this.on(this.popup,'click',event=>{const row=event.target.closest('[data-pre-index]');if(row)this.choose(Number(row.dataset.preIndex));else if(event.target.closest('.asset-filters-toggle'))this.position();});
            this.on(this.popup,'keydown',event=>{if(event.key==='Escape'&&!event.isComposing){event.preventDefault();const caret=this.caret();this.close();this.select(caret.start,caret.end);}});
            this.on(this.toolbar,'mousedown',event=>event.preventDefault());this.on(this.toolbar,'click',event=>{if(event.target.closest('[data-pre-add]')){this.select(this.caret().start,this.caret().end);this.index=0;void this.open({...this.caret(),query:''});}if(event.target.closest('[data-pre-undo]'))this.undo();if(event.target.closest('[data-pre-redo]'))this.undo(true);});
            this.on(document,'pointerdown',event=>{if(!this.wrap.contains(event.target)&&!this.popup.contains(event.target))this.close();});
            this.on(this.editor,'mouseover',event=>{const token=event.target.closest('[data-ref-id]');if(token&&!token.contains(event.relatedTarget))this.hover(this.refs.get(token.dataset.refId),token);});this.on(this.editor,'mouseout',event=>{const token=event.target.closest('[data-ref-id]');if(token&&!token.contains(event.relatedTarget))this.hidePreview();});
            this.on(this.editor,'dragstart',event=>{const token=event.target.closest('[data-ref-id]');if(!token)return;event.stopPropagation();const range=document.createRange();range.selectNode(token);dragged={owner:this,id:token.dataset.refId,start:this.offset(range.startContainer,range.startOffset)};event.dataTransfer.setData('application/x-shiyin-prompt-ref',token.dataset.refId);event.dataTransfer.effectAllowed='move';this.close();});
            this.on(this.editor,'dragover',event=>{if(dragged?.owner===this){event.preventDefault();event.stopPropagation();event.dataTransfer.dropEffect='move';}});
            this.on(this.editor,'drop',event=>{event.preventDefault();event.stopPropagation();if(dragged?.owner!==this)return;let target=this.dropOffset(event);const source=dragged,marker=`⟦ref:${source.id}⟧`;dragged=null;this.remember();let value=this.input.value;if(target>source.start&&target<source.start+marker.length)return;value=value.slice(0,source.start)+value.slice(source.start+marker.length);if(target>source.start)target-=marker.length;this.input.value=value;this.render(value);this.replace(marker,target,target);this.close();});
            this.on(document,'dragend',()=>{dragged=null;});
            this.on(window,'resize',()=>{this.hidePreview();if(!this.popup.hidden)this.position();});window.addEventListener('scroll',()=>{this.hidePreview();if(!this.popup.hidden)this.position();},{capture:true,signal:this.signal});
        }
        expandInto(input,dialog,{resolve=()=>this,onMissing=()=>{}}={}){
            this.close();
            const remembered=new WeakSet();
            const expanded=global.PromptReferenceEditor.attach(input,{...this.options,references:[...this.refs.values()],onChange(value,refs){
                const original=resolve();
                if(!original?.input.isConnected){onMissing();return;}
                if(!remembered.has(original)){original.remember();remembered.add(original);}
                original.refs=new Map(refs.map(ref=>[ref.id,{...ref}]));
                original.input.value=value;original.render(value);
                original.options.onChange?.(value,refs);
                original.input.dispatchEvent(new Event('input',{bubbles:true}));
            }});
            // 素材选择与预览必须位于同一模态层，避免被原生 dialog 的 inert 遮挡。
            dialog.append(expanded.popup,expanded.preview);
            return expanded;
        }
        destroy(){this.controller.abort();this.close();this.popup.remove();this.preview.remove();this.wrap.remove();this.input.hidden=false;instances.delete(this.input);editorInstances.delete(this.editor);if(active===this)active=null;}
    }
    global.PromptReferenceEditor={
        attach(input,options){if(!input)return null;if(instances.has(input))return instances.get(input);const instance=new ReferenceEditor(input,options);instances.set(input,instance);return instance;},
        detach(root){root?.querySelectorAll('textarea').forEach(input=>instances.get(input)?.destroy());},
        get(input){return instances.get(input);},
        forEditor(editor){return editorInstances.get(editor);}
    };
})(window);
