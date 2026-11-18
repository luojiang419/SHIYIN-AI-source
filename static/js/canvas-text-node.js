/* 画布直显文字：不创建媒体或生成端口，编辑期间保留原 DOM 与输入法状态。 */
(() => {
    'use strict';
    const DEFAULT_STYLE = {font:'sans-serif',size:32,weight:400,align:'left',lineHeight:1.5,letterSpacing:0,color:'',opacity:100,background:false,backgroundColor:'#edddbb',padding:8,radius:8,shadow:false,shadowColor:'#332d28',shadowBlur:12,shadowX:3,shadowY:3};
    const LIMITS = {size:[12,240],lineHeight:[1,3],letterSpacing:[-2,30],opacity:[10,100],padding:[0,64],radius:[0,64],shadowBlur:[0,80],shadowX:[-40,40],shadowY:[-40,40]};
    const pendingEdits = new Set();
    const activeResizes = new Set();
    const editSessions = new WeakMap();
    const contexts = new WeakMap();
    let panel = null, context = null, selectedId = '', styleSession = null;
    const number = (value, min, max, fallback) => Number.isFinite(Number(value)) ? Math.max(min,Math.min(max,Number(value))) : fallback;
    const color = value => /^#[\da-f]{6}$/i.test(String(value || '')) ? value : '';
    const copy = value => JSON.parse(JSON.stringify(value));
    function normalize(node){
        const input = node.textStyle || {}, style = {...DEFAULT_STYLE};
        for(const [field,[min,max]] of Object.entries(LIMITS)) style[field] = number(input[field],min,max,DEFAULT_STYLE[field]);
        style.font = ['sans-serif','serif','monospace'].includes(input.font) ? input.font : DEFAULT_STYLE.font;
        style.weight = Number(input.weight) === 700 ? 700 : 400;
        style.align = ['left','center','right'].includes(input.align) ? input.align : 'left';
        style.color = color(input.color);
        style.backgroundColor = color(input.backgroundColor) || DEFAULT_STYLE.backgroundColor;
        style.shadowColor = color(input.shadowColor) || DEFAULT_STYLE.shadowColor;
        style.background = input.background === true;
        style.shadow = input.shadow === true;
        node.textStyle = style;
        node.text = String(node.text ?? '').slice(0,20000);
        node.w = number(node.w,80,4000,360);
        node.textWrapWidth = number(node.textWrapWidth,80,4000,node.w);
        return node;
    }
    function create(id,point){ return normalize({id,type:'text',x:point.x,y:point.y,w:360,text:'双击编辑文字'}); }
    function size(node){
        const s = node.textStyle || DEFAULT_STYLE, w = Number(node.w) || 360;
        const columns = Math.max(1,Math.floor((w - (s.padding || 0)*2) / (s.size || 32)));
        const rows = String(node.text || '').split('\n').reduce((sum,line)=>sum+Math.max(1,Math.ceil(line.length/columns)),0);
        return {w,h:Number(node.h) || Math.max(32,rows*(s.size || 32)*(s.lineHeight || 1.5)+(s.padding || 0)*2)};
    }
    function begin(node,ctx){return {node,before:copy(ctx.serialize(node)),transaction:ctx.begin('text-edit')};}
    function finish(session,ctx){
        if(!session) return;
        const after=copy(ctx.serialize(session.node));
        if(JSON.stringify(session.before)===JSON.stringify(after)) return;
        ctx.commit(session.transaction,{replacedNodes:[{id:session.node.id,before:session.before,after}]});
        ctx.save();
    }
    const CLASSIC_TEXT_BATCH_MEASURE_ENABLED = true;
    const renderSignatures=new WeakMap(),pendingMeasures=new Map();let measureFrame=0;
    function scheduleMeasure(node,el,ctx){
        if(!CLASSIC_TEXT_BATCH_MEASURE_ENABLED){measure(node,el,ctx);return;}
        pendingMeasures.set(el,{node,ctx});
        if(measureFrame)return;
        measureFrame=requestAnimationFrame(()=>{
            measureFrame=0;
            const readings=[];
            for(const [element,{node,ctx}] of pendingMeasures)if(element.isConnected)readings.push({node,ctx,w:Math.ceil(element.offsetWidth),h:Math.ceil(element.offsetHeight)});
            pendingMeasures.clear();
            for(const {node,ctx,w,h} of readings)if(node.w!==w||node.h!==h){node.w=w;node.h=h;ctx?.geometry(node.id);}
        });
    }
    function measure(node,el,ctx){
        pendingMeasures.delete(el);
        if(!el.isConnected) return;
        const w = Math.ceil(el.offsetWidth), h = Math.ceil(el.offsetHeight);
        if(node.w === w && node.h === h) return;
        node.w = w; node.h = h;
        ctx?.geometry(node.id);
    }
    function sync(node,el){
        normalize(node);
        const signature=JSON.stringify([node.text,node.textWrapWidth,node.textStyle]);
        if(CLASSIC_TEXT_BATCH_MEASURE_ENABLED&&renderSignatures.get(el)===signature)return;
        renderSignatures.set(el,signature);
        const s=node.textStyle, text=el.querySelector('.canvas-text-content');
        el.style.width='max-content';
        el.style.maxWidth=Math.max(node.textWrapWidth,s.padding*2+s.size)+'px';
        el.style.height='auto';
        el.style.padding=s.padding+'px';
        el.style.borderRadius=s.radius+'px';
        el.style.setProperty('--canvas-text-background',s.background?s.backgroundColor:'transparent');
        Object.assign(text.style,{fontFamily:s.font==='sans-serif'?'Inter,"Microsoft YaHei",sans-serif':s.font,fontSize:s.size+'px',fontWeight:s.weight,lineHeight:s.lineHeight,letterSpacing:s.letterSpacing+'px',textAlign:s.align,color:s.color || 'var(--text)',opacity:s.opacity/100,textShadow:s.shadow?`${s.shadowX}px ${s.shadowY}px ${s.shadowBlur}px ${s.shadowColor}99`:'none'});
        if(!text.isContentEditable && text.textContent!==node.text) text.textContent=node.text;
        el.querySelector('.canvas-text-label').textContent=`文字 · ${Math.round(s.size)} px`;
        scheduleMeasure(node,el,contexts.get(el));
    }
    function edit(node,el,ctx,selectAll=false){
        const text=el?.querySelector('.canvas-text-content');
        if(!text || text.isContentEditable) return;
        ctx.select(node.id);
        text.contentEditable='true';
        el.classList.add('text-editing');
        const button=el.querySelector('[data-text-edit]');
        button.textContent='完成编辑';
        editSessions.set(text,begin(node,ctx));
        text.focus({preventScroll:true});
        const selection=window.getSelection(), range=document.createRange();
        range.selectNodeContents(text);
        if(!selectAll) range.collapse(false);
        selection.removeAllRanges();selection.addRange(range);
    }
    function render(node,ctx){
        normalize(node);
        const el=document.createElement('div');
        el.className='node text-node';el.dataset.id=node.id;
        el.setAttribute('data-text-focus-ignore','');
        contexts.set(el,ctx);
        el.style.left=node.x+'px';el.style.top=node.y+'px';
        el.innerHTML='<span class="canvas-text-label"></span><button type="button" class="canvas-text-edit" data-text-edit>编辑文字</button><div class="canvas-text-content" role="textbox" aria-label="画布文字，双击编辑" aria-multiline="true" spellcheck="false" data-placeholder="输入文字"></div><button type="button" class="canvas-text-handle text-width-handle" aria-label="拖动调整换行宽度" title="调整换行宽度"></button><button type="button" class="canvas-text-handle text-scale-handle" aria-label="拖动等比缩放文字" title="等比缩放文字"></button>';
        const text=el.querySelector('.canvas-text-content'), button=el.querySelector('[data-text-edit]');
        sync(node,el);
        el.addEventListener('mousedown',event=>{
            event.stopPropagation();
            if(event.button!==0 || event.target.closest('button') || text.isContentEditable) return;
            ctx.startDrag(event,node);
        });
        el.addEventListener('click',event=>{event.stopPropagation();if(!text.isContentEditable && !event.target.closest('button'))ctx.select(node.id,event);});
        el.addEventListener('dblclick',event=>{if(event.target.closest('button'))return;event.stopPropagation();event.preventDefault();edit(node,el,ctx);});
        button.addEventListener('mousedown',event=>{event.preventDefault();event.stopPropagation();});
        button.addEventListener('click',event=>{event.stopPropagation();if(text.isContentEditable)text.blur();else edit(node,el,ctx);});
        text.addEventListener('input',()=>{node.text=text.innerText.slice(0,20000);measure(node,el,ctx);ctx.save();});
        text.addEventListener('compositionend',()=>{node.text=text.innerText.slice(0,20000);measure(node,el,ctx);ctx.save();});
        text.addEventListener('blur',()=>{
            if(!text.isContentEditable)return;
            node.text=text.innerText.slice(0,20000);text.contentEditable='false';el.classList.remove('text-editing');button.textContent='编辑文字';
            measure(node,el,ctx);finish(editSessions.get(text),ctx);editSessions.delete(text);
        });
        text.addEventListener('keydown',event=>{event.stopPropagation();if(event.key==='Escape' && !event.isComposing){event.preventDefault();text.blur();}});
        text.addEventListener('paste',event=>{event.preventDefault();event.stopPropagation();document.execCommand('insertText',false,event.clipboardData.getData('text/plain'));});
        el.addEventListener('dragstart',event=>event.preventDefault());
        el.querySelectorAll('.canvas-text-handle').forEach(handle=>{
            handle.addEventListener('pointerdown',event=>{
                if(event.button!==0)return;
                event.preventDefault();event.stopPropagation();text.blur();ctx.select(node.id);
                const session=begin(node,ctx), x=event.clientX, y=event.clientY, width=node.w, wrapWidth=node.textWrapWidth, font=node.textStyle.size, height=el.offsetHeight;
                const scale=ctx.scale(), corner=handle.classList.contains('text-scale-handle');
                activeResizes.add(node.id);handle.setPointerCapture(event.pointerId);
                const move=e=>{
                    const dx=(e.clientX-x)/scale,dy=(e.clientY-y)/scale;
                    if(corner){const ratio=Math.max(.1,1+(dx*width+dy*height)/(width*width+height*height));node.textStyle.size=number(font*ratio,12,240,font);node.textWrapWidth=number(wrapWidth*(node.textStyle.size/font),80,4000,wrapWidth);}
                    else node.textWrapWidth=number(width+dx,80,4000,width);
                    sync(node,el);measure(node,el,ctx);syncPanelValues(node);ctx.save();
                };
                const end=()=>{activeResizes.delete(node.id);handle.removeEventListener('pointermove',move);handle.removeEventListener('pointerup',end);handle.removeEventListener('pointercancel',end);measure(node,el,ctx);finish(session,ctx);};
                handle.addEventListener('pointermove',move);handle.addEventListener('pointerup',end);handle.addEventListener('pointercancel',end);
            });
        });
        return el;
    }
    function mounted(node,el,ctx){
        scheduleMeasure(node,el,ctx);
        if(!pendingEdits.delete(node.id))return;
        requestAnimationFrame(()=>{if(el.isConnected && ctx.isSelected(node.id))edit(node,el,ctx,true);});
    }
    function range(field,label,suffix=''){
        const [min,max]=LIMITS[field],step=['lineHeight'].includes(field)?'.1':'1';
        return `<label class="canvas-text-range"><span>${label}</span><input type="range" min="${min}" max="${max}" step="${step}" data-text-style="${field}" aria-label="${label}"><output data-text-value="${field}" data-unit="${suffix}"></output></label>`;
    }
    function ensurePanel(){
        if(panel)return;
        panel=document.createElement('aside');panel.id='canvasTextPanel';panel.className='canvas-text-panel editor-only';panel.hidden=true;
        panel.setAttribute('aria-label','文字样式');panel.setAttribute('data-canvas-no-zoom','');
        panel.innerHTML=`<header><strong>文字</strong><button type="button" data-text-action="close" aria-label="关闭文字样式">×</button></header>
            <div class="canvas-text-panel-body"><p class="canvas-text-tip">双击画布文字直接编辑 · Esc 完成</p>
            <section><div class="canvas-text-presets"><button type="button" data-text-action="tutorial">教程标注</button><button type="button" data-text-action="title">标题排版</button></div>
            <div class="canvas-text-fields"><label>字体<select data-text-style="font" aria-label="字体"><option value="sans-serif">默认黑体</option><option value="serif">宋体 / 衬线</option><option value="monospace">等宽字体</option></select></label><label>字号<input type="number" data-text-style="size" min="12" max="240" step="0.1" aria-label="字号"></label><button type="button" data-text-action="bold" aria-label="加粗" aria-pressed="false">B</button></div>
            <div class="canvas-text-align">${['left','center','right'].map((a,i)=>`<button type="button" data-text-align="${a}">${['左对齐','居中','右对齐'][i]}</button>`).join('')}</div>${range('lineHeight','行高')}${range('letterSpacing','字距','px')}</section>
            <section><div class="canvas-text-colors"><label>文字颜色<input type="color" data-text-style="color" aria-label="文字颜色"></label><button type="button" data-text-action="autoColor">跟随主题</button></div>${range('opacity','不透明','%')}</section>
            <section><div class="canvas-text-colors"><label class="canvas-text-check"><input type="checkbox" data-text-style="background">文字背景</label><input type="color" data-text-style="backgroundColor" aria-label="背景颜色"></div><div data-text-background-controls>${range('padding','内边距','px')}${range('radius','圆角','px')}</div></section>
            <section><div class="canvas-text-colors"><label class="canvas-text-check"><input type="checkbox" data-text-style="shadow">文字投影</label><input type="color" data-text-style="shadowColor" aria-label="投影颜色"></div><div data-text-shadow-controls>${range('shadowBlur','模糊','px')}${range('shadowX','水平','px')}${range('shadowY','垂直','px')}</div></section>
            <section class="canvas-text-actions"><button type="button" data-text-action="edit">编辑文字</button><button type="button" data-text-action="duplicate">复制</button><button type="button" data-text-action="delete">删除</button></section></div>`;
        document.getElementById('shell').append(panel);
        panel.addEventListener('mousedown',event=>event.stopPropagation());
        panel.addEventListener('keydown',event=>event.stopPropagation());
        panel.addEventListener('focusin',()=>{const node=context?.find(selectedId);if(node&&!styleSession)styleSession=begin(node,context);});
        panel.addEventListener('input',event=>{
            const field=event.target.dataset.textStyle,node=context?.find(selectedId);if(!field || !node)return;
            const control=event.target;
            if(control.type==='number' && (control.value==='' || !control.checkValidity()))return;
            if(!styleSession)styleSession=begin(node,context);
            node.textStyle[field]=control.type==='checkbox'?control.checked:['number','range'].includes(control.type)?Number(control.value):control.value;
            applyChange(node);
        });
        const commitStyle=()=>{const pending=styleSession;styleSession=null;finish(pending,context);};
        panel.addEventListener('change',commitStyle);panel.addEventListener('focusout',commitStyle);
        panel.addEventListener('click',event=>{
            const node=context?.find(selectedId);if(!node)return;
            const align=event.target.closest('[data-text-align]');
            const action=event.target.closest('[data-text-action]')?.dataset.textAction;
            if(!align && !action)return;
            commitStyle();
            if(action==='close'){panel.hidden=true;return;}
            if(action==='edit'){edit(node,context.element(node.id),context);return;}
            if(action==='duplicate'){context.duplicate(node);return;}
            if(action==='delete'){context.remove(node.id);return;}
            const session=begin(node,context),s=node.textStyle;
            if(align)s.align=align.dataset.textAlign;
            if(action==='bold')s.weight=s.weight===700?400:700;
            if(action==='autoColor')s.color='';
            if(action==='tutorial')Object.assign(s,{size:22,weight:700,color:'#795124',background:true,backgroundColor:'#edddbb',padding:12,radius:8,shadow:false});
            if(action==='title')Object.assign(s,{size:48,weight:700,color:'',background:false,letterSpacing:1,lineHeight:1.3,shadow:false});
            applyChange(node);finish(session,context);
        });
    }
    function applyChange(node){normalize(node);const el=context.element(node.id);if(el){sync(node,el);measure(node,el,context);}syncPanelValues(node);context.save();}
    function syncPanelValues(node){
        if(!panel || selectedId!==node.id)return;
        const s=node.textStyle;
        panel.querySelectorAll('[data-text-style]').forEach(control=>{
            const field=control.dataset.textStyle;
            if(control.type==='checkbox')control.checked=s[field];
            else if(document.activeElement!==control || !styleSession)control.value=field==='color'?(s.color || (document.documentElement.matches('.theme-dark,.studio-theme-dark')?'#f0eee9':'#332d28')):field==='size'?Math.round(s[field]*10)/10:s[field];
        });
        panel.querySelectorAll('[data-text-value]').forEach(out=>{out.textContent=(Math.round(s[out.dataset.textValue]*10)/10)+out.dataset.unit;});
        panel.querySelectorAll('[data-text-align]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.textAlign===s.align)));
        panel.querySelector('[data-text-action=bold]').setAttribute('aria-pressed',String(s.weight===700));
        panel.querySelector('[data-text-background-controls]').hidden=!s.background;
        panel.querySelector('[data-text-shadow-controls]').hidden=!s.shadow;
    }
    function selection(node,ctx){
        if(!node && !panel)return;
        ensurePanel();
        if(selectedId!==(node?.id || '')){const pending=styleSession;styleSession=null;finish(pending,context);}
        const changed=selectedId!==node?.id;context=ctx;selectedId=node?.id || '';
        if(!node){panel.hidden=true;return;}
        normalize(node);
        if(changed)panel.hidden=false;
        syncPanelValues(node);
    }
    document.fonts?.addEventListener('loadingdone',()=>{
        for(const el of document.querySelectorAll('.text-node[data-id]')){
            const ctx=contexts.get(el),node=ctx?.find?.(el.dataset.id);
            if(node)scheduleMeasure(node,el,ctx);
        }
    });
    window.CanvasTextNode={create,normalize,size,render,sync,mounted,selection,requestEdit:id=>pendingEdits.add(id),resizingIds:()=>[...activeResizes],isResizing:id=>activeResizes.has(id)};
})();
