(function(){
    'use strict';
    const TYPE='film-character-sheet',Core=window.CharacterSheetCore;
    const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
    const urlOf=item=>typeof item==='string'?item:item?.url||'';
    let editor=null;
    function normalize(node){
        if(node?.type!==TYPE) return node;
        node.characterSheet=Core.normalize(node.characterSheet);
        if(!node.characterSheet.views.length) node.characterSheet.views=[...Core.DEFAULT.views];
        node.characterSheetReferences=Array.from({length:4},(_,i)=>node.characterSheetReferences?.[i]?.url?node.characterSheetReferences[i]:null);
        node.generatedOutputs=Array.isArray(node.generatedOutputs)?node.generatedOutputs:[];
        node.running=Boolean(node.running);node.runError=String(node.runError||'');
        return node;
    }
    function inputPorts(){return [{role:'character',label:'主角色',title:'连接主角色参考图片'},...Array.from({length:3},(_,i)=>({role:`reference-${i+1}`,label:`补充参考 ${i+1}`,title:'可选部位参考；在全屏设计页选择其用途'}))];}
    function bodyHtml(node){
        normalize(node);
        const latest=urlOf(node.generatedOutputs.at(-1)),display=window.canvasDisplayMediaUrl?.(latest)||latest;
        return `<div class="cs-node"><div class="cs-node-preview">${latest?`<img src="${esc(display)}" alt="角色设定生成结果" loading="lazy">`:'<div class="cs-node-empty"><i data-lucide="contact-round"></i><span>设计角色，建立多角度参考</span></div>'}</div><div class="cs-node-status" role="status">${esc(node.running?'正在生成，完成后输出到输出组':node.runError|| (latest?'结果已输出到输出组':'尚未生成角色设定'))}</div><button type="button" class="cs-primary cs-design-button" data-character-design><i data-lucide="scan-face"></i><span>设计角色</span><i data-lucide="expand"></i></button></div>`;
    }
    function bind(root,node,context){
        root.querySelector('[data-character-design]')?.addEventListener('click',event=>{event.stopPropagation();open(node,context);});
    }
    function references(node,context){
        const connected=context.assets?.(node)||[];
        return Array.from({length:4},(_,i)=>{
            const role=i===0?'character':`reference-${i}`;
            const linked=connected.find(item=>(item.role===role||(!item.role&&i===0))&&item.ref?.url);
            return linked?{...linked.ref,connected:true}:node.characterSheetReferences[i];
        });
    }
    function paintGuide(canvas,compiled){
        const [width,height]=compiled.layout.canvas,scale=Math.min(1,2048/width,2048/height);
        canvas.width=Math.round(width*scale);canvas.height=Math.round(height*scale);
        const ctx=canvas.getContext('2d');ctx.fillStyle='#ffffff';ctx.fillRect(0,0,canvas.width,canvas.height);
        compiled.layout.panels.forEach(panel=>{
            const [nx,ny,nw,nh]=panel.rect,x=nx*canvas.width,y=ny*canvas.height,w=nw*canvas.width,h=nh*canvas.height,cx=x+w/2;
            ctx.save();ctx.beginPath();ctx.rect(x,y,w,h);ctx.clip();
            ctx.strokeStyle='#d9d9d9';ctx.lineWidth=1;ctx.strokeRect(x,y,w,h);ctx.fillStyle='#dbdbdb';
            const ellipse=(ex,ey,rx,ry)=>{ctx.beginPath();ctx.ellipse(ex,ey,Math.max(1,rx),Math.max(1,ry),0,0,Math.PI*2);ctx.fill();};
            if(panel.id.startsWith('body_')){
                const head=Math.min(w*.12,h*.065);ellipse(cx,y+h*.13,head,head*1.18);
                ctx.fillRect(cx-w*.16,y+h*.23,w*.32,h*.32);
                ctx.lineWidth=Math.max(3,w*.09);ctx.strokeStyle='#dbdbdb';ctx.lineCap='round';
                [-1,1].forEach(side=>{ctx.beginPath();ctx.moveTo(cx+side*w*.14,y+h*.26);ctx.lineTo(cx+side*w*.28,y+h*.56);ctx.moveTo(cx+side*w*.08,y+h*.54);ctx.lineTo(cx+side*w*.13,y+h*.92);ctx.stroke();});
                if(panel.id==='body_left'){ctx.beginPath();ctx.moveTo(cx+head*.7,y+h*.12);ctx.lineTo(cx+head*1.6,y+h*.15);ctx.lineTo(cx+head*.7,y+h*.17);ctx.fill();}
            } else if(panel.id.startsWith('face_')){
                const profile=['face_left','face_right'].includes(panel.id),direction=panel.id==='face_right'?-1:1;
                ellipse(cx,y+h*.36,w*(profile?.2:.26),h*.26);ellipse(cx,y+h*.89,w*.4,h*.25);
                if(profile){ctx.beginPath();ctx.moveTo(cx+direction*w*.17,y+h*.34);ctx.lineTo(cx+direction*w*.31,y+h*.4);ctx.lineTo(cx+direction*w*.17,y+h*.44);ctx.fill();}
            } else if(panel.id.startsWith('clothing_')){
                ctx.fillRect(x+w*.24,y+h*.12,w*.52,h*.75);
            } else {
                [0.13,.56].forEach(left=>{ctx.fillRect(x+w*left,y+h*.25,w*.3,h*.53);});
            }
            ctx.restore();
        });
    }
    async function prepare(node,context){
        normalize(node);
        const slots=references(node,context);
        if(!slots[0]?.url) throw new Error('请在设计页上传主角色图片，或连接画布中的主角色参考');
        const compiled=Core.compile(node.characterSheet,slots),refs=[];
        for(const entry of compiled.referencePlan){
            let ref=slots[entry.slot];
            if(entry.slot==='layout'){
                const canvas=document.createElement('canvas');paintGuide(canvas,compiled);
                const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
                if(!blob) throw new Error('布局参考图创建失败');
                ref=await context.upload(blob,'角色设定布局参考.png');
                if(!ref?.url) throw new Error('布局参考图上传失败');
            }
            refs.push({...ref,kind:'image',role:'reference',asset_index:entry.number,
                label:`Reference image ${entry.number}: ${entry.role}`,name:ref.name||`reference-${entry.number}.png`});
        }
        return {compiled,refs};
    }
    function changed(state,renderNode=false){
        state.context.onChange?.(state.node,{render:renderNode});
        state.dialog.querySelector('[data-cs-saved]').textContent='设置已保存到节点';
    }
    function setStatus(state,text,error=false){
        if(editor!==state)return;
        const status=state.dialog.querySelector('[data-cs-status]');status.textContent=text;status.classList.toggle('error',error);
    }
    function renderReferences(state){
        const slots=references(state.node,state.context),container=state.dialog.querySelector('[data-cs-references]');
        container.innerHTML=slots.map((ref,i)=>`<article class="cd-reference-slot ${ref?.url?'':'cd-reference-add'}" aria-label="${i===0?'主角色参考图槽位':`补充参考 ${i} 槽位`}">
            <div class="cd-reference-upload"><button type="button" class="${ref?.url?'cd-reference-preview':'cd-reference-empty'}" data-cs-upload="${i}" ${ref?.connected?'disabled':''} aria-label="${i===0?'上传主角色图片':`上传补充参考 ${i}`}">
                ${ref?.url?`<img src="${esc(state.context.resolveUrl?.(ref.url)||ref.url)}" alt="${i===0?'主角色':`补充参考 ${i}`}">`:`<span>＋</span><b>${i===0?'主角色参考':`补充参考 ${i}`}</b>`}</button>
                ${ref?.connected?'<span class="cd-reference-index">画布连接</span>':ref?.url?`<button type="button" class="cd-reference-remove" data-cs-remove="${i}" aria-label="${i===0?'移除主角色参考':`移除补充参考 ${i}`}">×</button>`:''}
            </div><div class="cd-reference-label">${i?`<select class="cs-reference-role" data-cs-role="${i-1}" aria-label="补充参考 ${i} 用途">${Object.entries(Core.ROLES).map(([value,label])=>`<option value="${value}" ${value===state.node.characterSheet.referenceRoles[i-1]?'selected':''}>${label}</option>`).join('')}</select>`:'<span class="cd-reference-type">主角色 · 必填</span>'}</div>
        </article>`).join('');
        state.dialog.querySelector('[data-cs-reference-count]').textContent=`${slots.filter(ref=>ref?.url).length} / 4`;
    }
    function refresh(state){
        if(editor!==state)return;
        const node=state.node,settings=node.characterSheet,slots=references(node,state.context),dialog=state.dialog;
        try{
            const compiled=Core.compile(settings,slots);state.compiled=compiled;
            const stage=dialog.querySelector('[data-cs-layout]');stage.style.aspectRatio=compiled.layout.canvas.join('/');stage.replaceChildren();
            const canvas=document.createElement('canvas');paintGuide(canvas,compiled);canvas.setAttribute('aria-label','角色设定布局预览');stage.append(canvas);
            const captions=dialog.querySelector('[data-cs-layout-labels]');captions.textContent=compiled.layout.panels.map(panel=>Core.VIEWS[panel.id][0]).join(' · ');
            dialog.querySelector('[data-cs-prompt]').textContent=compiled.prompt;
            dialog.querySelector('[data-cs-plan]').textContent=compiled.referencePlan.map(ref=>`图 ${ref.number} · ${ref.role==='character'?'主角色':ref.role==='layout'?'布局图':Core.ROLES[ref.role]}`).join(' → ');
            dialog.querySelector('[data-cs-size]').textContent=`${settings.views.length} 视图 · ${compiled.aspectRatio} · ${settings.resolution.toUpperCase()}`;
            dialog.querySelector('[data-cs-guide-note]').textContent=settings.useLayout?'布局图参与生成，仅提供位置与机位参考':'仅使用文字布局指令，不发送布局参考图';
        } catch(error){setStatus(state,error.message,true);state.compiled=null;}
        dialog.querySelectorAll('[data-cs-view]').forEach(input=>input.checked=settings.views.includes(input.dataset.csView));
        dialog.querySelectorAll('[data-cs-preset]').forEach(button=>button.classList.toggle('active',Core.PRESETS[button.dataset.csPreset].join()===settings.views.join()));
        const run=dialog.querySelector('[data-cs-generate]');run.disabled=node.running||state.pendingUploads>0||!slots[0]?.url||!state.compiled||!node.model;
        run.textContent=node.running?'正在生成…':state.pendingUploads>0?'参考图上传中…':'生成角色设定';
        const latest=urlOf(node.generatedOutputs.at(-1));
        if(latest!==state.lastLatest||!node.generatedOutputs.some(item=>urlOf(item)===state.selectedResultUrl)) state.selectedResultUrl=latest;
        state.lastLatest=latest;
        const selected=state.selectedResultUrl||latest,image=dialog.querySelector('[data-cs-result]');
        image.hidden=!selected;if(selected)image.src=state.context.resolveUrl?.(selected)||selected;
        dialog.querySelector('[data-cs-result-empty]').hidden=Boolean(latest);
        const download=dialog.querySelector('[data-cs-download]');download.hidden=!selected;if(selected)download.href=selected;
        const sheetExt=selected.split(/[?#]/)[0].match(/\.(png|jpe?g|webp|gif)$/i)?.[0]||'.png';
        const sheetName=()=>window.ShiyinResourceNaming?window.ShiyinResourceNaming.build({title:window.canvasResourceTitle?.(),ext:sheetExt}):'角色设定表'+sheetExt;
        download.download=sheetName();download.onclick=()=>{download.download=sheetName();};
        dialog.querySelector('[data-cs-result-info]').textContent=latest?'最近生成结果 · 已同步到画布输出组':'生成后自动进入画布输出组';
        dialog.querySelector('[data-cs-add-reference]').disabled=state.pendingUploads>0;
        if(node.running)setStatus(state,'正在生成，返回画布不会中断任务');
        else if(node.runError)setStatus(state,node.runError,true);
        dialog.querySelector('.cs-result-rail').hidden=!latest;
        dialog.querySelector('.cs-preview-shell').classList.toggle('has-results',Boolean(latest));
        dialog.querySelector('[data-cs-gallery]').innerHTML=node.generatedOutputs.slice().reverse().map((item,i)=>`<button type="button" data-cs-history="${esc(urlOf(item))}" aria-pressed="${urlOf(item)===selected}" aria-label="查看第 ${i+1} 个历史结果"><img src="${esc(state.context.resolveUrl?.(urlOf(item))||urlOf(item))}" alt="历史角色设定 ${i+1}"></button>`).join('');
    }
    function showPane(state,pane){
        state.dialog.querySelectorAll('[data-cs-pane]').forEach(el=>el.hidden=el.dataset.csPane!==pane);
        state.dialog.querySelectorAll('[data-cs-tab]').forEach(button=>{button.classList.toggle('active',button.dataset.csTab===pane);button.setAttribute('aria-selected',String(button.dataset.csTab===pane));});
    }
    function close(){
        if(!editor)return;
        const state=editor;editor=null;
        state.context.onChange?.(state.node,{render:true});state.dialog.close();state.dialog.remove();state.focus?.focus?.();
    }
    function open(node,context={}){
        if(editor?.node===node){editor.dialog.focus();return;}
        if(editor)close();normalize(node);
        const dialog=document.createElement('dialog');dialog.className='cs-editor';dialog.setAttribute('aria-label','角色设计器全屏设计页');
        const state={node,context,dialog,focus:document.activeElement,pendingUploads:0};editor=state;
        const settings=node.characterSheet,select=(field,label,options)=>`<label class="cd-field"><span>${label}</span><select data-cs-setting="${field}">${Object.entries(options).map(([value,text])=>`<option value="${value}" ${settings[field]===value?'selected':''}>${text}</option>`).join('')}</select></label>`;
        dialog.innerHTML=`
            <header class="cs-editor-header"><button type="button" class="cd-button cs-back" data-cs-close><i data-lucide="arrow-left"></i>返回画布</button><div class="cs-editor-title"><strong>角色设计器</strong><span data-cs-saved>设置随节点自动保存</span></div><span class="cs-header-size" data-cs-size></span></header>
            <div class="cs-editor-workspace"></div><input type="file" data-cs-file accept="image/png,image/jpeg,image/webp" hidden>
            <aside class="cd-brief cs-options" data-cs-controls><fieldset>
                <div class="cd-section-title"><h2>角色设定</h2><small>视图与造型</small></div>
                <div class="cs-presets">${Object.entries({five:'基础五视图',seven:'七视图 + 手足',turnaround:'全身三视图',head:'头部六视图',clothing:'服装前后',all:'全部 13 视图'}).map(([id,name])=>`<button type="button" class="cd-button" data-cs-preset="${id}">${name}</button>`).join('')}</div>
                <details class="cs-view-options"><summary>自定义视图</summary><div>${Object.entries(Core.VIEWS).map(([id,[name,description]])=>`<label title="${esc(description)}"><input type="checkbox" data-cs-view="${id}" ${settings.views.includes(id)?'checked':''}>${name}</label>`).join('')}</div></details>
                <hr class="cd-divider"><div class="cd-section-title"><h2>外观与布局</h2></div>
                ${select('style','渲染风格',Core.STYLES)}<label class="cd-check cs-guide-toggle"><input type="checkbox" data-cs-setting="useLayout" ${settings.useLayout?'checked':''}>使用布局参考图</label>
                <details class="cs-parts"><summary>部位要求与外观设置</summary>${Object.entries(Core.PARTS).map(([id,name])=>`<label class="cd-field"><span>${name}</span><textarea data-cs-part="${id}" maxlength="1000" placeholder="留空保持参考外观">${esc(settings.partPrompts[id]||'')}</textarea></label>`).join('')}${select('handState','双手',{reference:'跟随参考',bare:'裸手',gloved:'戴手套'})}${select('footwearState','鞋履',{reference:'跟随参考',shod:'穿鞋',unshod:'赤足'})}${select('clothingType','服装结构',{reference:'跟随参考',pants:'裤装',skirt_robe:'裙装 / 长袍'})}</details>
                <hr class="cd-divider"><div class="cd-section-title"><h2>生成设置</h2><small>使用已配置 API</small></div>
                <label class="cd-field"><span>图片平台</span><select data-cs-provider>${context.providerOptions?.(node)||''}</select></label>
                <label class="cd-field"><span>图片模型</span><select data-cs-model>${context.modelOptions?.(node)||''}</select></label>
                ${select('resolution','分辨率',{'1k':'1K','2k':'2K','4k':'4K'})}
                <p class="cd-muted">每次生成 1 张角色设定表，结果自动进入画布输出组。</p>
            </fieldset></aside>
            <section data-cs-content>
                <div class="cd-workspace-toolbar cs-preview-header"><div role="tablist" aria-label="角色设定预览"><button type="button" class="cd-button" role="tab" data-cs-tab="layout">布局预览</button><button type="button" class="cd-button" role="tab" data-cs-tab="result">生成结果</button><button type="button" class="cd-button" role="tab" data-cs-tab="prompt">生成指令</button></div><a class="cd-button cs-download" data-cs-download download="角色设定表.png" hidden>下载结果</a></div>
                <div class="cs-preview-shell"><div class="cs-preview-panes"><section class="cs-preview-area" data-cs-pane="layout"><div class="cs-paper" data-cs-layout></div><p class="cs-layout-labels" data-cs-layout-labels></p><p class="cd-muted" data-cs-guide-note></p></section>
                <section class="cs-preview-area" data-cs-pane="result" hidden><div class="cs-result-empty" data-cs-result-empty><i data-lucide="contact-round"></i><strong>角色设定生成结果</strong><span>在底部添加角色参考，选择视图后生成</span></div><img class="cs-result-image" data-cs-result alt="角色设定生成结果" hidden><p class="cd-muted" data-cs-result-info></p></section>
                <section class="cs-prompt-pane" data-cs-pane="prompt" hidden><div class="cd-section-title"><h2>生成指令与参考顺序</h2></div><p class="cd-muted" data-cs-plan></p><pre data-cs-prompt></pre><p class="cd-muted">生成后请检查人物身份、视角与造型细节。</p></section></div><aside class="cs-result-rail" aria-label="生成结果列表"><span>生成记录</span><div class="cs-history" data-cs-gallery></div></aside></div>
            </section>
            <section data-cs-dock aria-label="底部角色参考图区"><div class="cd-section-title"><h2>参考图</h2><div class="cd-actions"><small data-cs-reference-count>0 / 4</small><button type="button" class="cd-button" data-cs-add-reference>上传图片</button></div></div><div class="cd-reference-slots" data-cs-references></div></section>
            <footer data-cs-footer><div><small data-cs-status role="status" aria-live="polite">准备就绪</small><br><small>生成结果同步到画布节点与输出组</small></div><div class="cd-actions"><button type="button" class="cd-button primary" data-cs-generate>生成角色设定</button></div></footer>`;
        window.CreativeWorkspace.mount(dialog.querySelector('.cs-editor-workspace'),{
            brief:dialog.querySelector('[data-cs-controls]'),content:dialog.querySelector('[data-cs-content]'),
            references:dialog.querySelector('[data-cs-dock]'),footer:dialog.querySelector('[data-cs-footer]'),label:'角色设计工作台',
        });
        document.body.append(dialog);dialog.showModal();
        ['pointerdown','mousedown','click','wheel','keydown'].forEach(type=>dialog.addEventListener(type,event=>event.stopPropagation()));
        dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
        dialog.querySelector('[data-cs-close]').onclick=close;
        dialog.querySelector('[data-cs-references]').addEventListener('wheel',event=>{
            const strip=event.currentTarget;if(event.ctrlKey||strip.scrollWidth<=strip.clientWidth)return;
            if(Math.abs(event.deltaX)>Math.abs(event.deltaY))return;
            const before=strip.scrollLeft;strip.scrollLeft+=event.deltaY;
            if(strip.scrollLeft!==before)event.preventDefault();
        },{passive:false});
        dialog.querySelector('[data-cs-add-reference]').onclick=()=>{
            const empty=references(node,context).findIndex(ref=>!ref?.url);
            if(empty<0){setStatus(state,'参考图已满，可点击现有图片更换');return;}
            dialog.querySelector(`[data-cs-upload="${empty}"]`).click();
        };
        dialog.querySelectorAll('[data-cs-tab]').forEach(button=>button.onclick=()=>showPane(state,button.dataset.csTab));
        dialog.querySelectorAll('[data-cs-preset]').forEach(button=>button.onclick=()=>{node.characterSheet.views=[...Core.PRESETS[button.dataset.csPreset]];changed(state);refresh(state);});
        dialog.addEventListener('change',event=>{
            const target=event.target;
            if(target.matches('[data-cs-setting]'))node.characterSheet[target.dataset.csSetting]=target.type==='checkbox'?target.checked:target.value;
            else if(target.matches('[data-cs-view]')){
                const views=Object.keys(Core.VIEWS).filter(id=>dialog.querySelector(`[data-cs-view="${id}"]`).checked);
                if(!views.length){target.checked=true;setStatus(state,'请至少保留一个视图',true);return;}node.characterSheet.views=views;
            } else if(target.matches('[data-cs-role]'))node.characterSheet.referenceRoles[Number(target.dataset.csRole)]=target.value;
            else if(target.matches('[data-cs-provider]')){node.apiProvider=target.value;node.model=context.defaultModel?.(target.value)||'';dialog.querySelector('[data-cs-model]').innerHTML=context.modelOptions?.(node)||'';}
            else if(target.matches('[data-cs-model]'))node.model=target.value;
            else return;
            changed(state);refresh(state);
        });
        dialog.addEventListener('input',event=>{if(!event.target.matches('[data-cs-part]'))return;node.characterSheet.partPrompts[event.target.dataset.csPart]=event.target.value;changed(state);refresh(state);});
        let uploadSlot=0;
        dialog.addEventListener('click',event=>{
            const upload=event.target.closest('[data-cs-upload]'),remove=event.target.closest('[data-cs-remove]'),history=event.target.closest('[data-cs-history]');
            if(upload){uploadSlot=Number(upload.dataset.csUpload);dialog.querySelector('[data-cs-file]').click();}
            if(remove){node.characterSheetReferences[Number(remove.dataset.csRemove)]=null;changed(state);renderReferences(state);refresh(state);}
            if(history){state.selectedResultUrl=history.dataset.csHistory;refresh(state);showPane(state,'result');}
        });
        dialog.querySelector('[data-cs-file]').onchange=async event=>{
            const file=event.target.files[0],slot=uploadSlot;if(!file)return;
            state.pendingUploads++;refresh(state);
            try{
                if(file.size>12*1024*1024)throw new Error('单张参考图片不能超过 12 MiB');
                if(!['image/png','image/jpeg','image/webp'].includes(file.type))throw new Error('请使用 PNG、JPG 或 WebP 图片');
                setStatus(state,'正在上传参考图片…');
                const ref=await context.upload(file,file.name);if(!ref?.url)throw new Error('图片上传失败');
                node.characterSheetReferences[slot]={url:ref.url,name:ref.name||file.name};changed(state);
                if(editor===state){renderReferences(state);refresh(state);setStatus(state,'参考图片已保存');}
            }catch(error){setStatus(state,error.message,true);}finally{event.target.value='';state.pendingUploads--;refresh(state);}
        };
        dialog.querySelector('[data-cs-generate]').onclick=async()=>{
            if(node.running||state.pendingUploads>0)return;
            try{await context.run?.(node);if(editor===state){refresh(state);if(!node.runError){showPane(state,'result');setStatus(state,'生成完成，结果已同步到输出组');}}}
            catch(error){setStatus(state,error.message,true);}
        };
        renderReferences(state);refresh(state);showPane(state,node.generatedOutputs.length?'result':'layout');
        window.lucide?.createIcons?.({root:dialog});
    }
    function sync(node){if(editor?.node===node)refresh(editor);}
    window.CanvasCharacterSheet={TYPE,normalize,inputPorts,bodyHtml,bind,prepare,references,paintGuide,open,close,sync};
})();
