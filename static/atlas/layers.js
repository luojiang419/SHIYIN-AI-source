/* 图层拖动在浏览器实时预览，最终像素与修订由正式文档接口保存。 */
(()=>{
  'use strict';
  const host=window.atlasLocalHost,editor=window.atlasLocalEditor;if(!host||!editor)return;
  const q=s=>document.querySelector(s),escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const area=q('#canvasArea'),art=q('#artboard');
  const preview=window.createAtlasLayerPreview?.(art);
  const dock=document.createElement('div');dock.id='atlasLayersDock';dock.className='atlas-layers-dock';
  dock.innerHTML=`<button class="atlas-layers-handle" id="atlasLayersHandle" aria-label="图层" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 16l9 5 9-5"/></svg><small>图层</small><b id="atlasLayerCount">0</b></button><section class="atlas-layers-panel" aria-label="图层面板"><header><b>图层</b></header><div class="atlas-edit-controls"><details id="atlasControls"><summary>分组生成参数</summary><label>并发请求 <select id="atlasConcurrency"><option>4</option><option>3</option><option>2</option><option>1</option></select></label><p>每组最多六框、六张替换参考图；各组从同一原图生成，完成后审阅并应用。</p></details><div id="atlasPlan"></div><p id="atlasLayerNotice" role="status"></p><div class="atlas-row"><button id="atlasGenerate">分组生成</button><button id="atlasCancel" hidden>取消生成</button><button id="atlasExport">导出 PNG</button></div></div><div class="atlas-layer-actions"><button id="atlasApplyAll">应用全部候选</button><button id="atlasShowComposite">查看全部效果</button><button id="atlasHideAll">全部隐藏</button></div><div class="atlas-edit-mask-tools"><button id="atlasMaskToggle">预览蒙版</button><button id="atlasEllipse">椭圆</button><button id="atlasRectangle">矩形</button><button id="atlasBrush" aria-pressed="false">画笔减选</button><button id="atlasImportMask">导入蒙版</button><button id="atlasImportResult">导入结果</button></div><div class="atlas-layer-list" id="atlasLayers"></div><div class="atlas-layer-base"><b>▧ 原始底图 · 锁定</b><span id="atlasPixelQA">蒙版外 0 px</span></div><div class="atlas-layer-foot">上方图层覆盖下方 · 每框独立蒙版<br>图层及蒙版自动保存 · 候选明确应用</div></section>`;
  area.append(dock);
  for(const type of ['pointerdown','wheel'])dock.addEventListener(type,e=>e.stopPropagation());
  const upload=document.createElement('input');upload.type='file';upload.accept='image/png,image/jpeg,image/webp';upload.hidden=true;dock.append(upload);
  const maskCanvas=document.createElement('canvas');maskCanvas.id='atlasLayerMask';maskCanvas.className='atlas-edit-canvas atlas-edit-mask';maskCanvas.hidden=true;art.append(maskCanvas);
  let documentId='',local=null,configs=[],selected='',chain=Promise.resolve(),pending=0,pendingDocument='',batchRunning=false,maskVisible=false,brush=false,painting=false,rawMask=null,maskEpoch=0,last=null,importKind='',importSlot='',importDocument='';
  const note=message=>{q('#atlasLayerNotice').textContent=message;};
  const fail=error=>{note(error.message);host.notify(error.message);};
  const config=sid=>configs.find(c=>c.slot_id===sid);
  let sliderDrag=false,sliderDirty=false;
  const latest=sid=>(local?.candidates||[]).find(c=>c.slot_id===sid&&c.status==='succeeded'&&!c.stale);
  const eyeIcon=visible=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>${visible?'':'<path d="m3 3 18 18"/>'}</svg>`;
  const actionable=sid=>{const c=latest(sid);return c&&local.active?.[sid]!==c.id?c:null;};
  function layerCopy(c){
    const candidate=latest(c.slot_id),active=local?.active?.[c.slot_id];
    const result=(local?.candidates||[]).find(item=>item.id===active)||candidate;
    const prompt=String(result?.draft?.prompt||'').replace(/\s+/g,' ').trim();
    const draft=local?.drafts?.[c.slot_id],draftPrompt=String(draft?.prompt||'').replace(/\s+/g,' ').trim();
    const waiting=!!(draftPrompt||draft?.references?.length)&&!candidate;
    // 旧分组结果只保存过槽位名，不把该占位名称继续当作操作描述。
    const operation=waiting?'待生成 · '+(draftPrompt||'按参考图替换'):result?.manual?'导入结果':result?.batch_job_id
      ?'分组生成'+(prompt&&!prompt.startsWith('分组生成 · ')?' · '+prompt:'')
      :result?'局部编辑'+(prompt?' · '+prompt:''):'等待编辑';
    const chars=Array.from(operation),brief=chars.length>36?chars.slice(0,36).join('')+'…':operation;
    const status=waiting?(active?'已应用 · 新修改待分组生成':'修改已保存，待分组生成'):candidate&&candidate.id!==active?(active?'已叠加 · 新候选待应用':'候选已生成，待应用'):active?'已应用':'尚未生成结果';
    return {result,operation,brief,status:c.visible?status:'已隐藏 · '+status};
  }
  async function api(id,path,method='GET',body){
    const options={method,signal:AbortSignal.timeout(45000)};
    if(body instanceof FormData)options.body=body;else if(body!==undefined){options.headers={'Content-Type':'application/json'};options.body=JSON.stringify(body);}
    const response=await fetch('/api/atlas/documents/'+id+'/local'+path,options),data=await response.json();
    if(!response.ok)throw Error(typeof data.detail==='string'?data.detail:JSON.stringify(data.detail));return data;
  }
  function sync(){
    const id=host.getDocument()?.document_id;if(!id)return;
    if(id!==documentId){documentId=id;configs=[];sliderDrag=false;sliderDirty=false;preview?.reset();stopBrush();maskVisible=false;maskCanvas.hidden=true;}
    local=editor.getState();if(!local)return;
    selected=host.selectedSlotId();
    if(!sliderDrag&&!sliderDirty&&(!pending||pendingDocument!==id)){configs=host.getSlots().map((s,i)=>({slot_id:'SLOT_'+s.id,visible:true,opacity:100,mask_kind:'candidate',mask_id:null,...local.layers?.['SLOT_'+s.id],order:local.layers?.['SLOT_'+s.id]?.order??i})).sort((a,b)=>a.order-b.order);}
    render();preview?.update(host.getDocument(),local,configs);if(maskVisible&&!painting)loadMask().catch(fail);
  }
  function enqueue(task,id=documentId){
    const result=chain.catch(()=>{}).then(async()=>{if(host.getDocument()?.document_id!==id)throw Error('设计图已切换，请在对应设计图继续操作');await host.saveDocument();if(host.getDocument()?.document_id!==id)throw Error('设计图已切换，请在对应设计图继续操作');return task(id);});
    chain=result;result.catch(fail);return result;
  }
  function accept(id,value){editor.acceptState(id,value);if(id===documentId)local=value;}
  function saveConfig(){
    const id=documentId,layers=configs.map(c=>({slot_id:c.slot_id,visible:c.visible,opacity:c.opacity,mask_kind:c.mask_kind,mask_id:c.mask_id}));if(pendingDocument!==id){pendingDocument=id;pending=0;}pending++;
    const result=enqueue(async id=>{try{const value=await api(id,'/layers','PUT',{expected_revision:editor.getState(id).revision,layers});accept(id,value);}catch(error){await editor.reload(id);throw error;}});
    result.then(()=>{if(pendingDocument===id)pending--;sync();},()=>{if(pendingDocument===id)pending--;sync();});
    return result;
  }
  function render(){
    const list=q('#atlasLayers'),scroll=list.scrollTop,slots=host.getSlots();q('#atlasLayerCount').textContent=slots.length;
    preview?.paint(configs);
    if(!sliderDrag&&!sliderDirty)list.innerHTML=[...configs].reverse().map(c=>{
      const slot=slots.find(s=>'SLOT_'+s.id===c.slot_id);if(!slot)return '';
      const copy=layerCopy(c),active=local?.active?.[c.slot_id],title=slot.id+' · '+copy.operation;
      const thumbnail=copy.result?.thumbnail_url||copy.result?.preview_url;
      return `<article class="atlas-edit-layer${c.slot_id===selected?' selected':''}" data-id="${c.slot_id}" tabindex="0" aria-label="${escape('图层 '+title)}"><div class="layer-row"><button class="eye" data-action="eye" title="${c.visible?'隐藏':'显示'}这次修改" aria-label="${c.visible?'隐藏':'显示'}图层 ${slot.id}" aria-pressed="${c.visible}">${eyeIcon(c.visible)}</button><span class="layer-thumb">${thumbnail?`<img src="${escape(thumbnail)}" alt="区域 ${slot.id}">`:'<span class="layer-number">'+slot.id+'</span>'}${copy.result?'<i class="layer-done" aria-hidden="true">✓</i>':''}</span><div class="layer-copy"><b title="${escape(title)}">${slot.id} · ${escape(copy.brief)}</b><small title="${escape(copy.status)}">${escape(copy.status)}</small></div><button class="layer-delete" data-action="delete" title="删除标定及这层效果，可撤销" aria-label="删除标定 ${slot.id}">×</button></div>${c.slot_id===selected?`<div class="layer-edit"><button data-action="up" aria-label="上移图层" ${configs.indexOf(c)===configs.length-1?'disabled':''}>↑</button><button data-action="down" aria-label="下移图层" ${configs.indexOf(c)===0?'disabled':''}>↓</button><input type="range" min="0" max="100" value="${c.opacity}" aria-label="图层透明度"><output>${c.opacity}%</output><button data-action="apply" ${actionable(c.slot_id)?'':'disabled'}>应用</button><button data-action="revert" ${active?'':'disabled'} aria-label="清除此处图层结果">清除效果</button></div>`:''}</article>`;
    }).join('');
    list.scrollTop=scroll;q('#atlasApplyAll').disabled=!configs.some(c=>actionable(c.slot_id));q('#atlasGenerate').disabled=batchRunning;q('#atlasCancel').hidden=!batchRunning;
    q('#atlasHideAll').textContent=configs.some(c=>c.visible)?'全部隐藏':'全部显示';
    q('#atlasPixelQA').textContent=`蒙版外 ${local?.qa?.changed_outside||0} px`;
    const groups=[];let current=[],refs=0;for(const s of slots){const sid='SLOT_'+s.id,d=local?.drafts?.[sid],count=d?.references?.length||(state.files[slots.indexOf(s)]?1:0);if(!count&&!d?.prompt?.trim())continue;if(current.length&&(current.length===6||refs+count>6)){groups.push({ids:current,refs});current=[];refs=0;}current.push(s.id);refs+=count;}if(current.length)groups.push({ids:current,refs});
    q('#atlasPlan').innerHTML=groups.length?`<b>${groups.reduce((n,g)=>n+g.ids.length,0)} 个图层 · ${groups.length} 次请求（最多6层/组）</b>`+groups.map((g,i)=>`<span>请求 ${i+1}：${g.ids.join(' / ')} <small>· ${g.refs} 参考</small></span>`).join(''):'先保存图层修改或上传替换参考图，再分组生成';
  }
  async function applyCandidates(ids){await enqueue(async id=>{const value=await api(id,'/layers/apply','POST',{expected_revision:editor.getState().revision,candidate_ids:ids});accept(id,value);window.AtlasWorkspace?.showComposite(false);note('已叠加显示选定图层；可用左侧小眼睛切换效果。');});}
  q('#atlasLayers').addEventListener('click',e=>{const item=e.target.closest('article');if(!item)return;const c=config(item.dataset.id),action=e.target.closest('[data-action]')?.dataset.action;if(!c)return;
    if(!action&&!e.target.closest('input,button')){const index=slots.findIndex(s=>'SLOT_'+s.id===c.slot_id);if(index>=0){focusSlotFromCard(index);const box=art.querySelector('.hotspot.active')?.getBoundingClientRect()||art.getBoundingClientRect();editor.open(c.slot_id,box.left+box.width/2,box.bottom).catch(fail);}return;}
    if(action==='eye'){c.visible=!c.visible;render();saveConfig();}
    if(action==='up'||action==='down'){const i=configs.indexOf(c),j=i+(action==='up'?1:-1);if(j<0||j>=configs.length)return;[configs[i],configs[j]]=[configs[j],configs[i]];render();saveConfig();}
    if(action==='apply'){const candidate=actionable(c.slot_id);if(candidate)applyCandidates([candidate.id]).catch(()=>{});}
    if(action==='delete')enqueue(()=>host.deleteSlot(c.slot_id)).catch(()=>{});
    if(action==='revert')enqueue(async id=>accept(id,await api(id,'/revert/'+c.slot_id,'POST',{expected_revision:editor.getState().revision}))).catch(()=>{});
  });
  q('#atlasLayers').addEventListener('keydown',e=>{if(e.target.matches('article')&&['Enter',' '].includes(e.key)){e.preventDefault();e.target.click();}});
  q('#atlasLayers').addEventListener('pointerdown',e=>{if(e.target.matches('input[type=range]'))sliderDrag=true;});
  function finishSlider(){sliderDrag=false;if(sliderDirty){sliderDirty=false;saveConfig();}}
  for(const type of ['pointerup','pointercancel'])document.addEventListener(type,()=>{if(sliderDrag)finishSlider();},true);
  window.addEventListener('blur',finishSlider);
  q('#atlasLayers').addEventListener('input',e=>{if(!e.target.matches('input[type=range]'))return;const c=config(e.target.closest('article').dataset.id);if(!c)return;c.opacity=Number(e.target.value);sliderDirty=true;e.target.nextElementSibling.textContent=c.opacity+'%';preview?.paint(configs);});
  q('#atlasLayers').addEventListener('change',e=>{if(e.target.matches('input[type=range]'))finishSlider();});
  q('#atlasApplyAll').onclick=()=>{const ids=configs.map(c=>actionable(c.slot_id)?.id).filter(Boolean);if(ids.length)applyCandidates(ids).catch(()=>{});};
  q('#atlasShowComposite').onclick=()=>window.AtlasWorkspace?.showComposite();
  q('#atlasHideAll').onclick=()=>{const visible=configs.some(c=>c.visible);configs.forEach(c=>c.visible=!visible);q('#atlasHideAll').textContent=visible?'全部显示':'全部隐藏';render();saveConfig();};
  q('#atlasGenerate').onclick=async()=>{const id=documentId;try{await chain;if(documentId!==id)throw Error('设计图已切换，请在对应设计图生成');await host.runBatch({concurrency:Number(q('#atlasConcurrency').value)});}catch(error){fail(error);}};
  q('#atlasCancel').onclick=()=>host.cancelBatch().catch(fail);
  q('#atlasExport').onclick=()=>enqueue(async id=>{await editor.flushAll();const value=await api(id,'');accept(id,value);const a=document.createElement('a');a.href=value.export_url;a.download='atlas-layers.png';a.click();}).catch(()=>{});
  async function decode(url){const picture=new Image();picture.src=url;await picture.decode();return picture;}
  async function loadMask(){
    const c=config(selected),slot=slots.find(s=>'SLOT_'+s.id===selected);if(!c||!slot)return;const token=++maskEpoch,id=documentId;
    const doc=host.getDocument();
    const surface=document.createElement('canvas');surface.width=doc.width;surface.height=doc.height;const ctx=surface.getContext('2d');
    const active=(local?.candidates||[]).find(v=>v.id===local.active?.[selected]);
    const uri=c.mask_id?c.mask_url:c.mask_kind==='candidate'?active?.alpha_url:null;
    if(uri)ctx.drawImage(await decode(uri),0,0);else{ctx.fillStyle='white';ctx.beginPath();if(c.mask_kind==='ellipse')ctx.ellipse(slot.x+slot.w/2,slot.y+slot.h/2,slot.w/2,slot.h/2,0,0,Math.PI*2);else ctx.rect(slot.x,slot.y,slot.w,slot.h);ctx.fill();}
    if(token!==maskEpoch||id!==documentId)return;rawMask=surface;drawMask();
  }
  function drawMask(){
    if(!rawMask)return;maskCanvas.width=rawMask.width;maskCanvas.height=rawMask.height;const ctx=maskCanvas.getContext('2d'),data=rawMask.getContext('2d').getImageData(0,0,rawMask.width,rawMask.height),slot=slots.find(s=>'SLOT_'+s.id===selected);if(!slot)return;
    for(let y=0;y<data.height;y++)for(let x=0;x<data.width;x++){const i=(y*data.width+x)*4,inside=x>=slot.x&&y>=slot.y&&x<slot.x+slot.w&&y<slot.y+slot.h&&!slots.some(s=>(s.ai?.protected_boxes||[]).some(([px,py,pw,ph])=>x>=px&&y>=py&&x<px+pw&&y<py+ph));data.data[i+3]=inside?Math.round(data.data[i]*data.data[i+3]/255*.55):0;data.data[i]=160;data.data[i+1]=210;data.data[i+2]=120;}ctx.putImageData(data,0,0);maskCanvas.hidden=!maskVisible;
  }
  function stopBrush(){brush=false;painting=false;area.classList.remove('atlas-mask-paint');q('#atlasBrush')?.setAttribute('aria-pressed','false');}
  q('#atlasMaskToggle').onclick=()=>{maskVisible=!maskVisible;maskCanvas.hidden=!maskVisible;if(maskVisible)loadMask().catch(fail);else stopBrush();};
  for(const [id,kind] of [['atlasEllipse','ellipse'],['atlasRectangle','rectangle']])q('#'+id).onclick=()=>{const c=config(selected);if(!c)return;stopBrush();c.mask_kind=kind;c.mask_id=null;maskVisible=true;loadMask().catch(fail);render();saveConfig();};
  q('#atlasBrush').onclick=async()=>{try{if(brush){stopBrush();return;}window.AtlasWorkspace?.stopMotion();if(area.classList.contains('local-mask-painting'))throw Error('请先完成局部编辑蒙版，再编辑图层蒙版');maskVisible=true;await loadMask();brush=true;area.classList.add('atlas-mask-paint');q('#atlasBrush').setAttribute('aria-pressed','true');}catch(error){fail(error);}};
  function paint(e){if(!rawMask)return;const r=art.getBoundingClientRect(),x=(e.clientX-r.left)/r.width*rawMask.width,y=(e.clientY-r.top)/r.height*rawMask.height,ctx=rawMask.getContext('2d');ctx.strokeStyle='black';ctx.fillStyle='black';ctx.lineWidth=20;ctx.lineCap='round';ctx.beginPath();ctx.moveTo(last?.x??x,last?.y??y);ctx.lineTo(x,y);ctx.stroke();ctx.beginPath();ctx.arc(x,y,10,0,Math.PI*2);ctx.fill();last={x,y};drawMask();}
  area.addEventListener('pointerdown',e=>{if(!brush||!rawMask||e.button!==0||area.classList.contains('atlas-version-mode')||e.target.closest('.view-controls'))return;e.preventDefault();e.stopImmediatePropagation();painting=true;last=null;area.setPointerCapture(e.pointerId);paint(e);},true);
  area.addEventListener('pointermove',e=>{if(!painting)return;e.preventDefault();e.stopImmediatePropagation();paint(e);},true);
  async function persistMask(surface,sid,documentAtStart=documentId){const blob=await new Promise(resolve=>surface.toBlob(resolve,'image/png'));await enqueue(async id=>{const body=new FormData();body.append('image',blob,'mask.png');body.append('expected_revision',editor.getState(id).revision);accept(id,await api(id,'/layers/'+sid+'/mask','POST',body));},documentAtStart);}
  function endPaint(e){if(!painting)return;painting=false;last=null;if(area.hasPointerCapture(e.pointerId))area.releasePointerCapture(e.pointerId);e.stopImmediatePropagation();persistMask(rawMask,selected).catch(()=>{});}
  area.addEventListener('pointerup',endPaint,true);area.addEventListener('pointercancel',endPaint,true);
  q('#atlasImportMask').onclick=()=>{importKind='mask';importSlot=selected;importDocument=documentId;upload.accept='image/png';upload.click();};
  q('#atlasImportResult').onclick=()=>{importKind='import';importSlot=selected;importDocument=documentId;upload.accept='image/png,image/jpeg,image/webp';upload.click();};
  upload.onchange=()=>{const file=upload.files[0],kind=importKind,sid=importSlot,idAtStart=importDocument;upload.value='';if(!file||!sid)return;enqueue(async id=>{const body=new FormData();body.append('image',file);body.append('expected_revision',editor.getState().revision);const value=await api(id,'/layers/'+sid+'/'+kind,'POST',body);if(kind==='mask')accept(id,value);else await editor.reload(id);note(kind==='mask'?'蒙版已保存，保护区始终优先。':'结果已导入候选，请审阅后应用。');},idAtStart).catch(()=>{});};
  document.addEventListener('atlas-local-updated',sync);document.addEventListener('slot-selected',()=>{stopBrush();sync();});document.addEventListener('atlas-document-changed',()=>{stopBrush();maskVisible=false;maskCanvas.hidden=true;rawMask=null;maskEpoch++;sync();});
  document.addEventListener('atlas-batch-status',e=>{batchRunning=!!e.detail.running;note(e.detail.message||'');sync();});
  const ready=setInterval(()=>{if(editor.getState()){clearInterval(ready);sync();}},100);
  window.AtlasLayers={isPainting:()=>brush,flush:()=>{finishSlider();return chain;},snapshot:()=>({documentId,configs:structuredClone(configs),pending,revision:local?.revision,preview:preview?.snapshot()})};
})();
