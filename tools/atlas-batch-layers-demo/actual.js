/* 只注入隔离服务提供的真实 Atlas 页面；不修改任何正式前端源码。 */
(() => {
  'use strict';
  const q=s=>document.querySelector(s),host=window.atlasLocalHost,core=window.AtlasBatch;
  if(!host)return;
  const ds={doc:null,base:null,sourceURI:'',layers:[],jobs:[],run:null,epoch:0,selected:null,mask:false,paint:null,pinned:false,open:false,loading:0};
  const savedDocuments=new Map(),esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const notify=message=>host.notify(message),num=n=>String(n).padStart(2,'0');
  const statusNames={queued:'等待',running:'生成中',ready:'待应用',failed:'失败',cancelled:'取消'};
  const art=q('#artboard'),area=q('#canvasArea'),editor=q('#atlasLocalPanel');
  // 首次进入不铺满标定色块，仍可通过原遮罩菜单手动开启。
  state.maskMode='off';refreshMaskPreview();
  let editorHeight=148,editorManual=false,editorSlot='',editorReflow=0;
  editor.classList.add('demo-region-editor');
  function editorSize(){const bounds=area.getBoundingClientRect(),minimum=q('#atlasLocalRefs').children.length?184:144,maxHeight=Math.max(minimum,Math.min(360,(bounds.height-102)*.48));editor.style.setProperty('--demo-editor-max-height',maxHeight+'px');editor.style.setProperty('--demo-editor-width',Math.max(180,Math.min(320,bounds.width-96))+'px');return{width:Math.max(180,Math.min(320,bounds.width-96)),height:editor.hidden?Math.min(editorHeight,maxHeight):editor.getBoundingClientRect().height};}
  function placeEditorBelow(){
    if(editor.hidden||editorManual)return;const slot=slots[state.selected];if(!slot)return;
    const bounds=area.getBoundingClientRect(),board=art.getBoundingClientRect(),size=editorSize(),scale=board.width/canvas.width;
    const center=board.left+(slot.x+slot.w/2)*scale,bottom=board.top+(slot.y+slot.h)*scale;
    const left=Math.max(bounds.left+12,Math.min(bounds.right-size.width-68,center-size.width/2)),top=Math.max(bounds.top+12,Math.min(bounds.bottom-size.height-58,bottom+16));
    if(Math.abs((parseFloat(editor.style.left)||0)-left)>.1)editor.style.left=left+'px';if(Math.abs((parseFloat(editor.style.top)||0)-top)>.1)editor.style.top=top+'px';
  }
  function reflowEditor(){cancelAnimationFrame(editorReflow);editorReflow=requestAnimationFrame(()=>{if(editor.hidden){editorManual=false;return;}const height=editorSize().height,changed=Math.abs(height-editorHeight)>4;editorHeight=height;if(changed&&focusActive&&!editorManual)fitSlotFromCard(state.selected);placeEditorBelow();});}
  editor.querySelector('header').addEventListener('pointerdown',e=>{if(e.button===0&&!e.target.closest('button'))editorManual=true;});
  new ResizeObserver(reflowEditor).observe(editor);new MutationObserver(reflowEditor).observe(editor,{attributes:true,attributeFilter:['hidden']});
  const workspace=q('#workspace'),inspector=q('.inspector');inspector.id='demoInspector';
  const sidebar=document.createElement('aside');sidebar.id='demoSharedSidebar';sidebar.className='panel';sidebar.setAttribute('aria-label','编辑工具侧栏');sidebar.innerHTML='<section id="demoSidebarBody" hidden><header id="demoSidebarHeader"><b id="demoSidebarTitle"></b><div><button id="demoSidebarPin" class="icon-btn" type="button" aria-label="固定侧栏" aria-pressed="false" title="固定侧栏">固定 ♧</button></div></header><div id="demoSidebarContent"></div></section><nav id="demoSidebarRail" aria-label="右侧工具"></nav>';workspace.append(sidebar);workspace.classList.add('demo-shared-sidebar');
  const sidebarBody=q('#demoSidebarBody'),sidebarContent=q('#demoSidebarContent'),sidebarRail=q('#demoSidebarRail');let sidebarView=null;
  const slotPanel=q('.slot-panel');slotPanel.id='demoSlotsPane';sidebarContent.append(slotPanel,inspector);slotPanel.hidden=true;inspector.hidden=true;
  const slotsToggle=document.createElement('button');slotsToggle.id='demoSlotsHandle';slotsToggle.className='atlas-layers-handle';slotsToggle.type='button';slotsToggle.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/></svg><small>槽位</small><b id="demoSlotsCount">0</b>';sidebarRail.append(slotsToggle);
  const inspectorToggle=document.createElement('button');inspectorToggle.id='demoInspectorToggle';inspectorToggle.className='atlas-layers-handle atlas-inspector-handle';inspectorToggle.type='button';inspectorToggle.setAttribute('aria-controls',inspector.id);inspectorToggle.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16M8 3v6M16 9v6M10 15v6"/></svg><small>标定<br>属性</small>';sidebarRail.append(inspectorToggle);
  inspectorToggle.addEventListener('pointerdown',e=>e.stopPropagation());inspectorToggle.addEventListener('wheel',e=>e.stopPropagation());
  const inspectorClose=document.createElement('button');inspectorClose.id='demoInspectorClose';inspectorClose.className='icon-btn';inspectorClose.type='button';inspectorClose.textContent='收起 ›';inspectorClose.setAttribute('aria-label','收起右侧面板');q('#demoSidebarHeader>div').append(inspectorClose);
  inspectorToggle.onclick=()=>setSidebar('properties',{toggle:true});inspectorClose.onclick=()=>{const button=sidebarButtons[sidebarView];setSidebar(null);button?.focus();};
  for(const button of [inspectorToggle,inspectorClose])button.addEventListener('keydown',e=>{if(e.code==='Space')e.stopPropagation();});
  function fitSlotFromCard(index){
    const slot=slots[index];if(!slot||!state.fitWidth||!slot.w||!slot.h)return;
    const bounds=area.getBoundingClientRect(),right=bounds.right-32;
    const left=bounds.left+32,top=bounds.top+44,bottom=bounds.bottom-58;
    const width=Math.max(1,right-left),height=Math.max(1,bottom-top),reserve=editorSize().height+16,scale=Math.min(8,width/slot.w,Math.max(40,height-reserve)/slot.h)*.92;
    const centerY=top+(height-(slot.h*scale+reserve))/2+slot.h*scale/2;
    animateView({zoom:scale*canvas.width/state.fitWidth,panX:left+width/2-(bounds.left+bounds.width/2)-(slot.x+slot.w/2-canvas.width/2)*scale,panY:centerY-(bounds.top+bounds.height/2)-(slot.y+slot.h/2-canvas.height/2)*scale});
  }
  const composite=document.createElement('canvas');composite.id='demoComposite';composite.className='atlas-demo-canvas';art.append(composite);
  const maskView=document.createElement('canvas');maskView.id='demoMaskView';maskView.className='atlas-demo-canvas atlas-demo-mask';art.append(maskView);
  const focusVeil=document.createElement('div');focusVeil.id='demoFocusVeil';focusVeil.setAttribute('aria-hidden','true');focusVeil.innerHTML='<i class="focus-piece"></i><i class="focus-piece"></i><i class="focus-piece"></i><i class="focus-piece"></i>';area.append(focusVeil);
  const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
  let focusActive=false,focusRect=null,viewMotion=null,viewFrame=0,focusPointer=null,focusExiting=false,focusExitTimer=0,blankPointer=null;
  function bezierEase(progress){if(progress<=0||progress>=1)return progress;let lo=0,hi=1;for(let n=0;n<16;n++){const t=(lo+hi)/2,x=3*(1-t)*(1-t)*t*.22+3*(1-t)*t*t*.36+t*t*t;if(x<progress)lo=t;else hi=t;}return 1-(1-(lo+hi)/2)**3;}
  function updateFocusAperture(){
    const slot=slots[state.selected];if((!focusActive&&!focusExiting)||!slot)return;
    const bounds=area.getBoundingClientRect(),board=art.getBoundingClientRect(),scale=board.width/canvas.width;
    const target={left:board.left-bounds.left+slot.x*scale-8,top:board.top-bounds.top+slot.y*scale-8,right:board.left-bounds.left+(slot.x+slot.w)*scale+8,bottom:board.top-bounds.top+(slot.y+slot.h)*scale+8};
    if(viewMotion?.holeFrom){const t=viewMotion.progress;for(const key of Object.keys(target))target[key]=viewMotion.holeFrom[key]+(target[key]-viewMotion.holeFrom[key])*t;}
    const clamp=(v,max)=>Math.max(0,Math.min(max,v));target.left=clamp(target.left,bounds.width);target.right=clamp(target.right,bounds.width);target.top=clamp(target.top,bounds.height);target.bottom=clamp(target.bottom,bounds.height);
    focusRect=target;const {left,top,right,bottom}=target;
    // 四块独立背景滤镜保留中间真实空洞，避免浏览器把镂空区域也参与模糊。
    const pieces=[[0,0,bounds.width,top],[0,bottom,bounds.width,bounds.height-bottom],[0,top,left,bottom-top],[right,top,bounds.width-right,bottom-top]];
    [...focusVeil.children].forEach((piece,index)=>{const [x,y,w,h]=pieces[index];piece.style.cssText=`left:${x}px;top:${y}px;width:${w}px;height:${h}px`;});
  }
  const originalApplyView=applyView;applyView=function(){
    if(viewMotion){
      // 动画中只同步视图和标定层；隐藏的逐框菜单在结束后统一定位。
      const viewport=q('#canvasViewport'),width=state.fitWidth*state.zoom,layoutWidth=Math.min(width,canvas.width);viewport.style.width=layoutWidth+'px';viewport.style.transform=`translate(${state.panX}px,${state.panY}px) scale(${width/layoutWidth})`;q('#zoomResetBtn').textContent=Math.round(width/canvas.width*100)+'%';
      const bounds=area.getBoundingClientRect(),board=art.getBoundingClientRect(),annotations=q('#annotationLayer');annotations.style.left=board.left-bounds.left+'px';annotations.style.top=board.top-bounds.top+'px';annotations.style.width=board.width+'px';annotations.style.height=board.height+'px';
    }else originalApplyView();updateFocusAperture();placeEditorBelow();
  };
  const originalSyncSlotPosition=syncSlotPosition;syncSlotPosition=function(index){originalSyncSlotPosition(index);updateFocusAperture();placeEditorBelow();};
  function stopViewMotion(){cancelAnimationFrame(viewFrame);viewFrame=0;const moving=!!viewMotion;viewMotion=null;area.dataset.demoViewMoving='false';if(moving){originalApplyView();updateFocusAperture();}}
  function cancelFocusExit(){clearTimeout(focusExitTimer);focusExiting=false;editor.classList.remove('demo-focus-exiting');}
  function clearVisualFocus(){cancelFocusExit();stopViewMotion();focusActive=false;area.classList.remove('demo-focus-active');}
  function enableVisualFocus(){cancelFocusExit();focusActive=true;area.classList.add('demo-focus-active');updateFocusAperture();}
  function animateView(target,{focusing=true}={}){
    const holeFrom=focusRect?{...focusRect}:null;stopViewMotion();if(focusing){cancelFocusExit();enableVisualFocus();}else{focusExiting=true;focusActive=false;area.classList.remove('demo-focus-active');}
    const from={zoom:state.zoom,panX:state.panX,panY:state.panY},duration=reducedMotion.matches?0:580,start=performance.now();
    const motion={holeFrom,progress:0};viewMotion=motion;area.dataset.demoViewMoving='true';
    const tick=now=>{if(viewMotion!==motion)return;const t=duration?Math.min(1,(now-start)/duration):1,ease=bezierEase(t);motion.progress=ease;for(const k of ['zoom','panX','panY'])state[k]=from[k]+(target[k]-from[k])*ease;applyView();if(t<1)viewFrame=requestAnimationFrame(tick);else{stopViewMotion();updateFocusAperture();}};
    if(duration)viewFrame=requestAnimationFrame(tick);else tick(start);
  }
  function exitVisualFocus(){
    if(!focusActive)return;stopViewMotion();const previous={width:state.fitWidth*state.zoom,panX:state.panX,panY:state.panY};
    fitView(false);state.zoom=previous.width/state.fitWidth;state.panX=previous.panX;state.panY=previous.panY;applyView();animateView({zoom:1,panX:0,panY:0},{focusing:false});
    if(!editor.hidden)editor.classList.add('demo-focus-exiting');
    focusExitTimer=setTimeout(()=>{if(!focusExiting)return;focusExiting=false;window.atlasLocalEditor?.close();editor.classList.remove('demo-focus-exiting');},reducedMotion.matches?0:580);
  }
  // 替换演示中的原入口，防止原卡片先瞬移、后开始缓动；原始脚本文件仍原样提供。
  focusSlotFromCard=function(index){const slot=slots[index];if(!slot)return;if(state.cutMode)setCutMode(false);if(state.clean||art.classList.contains('clean')){state.clean=false;art.classList.remove('clean');q('#cleanBtn').classList.remove('active');q('#canvasNote').style.display='block';}if(!state.showLabels){state.showLabels=true;q('#labelBtn').classList.add('active');}select(index,false);fitSlotFromCard(index);};
  area.addEventListener('wheel',e=>{if(!e.target.closest('.atlas-layers-dock,.atlas-queue-dock,.atlas-queue-preview'))stopViewMotion();},true);
  document.addEventListener('pointerdown',e=>{const hot=e.target.closest('.hotspot');if(hot&&!e.target.closest('button,.resize-handle')){focusPointer={index:Number(hot.dataset.index),x:e.clientX,y:e.clientY,moved:false};enableVisualFocus();}else focusPointer=null;if(!focusExiting&&e.target.closest('#canvasArea')&&!e.target.closest('.atlas-layers-dock,.atlas-queue-dock,.atlas-queue-preview'))stopViewMotion();},true);
  document.addEventListener('pointermove',e=>{if(focusPointer&&Math.hypot(e.clientX-focusPointer.x,e.clientY-focusPointer.y)>4)focusPointer.moved=true;},true);
  // 原画布在pointerup重建标定节点，不能依赖旧节点之后还会发出click。
  document.addEventListener('pointerup',()=>{const point=focusPointer;focusPointer=null;if(point&&!point.moved)requestAnimationFrame(()=>fitSlotFromCard(point.index));},true);
  document.addEventListener('pointercancel',()=>{focusPointer=null;},true);
  area.addEventListener('keydown',e=>{const hot=e.target.closest('.hotspot');if(hot&&e.target===hot&&['Enter',' '].includes(e.key))fitSlotFromCard(Number(hot.dataset.index));});
  q('#fitViewBtn').addEventListener('click',e=>{if(!focusActive)return;e.preventDefault();e.stopImmediatePropagation();exitVisualFocus();},true);
  // window捕获先于原队列的document捕获，避免Escape被旧面板截断。
  window.addEventListener('keydown',e=>{if(e.key!=='Escape'||area.classList.contains('demo-version-mode'))return;if(focusActive){e.preventDefault();exitVisualFocus();}if(sidebarView&&!document.querySelector('.modal.show,dialog[open],.atlas-queue-preview.show')){e.preventDefault();e.stopImmediatePropagation();if(!ds.pinned)setSidebar(null);}},true);
  for(const id of ['cleanBtn','cutBtn','layoutLeftBtn','layoutBottomBtn'])q('#'+id).addEventListener('click',clearVisualFocus,true);
  const banner=document.createElement('span');banner.className='atlas-demo-tag';banner.innerHTML='<button id="demoOpenControls">当前真实页面 · 分组图层演示</button>';
  q('.flowbar .actions').prepend(banner);
  const status=document.createElement('div');status.className='atlas-demo-preview-status';status.textContent='隔离演示 · 本地调色模拟，不调用 AI';area.append(status);
  const dock=document.createElement('div');dock.className='atlas-layers-dock';dock.id='demoLayersDock';dock.innerHTML=`<button class="atlas-layers-handle" id="demoLayersHandle" aria-label="图层" aria-expanded="false"><svg viewBox="0 0 24 24"><path d="m12 3 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 16l9 5 9-5"/></svg><small>图层</small><b id="demoLayerCount">0</b></button><section class="atlas-layers-panel" aria-label="图层面板"><header><b>图层</b><button id="demoPin" aria-pressed="false" title="固定显示">固定 ♧</button></header><div class="atlas-demo-controls"><details id="demoControls"><summary>分组与演示控制</summary><div class="demo-row"><button id="demoPreset24">载入 24 框压力演示</button><label>并发 <select id="demoConcurrency"><option>4</option><option>3</option><option>2</option><option>1</option></select></label></div><label><input id="demoFailSecond" type="checkbox"> 模拟第 2 组失败</label><p>沿用当前真实页面、标定框、参考上传及生成队列。演示生成是本地调色，未绑参考的框使用演示色；刷新重置图层，可先导出。</p></details><div id="demoPlan"></div><div id="demoRunStatus"></div><div class="demo-row"><button id="demoGenerate" class="demo-primary">分组生成</button><button id="demoCancel" hidden>取消</button><button id="demoExport">导出 PNG</button></div></div><div class="atlas-layer-actions"><button id="demoApplyAll">应用全部候选</button><button id="demoHideAll">全部隐藏</button></div><div class="atlas-demo-mask-tools"><button id="demoMaskToggle">预览蒙版</button><button id="demoEllipse">椭圆</button><button id="demoRectangle">矩形</button><button id="demoBrush" aria-pressed="false">画笔减选</button><button id="demoImportMask">导入蒙版</button><button id="demoImportResult">导入真实结果</button></div><div class="atlas-layer-list" id="demoLayers"></div><div class="atlas-layer-base"><b>▧ 原始底图 · 锁定</b><span id="demoPixelQA">蒙版外 0 px</span></div><div class="atlas-layer-foot">上方图层覆盖下方 · 每框独立蒙版<br>悬停展开 / 图钉固定 · 生成完成后明确应用</div></section>`;
  sidebarContent.append(dock);
  // 与真实队列保持同样的事件隔离，防止画布抓手抢走面板按钮和滚轮。
  dock.addEventListener('pointerdown',e=>e.stopPropagation());
  dock.addEventListener('wheel',e=>e.stopPropagation());
  const resultInput=document.createElement('input');resultInput.id='demoResultInput';resultInput.type='file';resultInput.accept='image/png,image/jpeg,image/webp';dock.append(resultInput);
  const maskInput=document.createElement('input');maskInput.id='demoMaskInput';maskInput.type='file';maskInput.accept='image/png';dock.append(maskInput);
  const current=()=>ds.layers.find(l=>l.id===ds.selected),sameBox=(a,b)=>['x','y','w','h'].every(k=>a[k]===b[k]);
  function image(url){return new Promise((resolve,reject)=>{const i=new Image();i.onload=()=>resolve(i);i.onerror=()=>reject(Error('图片读取失败'));i.src=url;});}
  function dataURL(file){return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(Error('文件读取失败'));r.readAsDataURL(file);});}
  function makeMask(box,ellipse=false){const a=new Uint8ClampedArray(box.w*box.h);for(let y=0;y<box.h;y++)for(let x=0;x<box.w;x++)a[y*box.w+x]=ellipse&&((x+.5-box.w/2)/(box.w/2))**2+((y+.5-box.h/2)/(box.h/2))**2>1?0:255;return a;}
  function protectedMask(l){let mask=l.mask;for(const s of slots)for(const [x,y,w,h] of s.ai?.protected_boxes||[]){const x0=Math.max(x,l.box.x),y0=Math.max(y,l.box.y),x1=Math.min(x+w,l.box.x+l.box.w),y1=Math.min(y+h,l.box.y+l.box.h);if(x0>=x1||y0>=y1)continue;if(mask===l.mask)mask=new Uint8ClampedArray(l.mask);for(let py=y0;py<y1;py++)mask.fill(0,(py-l.box.y)*l.box.w+x0-l.box.x,(py-l.box.y)*l.box.w+x1-l.box.x);}return mask;}
  const compositionLayers=()=>ds.layers.map(l=>({...l,mask:protectedMask(l)}));
  function crop(img,box){const c=document.createElement('canvas');c.width=box.w;c.height=box.h;const x=c.getContext('2d');if(img.width===box.w&&img.height===box.h)x.drawImage(img,0,0);else x.drawImage(img,box.x,box.y,box.w,box.h,0,0,box.w,box.h);return x.getImageData(0,0,box.w,box.h).data;}
  function layerThumb(l){const c=document.createElement('canvas');c.width=l.box.w;c.height=l.box.h;const x=c.getContext('2d');if(l.pending||l.pixels)x.putImageData(new ImageData(new Uint8ClampedArray(l.pending||l.pixels),c.width,c.height),0,0);else x.drawImage(ds.original,l.box.x,l.box.y,l.box.w,l.box.h,0,0,c.width,c.height);const t=document.createElement('canvas');t.width=36;t.height=40;t.getContext('2d').drawImage(c,0,0,36,40);return t.toDataURL();}
  function regions(){return slots.map(s=>({id:s.id,name:s.name,box:{x:s.x,y:s.y,w:s.w,h:s.h},references:Array(s.demoRefCount||1),effect:['sage','rose','blue','mono'][(Number(s.id)-1)%4]}));}
  function plan(){return core.plan(regions());}
  function renderPlan(){const groups=plan();q('#demoPlan').innerHTML=groups.map(g=>`<span>请求 ${g.id}：${g.regions.map(r=>r.id).join(' / ')} <small>· ${g.references} 参考</small></span>`).join('')||'请使用当前页面识别或手动切割标定框';}
  async function sync(){
    const doc=host.getDocument();if(!doc)return;const token=++ds.loading;
    if(ds.doc?.document_id!==doc.document_id){
      if(ds.run)cancel();if(ds.doc)savedDocuments.set(ds.doc.document_id,{layers:ds.layers,jobs:ds.jobs});
      const original=await image(doc.base_url);if(token!==ds.loading)return;
      ds.doc=doc;ds.original=original;composite.width=maskView.width=doc.width;composite.height=maskView.height=doc.height;
      const c=document.createElement('canvas');c.width=doc.width;c.height=doc.height;c.getContext('2d').drawImage(original,0,0);ds.base=c.getContext('2d').getImageData(0,0,c.width,c.height).data;ds.sourceURI=c.toDataURL();
      const saved=savedDocuments.get(doc.document_id);ds.layers=saved?.layers||[];ds.jobs=saved?.jobs||[];
    }
    const incoming=regions(),ids=new Set(incoming.map(r=>r.id));ds.layers=ds.layers.filter(l=>ids.has(l.id));
    for(const r of incoming){let l=ds.layers.find(l=>l.id===r.id);if(l&&!sameBox(l.box,r.box)){Object.assign(l,{box:{...r.box},pixels:null,pending:null,applied:false,mask:makeMask(r.box),maskKind:'矩形'});}if(!l)ds.layers.push({...r,visible:true,opacity:100,applied:false,pixels:null,pending:null,mask:makeMask(r.box),maskKind:'矩形',group:0});else l.name=r.name;}
    ds.selected=slots[state.selected]?.id||ds.layers[0]?.id;art.classList.add('atlas-demo-active');render();compose();
  }
  function render(){if(!ds.base)return;renderPlan();renderLayers();renderJobs();q('#demoGenerate').disabled=!!ds.run||!ds.layers.length;q('#demoPreset24').disabled=!!ds.run;q('#demoConcurrency').disabled=!!ds.run;q('#demoCancel').hidden=!ds.run;q('#demoApplyAll').disabled=!ds.layers.some(l=>l.pending);}
  function renderLayers(){
    const scroll=q('#demoLayers').scrollTop;
    q('#demoLayerCount').textContent=ds.layers.length;
    q('#demoLayers').innerHTML=[...ds.layers].reverse().map(l=>`<article class="atlas-demo-layer${l.id===ds.selected?' selected':''}" data-id="${l.id}" tabindex="0" aria-label="图层 ${l.id}"><div class="layer-row"><button class="eye" aria-label="${l.visible?'隐藏':'显示'}图层 ${l.id}" data-action="eye">${l.visible?'◉':'○'}</button><img src="${layerThumb(l)}" alt="区域 ${l.id}"><div class="layer-copy"><b>${l.id} · ${esc(l.name)}</b><small>${l.pending?'候选待应用':l.applied?'已应用':'原图区域'} · ${l.maskKind}蒙版${l.group?' · 请求 '+l.group:''}</small></div></div>${l.id===ds.selected?`<div class="layer-edit"><button data-action="up" aria-label="上移图层" ${ds.layers.indexOf(l)===ds.layers.length-1?'disabled':''}>↑</button><button data-action="down" aria-label="下移图层" ${ds.layers.indexOf(l)===0?'disabled':''}>↓</button><input type="range" min="0" max="100" value="${l.opacity}" aria-label="图层透明度"><output>${l.opacity}%</output><button data-action="apply" ${l.pending?'':'disabled'}>应用</button></div>`:''}</article>`).join('');
    q('#demoLayers').querySelectorAll('article').forEach(el=>{
      const l=ds.layers.find(l=>l.id===el.dataset.id);
      const choose=()=>{const i=slots.findIndex(s=>s.id===l.id);if(i>=0)focusSlotFromCard(i);ds.selected=l.id;renderLayers();compose();if(l.pending)preview(l);};
      el.onclick=e=>{if(!e.target.closest('button,input'))choose();};el.onkeydown=e=>{if(e.target===el&&['Enter',' '].includes(e.key)){e.preventDefault();choose();}};
      el.querySelectorAll('[data-action]').forEach(b=>b.onclick=e=>{e.stopPropagation();const a=b.dataset.action;
        if(a==='eye'){l.visible=!l.visible;compose();renderLayers();}
        if(a==='apply')apply([l]);
        if(a==='up'||a==='down'){const i=ds.layers.indexOf(l),j=i+(a==='up'?1:-1);if(j<0||j>=ds.layers.length)return;[ds.layers[i],ds.layers[j]]=[ds.layers[j],ds.layers[i]];compose();renderLayers();}
      });
      const slider=el.querySelector('input');if(slider)slider.oninput=()=>{l.opacity=Number(slider.value);slider.nextElementSibling.textContent=l.opacity+'%';compose();};
    });
    q('#demoLayers').scrollTop=scroll;
  }
  function compose(){if(!ds.base)return;const layers=compositionLayers(),output=core.compose(ds.base,composite.width,composite.height,layers);ds.output=output;composite.getContext('2d').putImageData(new ImageData(output,composite.width,composite.height),0,0);q('#demoPixelQA').textContent=`蒙版外 ${core.outsideChanged(ds.base,output,composite.width,composite.height,layers)} px`;status.textContent=`已应用 ${ds.layers.filter(l=>l.applied).length} 层 · 蒙版外变化 0 px · 本地演示`;renderMask();}
  function preview(l){if(!l.pending)return;const layers=compositionLayers().map(r=>r.id===l.id?{...r,pixels:l.pending,applied:true,visible:true}:r);composite.getContext('2d').putImageData(new ImageData(core.compose(ds.base,composite.width,composite.height,layers),composite.width,composite.height),0,0);status.textContent=`标定 ${l.id} 候选预览，尚未应用；导出仅含已应用图层`;}
  function renderMask(){const x=maskView.getContext('2d');x.clearRect(0,0,maskView.width,maskView.height);const l=current();if(!ds.mask||!l)return;const mask=protectedMask(l),i=x.createImageData(l.box.w,l.box.h);for(let p=0;p<mask.length;p++){i.data[p*4]=160;i.data[p*4+1]=210;i.data[p*4+2]=120;i.data[p*4+3]=mask[p];}x.putImageData(i,l.box.x,l.box.y);}
  function apply(layers){let n=0;for(const l of layers)if(l.pending){l.pixels=l.pending;l.pending=null;l.applied=true;l.visible=true;n++;}compose();render();notify(`已应用 ${n} 个独立图层`);}
  function renderJobs(){q('#demoRunStatus').innerHTML=ds.jobs.map(j=>`<div class="demo-group" data-group="${j.id}" data-status="${j.status}"><small>组 ${j.id} · ${statusNames[j.status]}${j.started?' · '+(((j.finished||Date.now())-j.started)/1000).toFixed(1)+'s':''}</small>${['failed','cancelled'].includes(j.status)?`<button data-retry="${j.id}" ${ds.run?'disabled':''}>重试</button>`:j.status==='ready'?`<button data-preview="${j.id}">审阅</button>`:''}</div>`).join('');q('#demoRunStatus').querySelectorAll('[data-retry]').forEach(b=>b.onclick=()=>generate(ds.jobs.filter(j=>j.id===Number(b.dataset.retry)),true));q('#demoRunStatus').querySelectorAll('[data-preview]').forEach(b=>b.onclick=()=>{const j=ds.jobs.find(j=>j.id===Number(b.dataset.preview)),l=ds.layers.find(l=>l.id===j.regions[0].id);if(l){ds.selected=l.id;renderLayers();preview(l);}});}
  async function publish(){const records=ds.jobs.map(j=>({job_id:j.job_id,status:({ready:'succeeded',cancelled:'unknown'})[j.status]||j.status,created_at:j.created_at,started_at:(j.started||Date.now())/1000,groups:[{group_id:'group-'+j.id,slot_ids:j.regions.map(r=>'SLOT_'+r.id),status:j.status==='ready'?'succeeded':j.status}],original_url:ds.doc.base_url,output_url:j.output_url,error:j.error,phase:'generate'}));for(const r of records)window.AtlasGenerationQueue?.upsert(r);await fetch('/api/demo/jobs',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(records)});}
  async function generate(retryJobs=null,retry=false){
    if(ds.run||!ds.base)return;
    try{
      await host.saveDocument();
      // 从真实局部编辑草稿读取多参考数量；旧侧栏一框一参考同样可用。
      const local=await fetch('/api/atlas/documents/'+ds.doc.document_id+'/local').then(r=>r.json());
      for(const s of slots)s.demoRefCount=Math.max(1,local.drafts?.['SLOT_'+s.id]?.references?.length||0);
      if(!retry)ds.jobs=plan().map(g=>({...structuredClone(g),status:'queued',attempt:0,created_at:Date.now()/1000,job_id:'demo-'+Date.now()+'-'+g.id}));
      else if(retryJobs?.some(j=>!ds.jobs.includes(j)))ds.jobs=retryJobs;
      const run={epoch:++ds.epoch,controller:new AbortController(),doc:ds.doc.document_id,source:ds.sourceURI};ds.run=run;ds.paint=null;area.classList.remove('demo-mask-paint');
      const jobs=retryJobs||ds.jobs;for(const j of jobs){j.status='queued';j.error=null;j.started=null;j.finished=null;}
      q('#renderBtn').disabled=true;open();render();await publish();
      await core.schedule(jobs,Number(q('#demoConcurrency').value),async job=>{
        if(run.controller.signal.aborted)return;job.status='running';job.started=Date.now();job.attempt++;renderJobs();await publish();
        try{
          const response=await fetch('/api/demo/generate',{method:'POST',headers:{'Content-Type':'application/json'},signal:run.controller.signal,body:JSON.stringify({source:run.source,group:job.id,fail:!retry&&q('#demoFailSecond').checked&&job.id===2,regions:job.regions.map(r=>({id:r.id,box:[r.box.x,r.box.y,r.box.w,r.box.h],references:r.references.length,effect:r.effect}))})});
          const result=await response.json();if(!response.ok)throw Error(result.error||'生成失败');const img=await image(result.image);
          if(ds.run!==run||run.controller.signal.aborted||run.epoch!==ds.epoch||host.getDocument()?.document_id!==run.doc)return;
          job.serverStarted=result.started;job.serverFinished=result.finished;job.output_url=result.image;
          for(const r of job.regions){const l=ds.layers.find(l=>l.id===r.id);if(l&&sameBox(l.box,r.box)){l.pending=crop(img,r.box);l.group=job.id;}}
          job.status='ready';
        }catch(error){job.status=run.controller.signal.aborted?'cancelled':'failed';job.error=error.message;}
        finally{job.finished=Date.now();if(ds.run===run){render();await publish();}}
      },run.controller.signal);
      if(ds.run===run){ds.run=null;q('#renderBtn').disabled=false;render();notify(run.controller.signal.aborted?'已取消，晚到结果不会写入图层':'分组完成，请审阅图层候选后应用');}
    }catch(error){ds.run=null;q('#renderBtn').disabled=false;render();notify(error.message);}
  }
  function cancel(){if(!ds.run)return;ds.run.controller.abort();ds.epoch++;for(const j of ds.jobs)if(['queued','running'].includes(j.status)){j.status='cancelled';j.finished=Date.now();}renderJobs();publish().catch(()=>{});}
  function open(){setSidebar('layers');}
  // 复用原DOM与闭包；槽位、属性、队列、图层只切换同一个侧栏。
  const queueDock=q('.atlas-queue-dock'),queueHandle=q('.atlas-queue-handle'),queuePreview=q('.atlas-queue-preview');
  queueHandle.classList.add('atlas-layers-handle');queueHandle.querySelector('.atlas-queue-symbol').innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="3" width="12" height="14" rx="2"/><path d="M16 17v4H4V7h4M11 7h6M11 10h6M11 13h4"/></svg>';
  const versionLabel=document.createElement('small');versionLabel.innerHTML='生成<br>版本';queueHandle.querySelector('.atlas-queue-symbol').after(versionLabel);
  queueDock.setAttribute('aria-label','生成版本面板');queueDock.querySelector('.atlas-queue-head b').textContent='生成版本';
  // 原组件刷新任务时仍会写入旧名称，只同步标签，保留原计数节点与任务闭包。
  new MutationObserver(()=>{const label=queueHandle.getAttribute('aria-label')||'';if(label.includes('生成队列'))queueHandle.setAttribute('aria-label',label.replaceAll('生成队列','生成版本'));}).observe(queueHandle,{attributes:true,attributeFilter:['aria-label']});
  const layerHandle=q('#demoLayersHandle'),sidebarButtons={slots:slotsToggle,properties:inspectorToggle,queue:queueHandle,layers:layerHandle},sidebarPanes={slots:slotPanel,properties:inspector,queue:queueDock,layers:dock};
  sidebarContent.append(queueDock);queueDock.append(queuePreview);sidebarRail.append(queueHandle,layerHandle);
  const sidebarTitles={slots:'编号槽位',properties:'标定属性',queue:'生成版本',layers:'图层'};
  // 原流程按钮在目标捕获阶段终止后续监听，提前于它路由到槽位栏。
  document.addEventListener('click',e=>{const step=e.target.closest('.flow-step');if(step&&['2','3'].includes(step.dataset.flow))setSidebar('slots');},true);
  const updateSlotCount=()=>{const count=Object.keys(state.files).length;q('#demoSlotsCount').textContent=count+'/'+slots.length;};
  new MutationObserver(updateSlotCount).observe(q('#slotList'),{childList:true,subtree:true,attributes:true,attributeFilter:['class']});updateSlotCount();
  for(const [view,button] of Object.entries(sidebarButtons)){
    button.title=sidebarTitles[view];button.setAttribute('aria-controls',sidebarPanes[view].id);button.setAttribute('aria-label',sidebarTitles[view]);
    button.addEventListener('click',e=>{e.preventDefault();e.stopImmediatePropagation();setSidebar(view,{toggle:true});},true);
    button.addEventListener('keydown',e=>{if(e.code==='Space')e.stopPropagation();if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;e.preventDefault();const buttons=Object.values(sidebarButtons),index=buttons.indexOf(button),next=e.key==='Home'?0:e.key==='End'?buttons.length-1:(index+(e.key==='ArrowDown'?1:buttons.length-1))%buttons.length;buttons[next].focus();});
  }
  for(const type of ['pointerenter','pointerleave','focusin','focusout'])queueDock.addEventListener(type,e=>e.stopImmediatePropagation(),true);
  let sidebarFrame=0,sidebarMotion=null,sidebarFade=null,sidebarContentFade=null;
  function animateSidebar(){
    cancelAnimationFrame(sidebarFrame);const from=sidebar.getBoundingClientRect().width,target=sidebarView?parseFloat(getComputedStyle(workspace).getPropertyValue('--demo-sidebar-open-width')):50,duration=reducedMotion.matches?0:580,start=performance.now(),motion={};sidebarMotion=motion;sidebar.dataset.moving='true';
    const tick=now=>{if(sidebarMotion!==motion)return;const t=duration?Math.min(1,(now-start)/duration):1;workspace.style.setProperty('--demo-sidebar-width',(from+(target-from)*bezierEase(t))+'px');applyView();if(t<1){sidebarFrame=requestAnimationFrame(tick);return;}sidebarMotion=null;sidebar.dataset.moving='false';workspace.style.removeProperty('--demo-sidebar-width');if(!sidebarView){sidebarBody.hidden=true;for(const pane of Object.values(sidebarPanes)){pane.hidden=true;pane.classList.remove('open');}}if(!focusExiting&&!area.classList.contains('demo-version-mode')){if(focusActive)fitSlotFromCard(state.selected);else fitView(false);}};
    if(duration)sidebarFrame=requestAnimationFrame(tick);else tick(start);
  }
  function setSidebar(view,{toggle=false}={}){
    if(toggle&&sidebarView===view)view=null;const previous=sidebarView,resized=!!previous!==!!view,wasHidden=sidebarBody.hidden,bodyStyle=getComputedStyle(sidebarBody),opacity=wasHidden?'0':bodyStyle.opacity,transform=wasHidden?'translateX(14px)':bodyStyle.transform;
    // 在切换布局目标前保留当前宽度，反向点击也能从当前帧接续。
    if(resized)workspace.style.setProperty('--demo-sidebar-width',sidebar.getBoundingClientRect().width+'px');sidebarView=view;ds.open=view==='layers';
    if(view!=='queue'&&queuePreview.classList.contains('show'))queuePreview.querySelector('.atlas-queue-close').click();
    sidebar.dataset.view=view||'';workspace.classList.toggle('demo-sidebar-open',!!view);if(view)sidebarBody.hidden=false;
    for(const [key,pane] of Object.entries(sidebarPanes)){if(view||wasHidden){pane.hidden=key!==view;pane.classList.toggle('open',key===view);}const button=sidebarButtons[key];button.setAttribute('aria-expanded',String(key===view));button.setAttribute('aria-pressed',String(key===view));}
    if(view)q('#demoSidebarTitle').textContent=sidebarTitles[view];
    if(resized){sidebarFade?.cancel();sidebarFade=sidebarBody.animate([{opacity,transform},{opacity:view?1:0,transform:view?'translateX(0)':'translateX(14px)'}],{duration:reducedMotion.matches?0:580,easing:'cubic-bezier(.22,1,.36,1)',fill:'forwards'});sidebarBody.style.pointerEvents=view?'':'none';animateSidebar();}
    else if(view&&previous!==view){sidebarContentFade?.cancel();sidebarContentFade=sidebarContent.animate([{opacity:0,transform:'translateX(10px)'},{opacity:1,transform:'translateX(0)'}],{duration:reducedMotion.matches?0:360,easing:'cubic-bezier(.22,1,.36,1)'});}
  }
  const nativeQueueShow=window.AtlasGenerationQueue.show;window.AtlasGenerationQueue.show=function(...args){nativeQueueShow.apply(this,args);if(queuePreview.classList.contains('show'))setSidebar('queue');};
  setSidebar(null);
  window.AtlasVersionViewer.create({area,preview:queuePreview,list:queueDock.querySelector('.atlas-queue-list'),beforeOpen:stopViewMotion});
  // 点击可操作控件和面板内容不属于空白点击，避免打断编辑。
  const isBlankTarget=target=>!target.closest('#demoSharedSidebar,.modal,#atlasLocalPanel,button,a,input,select,textarea,label,summary,[role="button"],[contenteditable="true"],.slot-card,.hotspot');
  document.addEventListener('pointerdown',e=>{blankPointer=e.button===0&&isBlankTarget(e.target)?{x:e.clientX,y:e.clientY,moved:false}:null;},true);
  document.addEventListener('pointermove',e=>{if(blankPointer&&Math.hypot(e.clientX-blankPointer.x,e.clientY-blankPointer.y)>4){blankPointer.moved=true;if(focusExiting&&viewMotion&&state.panning){state.panStart.panX=state.panX;state.panStart.panY=state.panY;stopViewMotion();}}},true);
  document.addEventListener('click',e=>{const point=blankPointer;blankPointer=null;if(point&&!point.moved&&!ds.paint&&!state.cutMode&&isBlankTarget(e.target)){if(!ds.pinned)setSidebar(null);exitVisualFocus();}});
  document.addEventListener('pointercancel',()=>{blankPointer=null;},true);
  q('#demoSidebarPin').onclick=()=>{ds.pinned=!ds.pinned;q('#demoSidebarPin').setAttribute('aria-pressed',String(ds.pinned));q('#demoSidebarPin').textContent=ds.pinned?'已固定 ◉':'固定 ♧';q('#demoSidebarPin').title=ds.pinned?'取消固定侧栏':'固定侧栏';q('#demoSidebarPin').setAttribute('aria-label',q('#demoSidebarPin').title);};
  q('#demoOpenControls').onclick=()=>{open();q('#demoControls').open=true;};q('#demoGenerate').onclick=()=>generate();q('#demoCancel').onclick=cancel;q('#demoApplyAll').onclick=()=>apply(ds.layers);
  q('#demoHideAll').onclick=()=>{const visible=ds.layers.some(l=>l.visible);for(const l of ds.layers)l.visible=!visible;q('#demoHideAll').textContent=visible?'全部显示':'全部隐藏';compose();renderLayers();};
  q('#demoPreset24').onclick=async()=>{if(ds.run)return;slots.length=0;const w=canvas.width,h=canvas.height;for(let i=0;i<24;i++){const id=num(i+1);slots.push({id,key:'SLOT_'+id,name:'演示区域 '+id,meta:'scene',x:Math.floor(w*(.045+i%4*.245)),y:Math.floor(h*((Math.floor(i/4)+.13)/6)),w:Math.floor(w*.19),h:Math.floor(h/6*.72),z:i+1,anchor:'中心锚点',ai:{kind:'scene',style:'保持原位设计效果',protected_boxes:[],confidence:1}});}state.selected=0;build();select(0,false);await host.saveDocument();ds.jobs=[];q('#demoControls').open=false;await sync();notify('当前真实页面已载入 24 个可操作标定框，按每六框分组');};
  q('#renderBtn').addEventListener('click',e=>{e.preventDefault();e.stopImmediatePropagation();generate();},true);
  // 保留真实局部面板的输入与上传，生成动作在演示中转为选中框的本地请求。
  q('#atlasLocalGenerate')?.addEventListener('click',e=>{e.preventDefault();e.stopImmediatePropagation();const r=regions().find(r=>r.id===slots[state.selected]?.id);if(r)generate([{id:1,regions:[r],references:r.references.length,status:'queued',attempt:0,created_at:Date.now()/1000,job_id:'demo-'+Date.now()+'-local'}],true);},true);
  q('#demoExport').onclick=()=>{if(!ds.base)return;const c=document.createElement('canvas');c.width=composite.width;c.height=composite.height;c.getContext('2d').putImageData(new ImageData(core.compose(ds.base,c.width,c.height,compositionLayers()),c.width,c.height),0,0);c.toBlob(blob=>{const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`atlas-layers-${c.width}x${c.height}.png`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);},'image/png');};
  q('#demoMaskToggle').onclick=()=>{ds.mask=!ds.mask;renderMask();};
  for(const [id,ellipse] of [['demoEllipse',true],['demoRectangle',false]])q('#'+id).onclick=()=>{if(ds.run)return;const l=current();if(!l)return;l.mask=makeMask(l.box,ellipse);l.maskKind=ellipse?'椭圆':'矩形';ds.mask=true;compose();renderLayers();};
  q('#demoBrush').onclick=()=>{if(ds.run)return;stopViewMotion();ds.paint=ds.paint?null:'erase';ds.mask=true;q('#demoBrush').setAttribute('aria-pressed',String(!!ds.paint));area.classList.toggle('demo-mask-paint',!!ds.paint);renderMask();};
  let painting=false,last=null;
  function paint(e){const l=current();if(!l)return;const rect=art.getBoundingClientRect(),x=(e.clientX-rect.left)/rect.width*canvas.width-l.box.x,y=(e.clientY-rect.top)/rect.height*canvas.height-l.box.y;const steps=last?Math.max(1,Math.ceil(Math.hypot(x-last.x,y-last.y)/3)):1;for(let k=1;k<=steps;k++){const cx=last?last.x+(x-last.x)*k/steps:x,cy=last?last.y+(y-last.y)*k/steps:y;for(let py=Math.max(0,Math.floor(cy-10));py<Math.min(l.box.h,cy+10);py++)for(let px=Math.max(0,Math.floor(cx-10));px<Math.min(l.box.w,cx+10);px++)if((px-cx)**2+(py-cy)**2<100)l.mask[py*l.box.w+px]=0;}last={x,y};l.maskKind='手绘';compose();}
  area.addEventListener('pointerdown',e=>{if(area.classList.contains('demo-version-mode')||!ds.paint||ds.run||e.button!==0||e.target.closest('.atlas-layers-dock,.view-controls'))return;e.preventDefault();e.stopImmediatePropagation();painting=true;last=null;area.setPointerCapture(e.pointerId);paint(e);},true);
  area.addEventListener('pointermove',e=>{if(!painting)return;e.preventDefault();e.stopImmediatePropagation();paint(e);},true);
  function finishPaint(e){if(!painting)return;painting=false;last=null;area.releasePointerCapture(e.pointerId);e.stopImmediatePropagation();renderLayers();}
  area.addEventListener('pointerup',finishPaint,true);area.addEventListener('pointercancel',finishPaint,true);
  let importId=null;
  q('#demoImportResult').onclick=()=>{importId=ds.selected;resultInput.click();};q('#demoImportMask').onclick=()=>{importId=ds.selected;maskInput.click();};
  async function importAsset(e,isMask){try{const l=ds.layers.find(l=>l.id===importId),f=e.target.files[0];if(!l||!f||ds.run)return;const img=await image(await dataURL(f));if(!((img.width===canvas.width&&img.height===canvas.height)||(img.width===l.box.w&&img.height===l.box.h)))throw Error(`尺寸不匹配：需要 ${canvas.width}×${canvas.height} 整图或 ${l.box.w}×${l.box.h} 局部图`);const p=crop(img,l.box);if(isMask){for(let i=0;i<l.mask.length;i++)l.mask[i]=Math.round((p[i*4]*.2126+p[i*4+1]*.7152+p[i*4+2]*.0722)*p[i*4+3]/255);l.maskKind='导入';ds.mask=true;compose();}else{l.pending=p;preview(l);}render();notify(isMask?'真实蒙版已导入':'真实结果已作为当前图层候选导入，请明确应用');}catch(error){notify(error.message);}finally{e.target.value='';}}
  resultInput.onchange=e=>importAsset(e,false);maskInput.onchange=e=>importAsset(e,true);
  document.addEventListener('atlas-queue-open-job',e=>{if(!String(e.detail?.job?.job_id).startsWith('demo-'))return;e.stopImmediatePropagation();const j=ds.jobs.find(j=>j.job_id===e.detail.job.job_id),l=ds.layers.find(l=>l.id===j?.regions[0]?.id);if(l){ds.selected=l.id;open();renderLayers();preview(l);}},true);
  document.addEventListener('atlas-document-changed',()=>{editorManual=false;editorSlot='';clearVisualFocus();sync().catch(e=>notify(e.message));});
  window.addEventListener('resize',stopViewMotion);
  q('#demoPreset24').addEventListener('click',clearVisualFocus,true);
  q('#protectInput').addEventListener('change',compose);
  document.addEventListener('slot-selected',()=>{const sid=slots[state.selected]?.id;if(sid!==editorSlot){editorSlot=sid;editorManual=false;}if(!ds.base)return;ds.selected=sid;sync().catch(e=>notify(e.message));});
  // 原页面初始化异步，等待真实文档就绪，不另外创建假 DOM。
  const ready=setInterval(()=>{if(host.getDocument()){clearInterval(ready);sync().catch(e=>notify(e.message));}},100);
  setInterval(()=>{if(ds.run)renderJobs();},250);
  window.AtlasBatchDemo={snapshot:()=>({jobs:ds.jobs.map(j=>({id:j.id,status:j.status,attempt:j.attempt,serverStarted:j.serverStarted,serverFinished:j.serverFinished,regions:j.regions.map(r=>r.id)})),layers:ds.layers.map(l=>({id:l.id,visible:l.visible,applied:l.applied,pending:!!l.pending,opacity:l.opacity,box:l.box,maskKind:l.maskKind})),running:!!ds.run,documentId:ds.doc?.document_id})};
})();
