/* 独立演示：真实像素补丁；生图仅为本地色彩模拟。 */
'use strict';
const $=id=>document.getElementById(id);
const stage=$('stage'), artboard=$('artboard'), editor=$('editor');
const canvas=$('imageCanvas'), ctx=canvas.getContext('2d',{willReadFrequently:true});
let original=null, sourceSerial=0, regions=[], selected=null, patches=new Map(), candidate=null;
let zoom=1, boardX=30, boardY=44, tool='select', dragging=null, editorOpen=false;
let history=[], historyIndex=-1, log=['载入原图，等待局部编辑'], nextId=4, busy=false, noticeTimer;
let generationId=0, referencesToRelease=[];
let editorAnchor=null,editorManualPosition=null,editorDrag=null;
const MAX_SOURCE_PIXELS=16000000;
function say(message){$('notice').textContent=message;$('notice').classList.add('show');clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>$('notice').classList.remove('show'),4200);}
function currentRegion(){return regions.find(r=>r.id===selected);}
function boxOf(region){return {x:region.x,y:region.y,w:region.w,h:region.h};}
function draftRegion(id,name,x,y,w,h){return {id,name,x,y,w,h,prompt:'将牛仔裤改为深靛蓝，保留原有纹理、人物姿态、光线和背景。',refs:[],imageModel:'gemini-3-pro-image-preview',resolution:'2K',sourceMode:'original',feather:4,effect:'indigo',revision:0};}
function fitScale(){return Math.max(.12,Math.min(1,(stage.clientWidth-90)/original.width,(Math.max(stage.clientHeight,520)-90)/original.height,.46));}
function revisionKey(r){return [sourceSerial,r.id,r.revision,r.x,r.y,r.w,r.h,r.prompt,r.imageModel,r.resolution,r.sourceMode,r.feather,r.effect,r.refs.map(f=>f.key).join(','),r.sourceMode==='current'?[...patches.values()].map(p=>`${p.id}:${p.version}:${p.visible!==false}`).join(','):0].join('|');}
function invalidate(){if(!candidate)return;const region=currentRegion();if(!region || candidate.key!==revisionKey(region)){candidate.stale=true;$('apply').disabled=true;$('candidateStatus').textContent='编辑内容已变化，请重新生成或导入';}}
function draw(){if(!original)return;const effective=[...patches.values()];const result=AtlasPixels.compose(original.data,original.width,original.height,effective);ctx.putImageData(new ImageData(result,original.width,original.height),0,0);const changed=AtlasPixels.outsideChanged(original.data,result,original.width,original.height,effective);$('outsideCount').textContent=`${changed} px`;$('qaBadge').textContent=changed===0?'检查通过':'需检查';$('qaText').textContent=`按 ${original.width} × ${original.height} 原图像素逐一比对，所有有效选区外变化为 ${changed} 像素。`;$('patchCount').textContent=`${patches.size} 处已应用`;renderList();}
function snapshot(){return {regions:structuredClone(regions),selected,patches:[...patches.entries()],log:[...log],nextId};}
function checkpoint(message){if(message)log.push(message);history=history.slice(0,historyIndex+1);history.push(snapshot());if(history.length>25)history.shift();historyIndex=history.length-1;renderHistory();}
function renderHistory(){$('undo').disabled=historyIndex<=0;$('redo').disabled=historyIndex>=history.length-1;$('historyList').replaceChildren(...log.slice(-5).map(message=>{const li=document.createElement('li');li.textContent=message;return li;}));}
function restore(index){if(index<0||index>=history.length)return;const saved=history[index];historyIndex=index;regions=structuredClone(saved.regions);selected=saved.selected;patches=new Map(saved.patches);log=[...saved.log];nextId=saved.nextId;candidate=null;generationId++;setBusy(false);draw();renderBoxes();loadEditor();renderHistory();say(index<history.length-1?'已恢复历史状态':'已重做');}
function position(){if(!original)return;const width=original.width*zoom,height=original.height*zoom;boardX=Math.max(28,(stage.clientWidth-width)/2);boardY=42;artboard.style.cssText=`left:${boardX}px;top:${boardY}px;width:${width}px;height:${height}px`;$('zoomValue').textContent=`${Math.round(zoom*100)}%`;renderBoxes();positionEditor();}
function positionEditor(){
  if(!original)return;
  const r=currentRegion(),open=!!r&&editorOpen;
  const editorWidth=Math.min(320,stage.clientWidth-24),padding=12,gap=18;
  if(editor.parentElement!==$('stageContent'))$('stageContent').append(editor);
  editor.classList.remove('docked');editor.hidden=!open;
  if(open){
    editor.style.width=`${editorWidth}px`;
    editor.style.maxHeight=`${Math.max(80,stage.clientHeight-24)}px`;
    const bounds=stage.getBoundingClientRect();
    const pointerX=editorAnchor?editorAnchor.x-bounds.left-stage.clientLeft:boardX+(r.x+r.w)*zoom-stage.scrollLeft;
    const pointerY=editorAnchor?editorAnchor.y-bounds.top-stage.clientTop:boardY+r.y*zoom-stage.scrollTop;
    let left=pointerX+gap,placement='click-right';
    if(left+editorWidth>stage.clientWidth-padding){left=pointerX-editorWidth-gap;placement='click-left';}
    if(editorManualPosition){left=editorManualPosition.x-bounds.left-stage.clientLeft;placement='manual';}
    left=Math.max(padding,Math.min(left,stage.clientWidth-editorWidth-padding));
    const preferredTop=editorManualPosition?editorManualPosition.y-bounds.top-stage.clientTop:pointerY-16;
    const top=Math.max(padding,Math.min(preferredTop,stage.clientHeight-editor.offsetHeight-padding));
    editor.dataset.placement=placement;
    editor.style.left=`${stage.scrollLeft+left}px`;editor.style.top=`${stage.scrollTop+top}px`;
  }
  $('stageContent').style.width=`${Math.max(stage.clientWidth,boardX+original.width*zoom+28)}px`;
  $('stageContent').style.height=`${Math.max(stage.clientHeight,boardY+original.height*zoom+36)}px`;
}
function revealEditor(){positionEditor();}
const editorDragHandle=editor.querySelector('.editor-head');
editorDragHandle.addEventListener('pointerdown',event=>{
  if(event.button!==0||event.target.closest('button,a,input,textarea,select')||!editorOpen)return;
  event.preventDefault();event.stopPropagation();
  const bounds=editor.getBoundingClientRect();
  editorManualPosition={x:bounds.left,y:bounds.top};
  editorDrag={pointerId:event.pointerId,offsetX:event.clientX-bounds.left,offsetY:event.clientY-bounds.top};
  editor.classList.add('panel-dragging');editorDragHandle.setPointerCapture(event.pointerId);
});
editorDragHandle.addEventListener('pointermove',event=>{
  if(!editorDrag||editorDrag.pointerId!==event.pointerId)return;
  event.preventDefault();
  editorManualPosition={x:event.clientX-editorDrag.offsetX,y:event.clientY-editorDrag.offsetY};
  positionEditor();
});
function finishEditorDrag(event){
  if(!editorDrag||editorDrag.pointerId!==event.pointerId)return;
  editorDrag=null;editor.classList.remove('panel-dragging');
  const bounds=editor.getBoundingClientRect();editorManualPosition={x:bounds.left,y:bounds.top};
  if(editorDragHandle.hasPointerCapture(event.pointerId))editorDragHandle.releasePointerCapture(event.pointerId);
}
editorDragHandle.addEventListener('pointerup',finishEditorDrag);
editorDragHandle.addEventListener('pointercancel',finishEditorDrag);
editorDragHandle.addEventListener('lostpointercapture',finishEditorDrag);
function renderBoxes(){const root=$('boxes');root.replaceChildren();for(const r of regions){const el=document.createElement('button');el.type='button';el.className='region-box'+(r.id===selected?' selected':'');el.setAttribute('aria-label',`编辑 ${r.id} ${r.name}`);el.setAttribute('aria-pressed',String(r.id===selected));el.dataset.regionId=r.id;el.style.cssText=`left:${r.x/original.width*100}%;top:${r.y/original.height*100}%;width:${r.w/original.width*100}%;height:${r.h/original.height*100}%`;const title=document.createElement('span');title.className='box-label';title.textContent=`${r.id} ${r.name}`;el.append(title);if(r.id===selected){const handle=document.createElement('span');handle.className='resize-handle';handle.setAttribute('aria-hidden','true');el.append(handle);}el.addEventListener('pointerdown',e=>startBoxDrag(e,r));el.addEventListener('click',()=>{if(!dragging){select(r.id);revealEditor();}});root.append(el);}}
function renderList(){const list=$('regionList');list.replaceChildren();for(const r of regions){const row=document.createElement('div');row.className='region-row'+(r.id===selected?' active':'');const selectButton=document.createElement('button');selectButton.className='region-select';const num=document.createElement('span');num.textContent=r.id;const info=document.createElement('div');const name=document.createElement('b');name.textContent=r.name;const status=document.createElement('small');const patch=patches.get(r.id);status.textContent=patch?`版本 ${patch.version} · ${patch.visible===false?'已隐藏':'已应用'}`:(r.refs.length?`${r.refs.length} 张参考 · 未应用`:'原图 · 未修改');info.append(name,status);selectButton.append(num,info);selectButton.onclick=()=>{select(r.id);revealEditor();};const actions=document.createElement('div');actions.className='layer-actions';if(patch){const eye=document.createElement('button');eye.textContent=patch.visible===false?'显示':'隐藏';eye.setAttribute('aria-label',`${eye.textContent} ${r.name} 修改`);eye.onclick=()=>{patches.set(r.id,{...patch,visible:patch.visible===false});invalidate();draw();checkpoint(`${r.name}：${patch.visible===false?'显示':'隐藏'}效果`);};const revert=document.createElement('button');revert.textContent='恢复';revert.setAttribute('aria-label',`恢复 ${r.name} 原图`);revert.onclick=()=>{patches.delete(r.id);invalidate();draw();checkpoint(`${r.name}：恢复原图`);say('仅此处恢复原图，其他修改保持');};actions.append(eye,revert);}row.append(selectButton,actions);list.append(row);}}
function renderReferences(){
  const r=currentRegion();if(!r)return;
  $('refCount').textContent=`${r.refs.length} / 6`;
  $('references').replaceChildren();$('referenceManager').replaceChildren();
  r.refs.forEach((ref,index)=>{
    const image=document.createElement('img');image.src=ref.url;image.alt=`参考图 ${index+1}：${ref.name}`;
    const thumb=document.createElement('button');thumb.className='reference-thumb';thumb.setAttribute('aria-label',`管理参考图 ${index+1}`);thumb.title=`参考图 ${index+1}：${ref.name} · 点击管理`;
    thumb.append(image.cloneNode());thumb.onclick=()=>{$('referencePanel').hidden=false;$('referencePanel').scrollIntoView({block:'nearest',behavior:'smooth'});};$('references').append(thumb);
    const item=document.createElement('div');item.className='reference-row';
    const label=document.createElement('span');label.textContent=`${index+1}. ${ref.name}`;label.title=ref.name;
    const actions=document.createElement('div');actions.className='reference-row-actions';
    const prev=document.createElement('button');prev.textContent='前移';prev.disabled=index===0;prev.setAttribute('aria-label',`前移参考图 ${index+1}`);
    prev.onclick=()=>{[r.refs[index-1],r.refs[index]]=[r.refs[index],r.refs[index-1]];draftChanged();renderReferences();};
    const remove=document.createElement('button');remove.textContent='移除';remove.setAttribute('aria-label',`移除参考图 ${index+1}`);
    remove.onclick=()=>{r.refs.splice(index,1);draftChanged();renderReferences();};
    actions.append(prev,remove);item.append(image,label,actions);$('referenceManager').append(item);
  });
  $('addReference').disabled=r.refs.length>=6;$('addManagedReference').disabled=r.refs.length>=6;positionEditor();
}
function loadEditor(){const r=currentRegion();if(!r){editor.hidden=true;$('properties').hidden=true;return;}$('properties').hidden=false;$('editorId').textContent=r.id;$('editorTitle').textContent=`${r.name} · 局部编辑`;$('prompt').value=r.prompt;$('imageModel').value=r.imageModel;$('resolution').value=r.resolution;$('sourceMode').value=r.sourceMode;$('feather').value=r.feather;$('featherValue').textContent=`${r.feather} px`;$('effect').value=r.effect;for(const [id,key] of [['coordX','x'],['coordY','y'],['coordW','w'],['coordH','h']])$(id).value=r[key];$('candidatePanel').hidden=!candidate||candidate.regionId!==r.id;if(candidate?.regionId===r.id)showCandidate();renderReferences();positionEditor();}
function select(id,event=null){const changed=selected!==id;if(changed){candidate=null;generationId++;setBusy(false);}if(changed||!editorOpen){editorAnchor=event?{x:event.clientX,y:event.clientY}:null;editorManualPosition=null;}selected=id;editorOpen=true;renderBoxes();renderList();loadEditor();}
function draftChanged(){const r=currentRegion();r.revision++;invalidate();renderList();positionEditor();}
function setBusy(value){busy=value;$('generate').disabled=value||!original;$('importCandidate').disabled=value;$('generate').textContent=value?'生成中…':'生成 · 演示';}
function cropPixels(region,sourceMode){const source=sourceMode==='current'?AtlasPixels.compose(original.data,original.width,original.height,[...patches.values()]):original.data;const crop=new Uint8ClampedArray(region.w*region.h*4);for(let y=0;y<region.h;y++){const offset=((region.y+y)*original.width+region.x)*4;crop.set(source.subarray(offset,offset+region.w*4),y*region.w*4);}return crop;}
function candidateFor(r,pixels,label){candidate={regionId:r.id,box:boxOf(r),key:revisionKey(r),pixels,base:cropPixels(r,r.sourceMode),feather:r.feather,imageModel:r.imageModel,resolution:r.resolution,label,stale:false};showCandidate();positionEditor();$('candidatePanel').scrollIntoView({block:'nearest',behavior:'smooth'});}
function showCandidate(){const r=currentRegion();if(!candidate||candidate.regionId!==r?.id)return;$('candidatePanel').hidden=false;for(const [id,pixels] of [['beforeCrop',candidate.base],['afterCrop',candidate.pixels]]){const c=$(id);c.width=candidate.box.w;c.height=candidate.box.h;c.getContext('2d').putImageData(new ImageData(pixels,c.width,c.height),0,0);}$('candidateLabel').textContent=candidate.label;$('apply').disabled=!!candidate.stale;$('candidateStatus').textContent=candidate.stale?'编辑内容已变化，请重新生成或导入':'预览不会改动画布';}
async function generate(){const r=currentRegion();if(!r||busy)return;if(!r.prompt.trim()){say('请填写局部修改描述');$('prompt').focus();return;}const frozen=structuredClone(r),token=++generationId,key=revisionKey(r);setBusy(true);await new Promise(resolve=>setTimeout(resolve,650));if(token!==generationId)return;setBusy(false);if(!currentRegion()||revisionKey(currentRegion())!==key){say('选区或编辑内容已变化，请重新生成');return;}const pixels=cropPixels(frozen,frozen.sourceMode);for(let i=0;i<pixels.length;i+=4){const red=pixels[i],green=pixels[i+1],blue=pixels[i+2];if(frozen.effect==='indigo'){const l=.25*red+.5*green+.25*blue;pixels[i]=Math.round(l*.62);pixels[i+1]=Math.round(l*.79);pixels[i+2]=Math.min(255,Math.round(l*1.14+14));}else if(frozen.effect==='warm'){pixels[i]=Math.min(255,red*1.08+7);pixels[i+1]=Math.min(255,green*1.02+2);pixels[i+2]=blue*.91;}else{const l=.2126*red+.7152*green+.0722*blue;pixels[i]=pixels[i+1]=pixels[i+2]=l;}}candidateFor(r,pixels,'本地模拟候选');say('候选已准备；确认后才会应用到这一处');}
function applyCandidate(){const r=currentRegion();if(!candidate||!r||candidate.stale||candidate.key!==revisionKey(r)){say('候选已过期，请重新生成');return;}const conflict=regions.find(other=>other.id!==r.id&&patches.has(other.id)&&AtlasPixels.overlaps(boxOf(r),patches.get(other.id).box));if(conflict){say(`与已修改的「${conflict.name}」重叠，请调整范围或先恢复重叠修改`);return;}const old=patches.get(r.id);patches.set(r.id,{id:r.id,box:{...candidate.box},pixels:candidate.pixels,feather:candidate.feather,visible:true,version:(old?.version||0)+1});candidate=null;$('candidatePanel').hidden=true;draw();checkpoint(`${r.name}：应用版本 ${(old?.version||0)+1}`);positionEditor();say('已仅替换此处补丁，框外像素检查通过');}
function setTool(value){tool=value;stage.classList.toggle('draw-mode',value==='draw');$('drawTool').setAttribute('aria-pressed',String(value==='draw'));$('selectTool').setAttribute('aria-pressed',String(value==='select'));$('toolHint').textContent=value==='draw'?'在原图上拖动新增标定框 · Esc 退出框选':'点击标定框编辑 · 拖动框移动 · 右下角调整大小';}
function imagePoint(e){const rect=artboard.getBoundingClientRect();return {x:Math.max(0,Math.min(original.width,Math.round((e.clientX-rect.left)/zoom))),y:Math.max(0,Math.min(original.height,Math.round((e.clientY-rect.top)/zoom)))};}
function startBoxDrag(e,r){if(e.button!==0||tool==='draw')return;e.stopPropagation();const resize=e.target.classList.contains('resize-handle'),wasOpen=editorOpen&&selected===r.id;if(selected!==r.id){candidate=null;generationId++;setBusy(false);}selected=r.id;editorOpen=false;renderList();loadEditor();dragging={kind:'box',id:r.id,start:imagePoint(e),box:boxOf(r),resize,pointer:e.pointerId,changed:false,clientX:e.clientX,clientY:e.clientY,wasOpen};stage.setPointerCapture(e.pointerId);}
stage.addEventListener('pointerdown',e=>{if(e.target.closest('#editor')||!original)return;if(e.button===1){e.preventDefault();dragging={kind:'pan',clientX:e.clientX,clientY:e.clientY,left:stage.scrollLeft,top:stage.scrollTop};stage.setPointerCapture(e.pointerId);return;}if(e.button!==0||tool!=='draw'||!e.target.closest('#artboard'))return;e.preventDefault();const start=imagePoint(e);dragging={kind:'new',start,pointer:e.pointerId};$('draftBox').hidden=false;stage.setPointerCapture(e.pointerId);});
stage.addEventListener('pointermove',e=>{if(!dragging||!original)return;const d=dragging;if(d.kind==='pan'){stage.scrollLeft=d.left-(e.clientX-d.clientX);stage.scrollTop=d.top-(e.clientY-d.clientY);return;}const point=imagePoint(e);if(d.kind==='new'){const box={x:Math.min(point.x,d.start.x),y:Math.min(point.y,d.start.y),w:Math.abs(point.x-d.start.x),h:Math.abs(point.y-d.start.y)};d.box=box;$('draftBox').style.cssText=`left:${box.x/original.width*100}%;top:${box.y/original.height*100}%;width:${box.w/original.width*100}%;height:${box.h/original.height*100}%`;return;}const r=regions.find(item=>item.id===d.id);if(Math.abs(e.clientX-d.clientX)+Math.abs(e.clientY-d.clientY)<4)return;if(patches.has(r.id)){if(!d.warned){say('此处已有修改，请先在右侧点“恢复”，再调整标定范围');d.warned=true;}return;}const dx=point.x-d.start.x,dy=point.y-d.start.y;if(d.resize){r.w=Math.max(8,Math.min(original.width-r.x,d.box.w+dx));r.h=Math.max(8,Math.min(original.height-r.y,d.box.h+dy));}else{r.x=Math.max(0,Math.min(original.width-r.w,d.box.x+dx));r.y=Math.max(0,Math.min(original.height-r.h,d.box.y+dy));}d.changed=true;invalidate();renderBoxes();positionEditor();for(const [id,key] of [['coordX','x'],['coordY','y'],['coordW','w'],['coordH','h']])$(id).value=r[key];});
function finishDrag(e){if(!dragging)return;const d=dragging;dragging=null;if(stage.hasPointerCapture(e.pointerId))stage.releasePointerCapture(e.pointerId);if(d.kind==='new'){$('draftBox').hidden=true;if(d.box?.w>=8&&d.box?.h>=8){const id=String(nextId++).padStart(2,'0');const b=d.box;regions.push(draftRegion(id,`自定义区域 ${id}`,b.x,b.y,b.w,b.h));selected=id;editorOpen=false;renderBoxes();renderList();loadEditor();checkpoint(`新增标定 ${id}`);setTool('select');}else say('选区太小，请至少框选 8 × 8 像素');}else if(d.changed){const r=currentRegion();r.revision++;invalidate();checkpoint(`调整 ${r.name} 范围`);}else if(d.kind==='box'&&e.type==='pointerup'){editorOpen=d.wasOpen;select(d.id,{clientX:d.clientX,clientY:d.clientY});}}
stage.addEventListener('pointerup',finishDrag);stage.addEventListener('pointercancel',finishDrag);
async function readImage(file){if(file.size>24*1024*1024)throw new Error('图片不能超过 24 MiB');if(!/^image\/(png|jpeg|webp)$/.test(file.type))throw new Error('请选择 PNG / JPG / WebP 图片');const url=URL.createObjectURL(file);try{const image=new Image();image.src=url;await image.decode();return image;}finally{URL.revokeObjectURL(url);}}
async function addReferences(files){const r=currentRegion();if(!r)return;const chosen=Array.from(files);let added=0;for(const file of chosen){if(r.refs.length>=6){say('每个选区最多 6 张参考图');break;}try{await readImage(file);const url=URL.createObjectURL(file);referencesToRelease.push(url);r.refs.push({key:crypto.randomUUID(),name:file.name,url});added++;}catch(error){say(error.message);}}if(added){r.revision++;invalidate();renderReferences();renderList();say(`已添加 ${added} 张参考，仅绑定到「${r.name}」`);}}
async function importCandidate(file){if(!file)return;const r=currentRegion(),key=revisionKey(r),token=++generationId;try{const image=await readImage(file);if(token!==generationId||currentRegion()?.id!==r.id||revisionKey(r)!==key){say('选区已经变化，请重新导入');return;}const expectedRatio=r.w/r.h;if(Math.abs((image.naturalWidth/image.naturalHeight)/expectedRatio-1)>.02){say(`候选比例不符，请使用 ${r.w} × ${r.h} 或同等比例的局部图片；不会自动裁切`);return;}const temp=document.createElement('canvas');temp.width=r.w;temp.height=r.h;temp.getContext('2d').drawImage(image,0,0,r.w,r.h);candidateFor(r,temp.getContext('2d').getImageData(0,0,r.w,r.h).data,`导入候选 · ${image.naturalWidth===r.w&&image.naturalHeight===r.h?'原尺寸':'已缩放至选区尺寸'}`);}catch(error){say(error.message);}}
async function loadSource(image,useSample){if(image.naturalWidth*image.naturalHeight>MAX_SOURCE_PIXELS)throw new Error('演示支持不超过 1600 万像素的原图');generationId++;setBusy(false);sourceSerial++;canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0);original=ctx.getImageData(0,0,canvas.width,canvas.height);patches.clear();candidate=null;history=[];historyIndex=-1;log=['载入原图，等待局部编辑'];nextId=4;const sx=canvas.width/770,sy=canvas.height/884;const box=(v,s)=>Math.max(8,Math.round(v*s));regions=useSample?[draftRegion('01','主模特',Math.round(289*sx),Math.round(59*sy),box(239,sx),box(548,sy)),draftRegion('02','右侧街拍',Math.round(535*sx),Math.round(180*sy),box(200,sx),box(360,sy)),draftRegion('03','裤脚细节',Math.round(254*sx),Math.round(727*sy),box(153,sx),box(145,sy))]:[];selected=regions[1]?.id||null;editorOpen=false;editorAnchor=null;$('size').textContent=`${canvas.width} × ${canvas.height} px`;$('candidatePanel').hidden=true;zoom=fitScale();draw();position();loadEditor();checkpoint();stage.scrollTo(0,0);setBusy(false);setTool(useSample?'select':'draw');if(!useSample)say('原图已载入，请拖动框选需要修改的位置');}
$('generate').onclick=generate;$('apply').onclick=applyCandidate;$('discard').onclick=()=>{candidate=null;$('candidatePanel').hidden=true;positionEditor();};
$('closeEditor').onclick=()=>{editorOpen=false;positionEditor();};
function toggleSettings(open){$('editorSettings').hidden=!open;$('settingsToggle').setAttribute('aria-expanded',String(open));positionEditor();if(open)revealEditor();}
$('settingsToggle').onclick=()=>toggleSettings($('editorSettings').hidden);
$('closeReferences').onclick=()=>{$('referencePanel').hidden=true;};$('addManagedReference').onclick=()=>$('referenceFile').click();
$('prompt').oninput=e=>{currentRegion().prompt=e.target.value;draftChanged();};
for(const [id,key] of [['imageModel','imageModel'],['resolution','resolution'],['sourceMode','sourceMode'],['effect','effect'],['feather','feather']])$(id).addEventListener(id==='feather'?'input':'change',e=>{const r=currentRegion();if(!r)return;r[key]=id==='feather'?Number(e.target.value):e.target.value;$('featherValue').textContent=`${r.feather} px`;draftChanged();});
function updateGeometry(){const r=currentRegion();if(!r)return;if(patches.has(r.id)){say('请先恢复此处原图，再调整范围');loadEditor();return;}const next={x:Math.round(Number($('coordX').value)),y:Math.round(Number($('coordY').value)),w:Math.round(Number($('coordW').value)),h:Math.round(Number($('coordH').value))};if(!Object.values(next).every(Number.isFinite)||next.x<0||next.y<0||next.w<8||next.h<8||next.x+next.w>original.width||next.y+next.h>original.height){say('选区须在原图内，且至少为 8 × 8 像素');loadEditor();return;}Object.assign(r,next);r.revision++;invalidate();renderBoxes();loadEditor();checkpoint(`调整 ${r.name} 范围`);say('选区范围已更新');}
$('updateRegion').onclick=updateGeometry;
for(const id of ['coordX','coordY','coordW','coordH'])$(id).onkeydown=e=>{if(e.key==='Enter')updateGeometry();};
$('removeRegion').onclick=()=>{const r=currentRegion();if(!r)return;regions=regions.filter(other=>other.id!==r.id);patches.delete(r.id);candidate=null;selected=regions[0]?.id||null;draw();renderBoxes();loadEditor();checkpoint(`删除标定 ${r.name}`);positionEditor();};
$('undo').onclick=()=>restore(historyIndex-1);$('redo').onclick=()=>restore(historyIndex+1);
$('drawTool').onclick=()=>setTool('draw');$('selectTool').onclick=()=>setTool('select');$('boxesVisible').onchange=e=>artboard.classList.toggle('boxes-hidden',!e.target.checked);
function changeZoom(value){if(!original)return;const old=zoom,x=(stage.scrollLeft+stage.clientWidth/2-boardX)/old,y=(stage.scrollTop+stage.clientHeight/2-boardY)/old;zoom=Math.min(3,Math.max(.12,value));position();stage.scrollLeft=Math.max(0,boardX+x*zoom-stage.clientWidth/2);stage.scrollTop=Math.max(0,boardY+y*zoom-stage.clientHeight/2);}
$('zoomIn').onclick=()=>changeZoom(zoom*1.2);$('zoomOut').onclick=()=>changeZoom(zoom/1.2);$('fit').onclick=()=>{zoom=fitScale();position();stage.scrollTo(0,0);};$('native').onclick=()=>changeZoom(1);
stage.addEventListener('wheel',e=>{if((e.ctrlKey||e.metaKey)&&!e.target.closest('#editor')){e.preventDefault();changeZoom(zoom*(e.deltaY>0?.9:1.1));}},{passive:false});
$('addReference').onclick=()=>$('referenceFile').click();$('referenceFile').onchange=async e=>{await addReferences(e.target.files);e.target.value='';};
const drop=editor;drop.addEventListener('dragover',e=>{if(!e.dataTransfer?.types.includes('Files'))return;e.preventDefault();drop.classList.add('dragover');});drop.addEventListener('dragleave',e=>{if(!drop.contains(e.relatedTarget))drop.classList.remove('dragover');});drop.addEventListener('drop',async e=>{e.preventDefault();drop.classList.remove('dragover');await addReferences(e.dataTransfer.files);});
$('importCandidate').onclick=()=>$('candidateFile').click();$('candidateFile').onchange=async e=>{await importCandidate(e.target.files[0]);e.target.value='';};
$('uploadSource').onclick=()=>$('sourceFile').click();$('sourceFile').onchange=async e=>{const file=e.target.files[0];if(!file)return;try{const image=await readImage(file);await loadSource(image,false);}catch(error){say(error.message);}finally{e.target.value='';}};
$('export').onclick=()=>{if(!original)return;canvas.toBlob(blob=>{if(!blob)return say('PNG 导出失败');const url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download=`atlas-local-${original.width}x${original.height}.png`;link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);say(`PNG 已导出：${original.width} × ${original.height}，保留原像素尺寸`);},'image/png');};
$('explain').onclick=()=>$('scheme').showModal();$('closeScheme').onclick=()=>$('scheme').close();
document.addEventListener('keydown',e=>{if(e.key==='Escape'){setTool('select');editorOpen=false;positionEditor();}if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'&&!e.target.closest('textarea,input,select')){e.preventDefault();restore(historyIndex+(e.shiftKey?1:-1));}});
window.addEventListener('resize',()=>position());stage.addEventListener('scroll',()=>positionEditor());window.addEventListener('beforeunload',()=>referencesToRelease.forEach(URL.revokeObjectURL));
new ResizeObserver(()=>positionEditor()).observe(editor);
(async()=>{try{const image=new Image();image.src='original.jpg';await image.decode();await loadSource(image,true);}catch(error){$('size').textContent='原图载入失败';say(`加载失败：${error.message}`);}})();
