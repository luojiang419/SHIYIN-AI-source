'use strict';
// 早期演示进程未提供正式节点资源时，旧入口转到本轮完整服务。
if(!window.CanvasSpecialNodes && ['3034','3035'].includes(location.port)) location.replace('http://127.0.0.1:3037/');
const $ = selector => document.querySelector(selector);
const esc = text => String(text ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let state, assets = {}, roles = [], plan = {valid:false,tasks:[],errors:[]}, runs = [], selectedKey = null;
let liveReady = false, pending = false, sourceRole = null, dragging = false, saveTimer, toastTimer, planRevision = 0;
let saveQueue = Promise.resolve();
let editingRole = null;
const single = role => ['pose', 'background'].includes(role);
const group = role => state.groups[role];
const active = role => group(role).connected ? group(role).selected.map(id => assets[id]).filter(Boolean) : [];

async function api(path, options = {}) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw Error(data.detail || '请求失败');
  return data;
}
function post(path, value) { return api(path, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)}); }
function toast(message) { $('#toast').textContent=message; $('#toast').hidden=false; clearTimeout(toastTimer); toastTimer=setTimeout(()=>$('#toast').hidden=true,3500); }
function selectedTask() { return plan.tasks.find(t=>t.key===selectedKey) || plan.tasks[0]; }
function scheduleSave() {
  clearTimeout(saveTimer); $('#save-status').textContent='正在保存…';
  saveTimer=setTimeout(()=>{
    const snapshot=JSON.parse(JSON.stringify(state));
    saveQueue=saveQueue.catch(()=>{}).then(()=>post('/api/state',snapshot)).then(()=>$('#save-status').textContent='素材与选择已保存').catch(e=>{$('#save-status').textContent='保存失败：'+e.message;});
  },180);
}
async function refreshPlan() {
  const revision=++planRevision;
  try {
    const next=await post('/api/plan',state);
    if(revision!==planRevision)return;
    plan=next;
    if(!plan.tasks.some(t=>t.key===selectedKey))selectedKey=plan.tasks[0]?.key || null;
    renderPlan();
  } catch(e) { if(revision===planRevision){plan={valid:false,tasks:[],errors:[e.message]};renderPlan();} }
}
function changed() { renderInputs(); scheduleSave(); refreshPlan(); }

function tile(role, asset, scope) {
  const checked=group(role).selected.includes(asset.id);
  return `<div class="asset-tile ${checked?'selected':''}"><label class="asset-pick"><input type="${single(role)?'radio':'checkbox'}" name="pick-${role}-${scope}" data-pick="${role}" data-id="${asset.id}" ${checked?'checked':''} aria-label="选择${esc(asset.name)}"></label><button class="image-button" data-view-image="${esc(asset.url)}" type="button" aria-label="放大${esc(asset.name)}"><img src="${esc(asset.url)}" alt="${esc(asset.name)}" loading="lazy"></button><span class="asset-name">${esc(asset.name)}</span><button class="remove-asset" data-remove="${role}" data-id="${asset.id}" type="button" aria-label="移除${esc(asset.name)}">×</button></div>`;
}
function upload(role) { return `<button class="add-tile" data-upload="${role}" type="button" aria-label="上传${esc(roles.find(r=>r[0]===role)[1])}"><span class="plus" aria-hidden="true">+</span><span>${single(role)?'上传 / 替换':'上传图片'}</span></button>`; }
function renderInputs() {
  $('#workspace').dataset.mode=state.mode;
  document.querySelectorAll('button[data-mode]').forEach(button=>{const active=button.dataset.mode===state.mode;button.setAttribute('aria-pressed',String(active));button.classList.toggle('active',active);});
  $('#mode-description').textContent=state.mode==='grid'?'按分类上传或拖入图片':'从左侧图片组连接到同名端口';
  $('#sources').innerHTML=roles.map(([role,label])=>`<section class="source-node" data-drop="${role}"><div class="source-heading"><h3>${esc(label)}组</h3><button class="field-action" type="button" data-edit-role="${role}">${group(role).items.length} 张 · 编辑</button></div><button class="port output ${sourceRole===role?'armed':''}" data-source-port="${role}" type="button" aria-label="${esc(label)}输出端口"></button></section>`).join('');
  $('#inputs').innerHTML=roles.map(([role,label],i)=>{
    const g=group(role), chosen=active(role);
    const description=role==='target'?'每张目标应用全部搭配':single(role)?'可选单张 · 所有任务共用，不增加任务数':role==='shared'?'选中素材全部共用，不参与组合':'每项取一件 · 与其他服装类别全组合';
    return `<section class="input-field ${g.connected?'':'off'}" data-drop="${role}"><button class="port input ${g.connected?'connected':''}" data-input-port="${role}" type="button" aria-label="${esc(label)}输入端口"></button><div class="field-header"><label class="field-title"><input type="checkbox" class="input-toggle" role="switch" aria-label="启用${esc(label)}" data-enable="${role}" ${g.connected?'checked':''}><h3>${esc(label)}</h3></label><span class="grid-optional">${role==='target'?'必需':'可选'}</span><button class="field-action" data-clear="${role}" type="button">${single(role)?'不使用':'停用全部'}</button><button class="input-status" data-edit-role="${role}" type="button">${chosen.length?`${chosen.length} 张已连接`:role==='target'?'等待输入':'可选输入'}</button></div><div class="field-subtitle">${description}</div><div class="upload-grid">${g.items.map(id=>assets[id]?tile(role,assets[id],'input'):'').join('')}${upload(role)}</div><div class="input-caption"><span>${esc(label)}</span><span>${chosen.length?`已选 ${chosen.length} 张`:'未添加'}</span></div></section>`;
  }).join('');
  $('#policies').innerHTML=['✓ 保留人物身份',active('pose').length?'动作：使用统一参考':'动作：保留原姿态',active('background').length?'背景：使用统一参考':'背景：保留原背景'].map(x=>`<span>${x}</span>`).join('');
  requestAnimationFrame(drawWires);
  if(editingRole)renderInputEditor();
}
function renderInputEditor() {
  $('#input-editor-title').textContent=roles.find(r=>r[0]===editingRole)[1]+'素材';
  $('#input-editor-items').innerHTML=group(editingRole).items.map(id=>assets[id]?tile(editingRole,assets[id],'editor'):'').join('')+upload(editingRole);
}
function openInputEditor(role) { editingRole=role;renderInputEditor();$('#input-editor').showModal(); }
function renderPlan() {
  $('#task-count').textContent=plan.taskCount || 0;
  $('#formula').textContent=(plan.dimensions || []).map(d=>`${d.count} ${d.label}`).join(' × ')+(plan.pose?' · 共用1个动作':'')+(plan.background?' · 共用1张背景':'');
  $('#errors').textContent=(plan.errors || []).join('；');
  $('#tasks').innerHTML=plan.valid?plan.tasks.map((task,i)=>`<article class="task-card ${task.key===selectedKey?'active':''}" data-task-card="${task.key}"><div class="task-top"><label class="task-select"><input type="radio" name="task" data-select-task="${task.key}" ${task.key===selectedKey?'checked':''}>任务 ${i+1}</label><button type="button" data-detail="${task.key}">查看输入 / 提示词</button></div><p class="task-label">${esc(task.name)}</p><div class="task-refs">${task.refs.map(ref=>`<img src="${esc(ref.url)}" alt="${esc(ref.name)}" loading="lazy">`).join('')}</div><span class="hint">${task.refs.length} 张有序参考</span></article>`).join(''):'';
  renderButtons();
  $('#generate-all').textContent=`真实生成全部 ${plan.valid?plan.tasks.length:0} 项`;
}
function renderButtons() {
  const generating=runs.some(run=>run.mode==='live'&&run.status==='running');
  $('#simulate').disabled=pending||!plan.valid;
  $('#generate-selected').disabled=pending||!plan.valid||!liveReady||generating;
  $('#generate-all').disabled=pending||!plan.valid||!liveReady||generating;
}
function showTask(key) {
  const task=plan.tasks.find(t=>t.key===key); if(!task)return;
  selectedKey=key;renderPlan();
  $('#detail-title').textContent=task.name;
  $('#detail-refs').innerHTML=task.refs.map((ref,i)=>`<figure><button class="image-button" type="button" data-view-image="${esc(ref.url)}"><img src="${esc(ref.url)}" alt="${esc(ref.name)}"></button><figcaption>图${i+1} · ${esc(roles.find(r=>r[0]===ref.role)[1])}<br>${esc(ref.name)}</figcaption></figure>`).join('');
  $('#detail-prompt').value=task.prompt;
  $('#task-detail').showModal();
}
function showImage(url) { $('#large-image').src=url;$('#image-view').showModal(); }
function statusLabel(status) { return {queued:'等待执行',running:'执行中',succeeded:'真实生成成功',simulated:'模拟完成 · 无生成图片',failed:'失败',unknown:'待确认 · 未自动补发'}[status]||status; }
function renderRuns() {
  $('#runs').innerHTML=runs.length?runs.map(run=>`<article class="run"><div class="run-head"><strong>${run.mode==='live'?'真实生成':'模拟执行'} · ${run.tasks.length} 项</strong><span>${new Date(run.createdAt*1000).toLocaleString('zh-CN')} · ${run.status==='running'?'进行中':run.status==='interrupted'?'服务中断':'已结束'}</span></div><div class="run-tasks">${run.tasks.map((task,i)=>`<div class="run-item"><div>第${i+1}项 · ${esc(task.name)}</div><div class="run-state">${statusLabel(task.status)}</div>${task.resultUrl?`<button type="button" class="image-button" data-view-image="${esc(task.resultUrl)}"><img src="${esc(task.resultUrl)}" alt="本次真实生成结果"></button><a href="${esc(task.resultUrl)}" target="_blank" rel="noopener">查看原图</a>`:''}${task.error?`<p class="run-error">${esc(task.error)}</p>`:''}</div>`).join('')}</div></article>`).join(''):'<p class="hint">尚未执行。可以先模拟全部组合，再真实生成当前项。</p>';
  renderButtons();
}
async function execute(mode, all) {
  if(pending||!plan.valid)return;
  pending=true;renderPlan();
  const payload={requestId:crypto.randomUUID(),state:JSON.parse(JSON.stringify(state)),mode,taskKeys:all?plan.tasks.map(t=>t.key):[selectedTask().key]};
  // 先保存请求身份。网络中断后先恢复查询，不自动补发真实生成。
  localStorage.setItem('outfit-demo-pending',payload.requestId.replaceAll('-',''));
  try {
    const run=await post('/api/runs',payload);
    runs=[run,...runs.filter(r=>r.id!==run.id)];renderRuns();
    localStorage.removeItem('outfit-demo-pending');
    toast(mode==='live'?'已提交真实任务，刷新后会继续查询':'模拟执行已开始，不调用模型');
  } catch(e) { toast(e.message+'；若提交响应中断，刷新后将先查询原运行'); }
  finally {pending=false;renderPlan();}
}
async function poll() {
  for(const run of runs.filter(r=>r.status==='running')) {
    try {const latest=await api('/api/runs/'+run.id);runs=runs.map(r=>r.id===run.id?latest:r);}catch(e){$('#save-status').textContent='任务查询中断：'+e.message;}
  }
  renderRuns();
}
async function uploadFiles(role, fileList) {
  const files=[...fileList].filter(file=>file.type.startsWith('image/')).slice(0,single(role)?1:20);
  if(!files.length){toast('请使用图片文件');return;}
  $('#save-status').textContent='正在上传素材…';
  try {
    for(const file of files) {
      const asset=await api('/api/assets?role='+role+'&name='+encodeURIComponent(file.name),{method:'POST',headers:{'Content-Type':file.type},body:file});
      assets[asset.id]=asset;
      if(single(role)) {group(role).items=[asset.id];group(role).selected=[asset.id];}
      else {group(role).items.push(asset.id);group(role).selected.push(asset.id);}
      group(role).connected=true;
    }
    changed();
  }catch(e){toast('上传失败：'+e.message);changed();}
}
function chooseUpload(role) {
  const file=document.createElement('input');file.type='file';file.accept='image/*';file.multiple=!single(role);
  file.addEventListener('change',()=>uploadFiles(role,file.files));file.click();
}
function connect(role) {
  if(sourceRole!==role) {toast('请连接相同分类的端口');return;}
  const g=group(role);
  if(!g.items.length){toast('请先为此图片组上传素材');return;}
  g.connected=true;if(!g.selected.length)g.selected=single(role)?g.items.slice(0,1):g.items.slice();
  sourceRole=null;changed();toast('已连接'+roles.find(r=>r[0]===role)[1]);
}
function drawWires(pointer) {
  const svg=$('#wires');if(!state||state.mode!=='ports'){svg.replaceChildren();return;}
  const box=$('#workspace').getBoundingClientRect();
  const center=element=>{const r=element.getBoundingClientRect();return{x:r.left+r.width/2-box.left,y:r.top+r.height/2-box.top};};
  const curve=(a,b)=>`M${a.x},${a.y} C${a.x+40},${a.y} ${b.x-40},${b.y} ${b.x},${b.y}`;
  const paths=[];
  for(const [role] of roles){if(!group(role).connected)continue;const from=$(`[data-source-port="${role}"]`),to=$(`[data-input-port="${role}"]`);if(from&&to)paths.push(curve(center(from),center(to)));}
  if(pointer&&sourceRole){const from=$(`[data-source-port="${sourceRole}"]`);if(from)paths.push(curve(center(from),{x:pointer.x-box.left,y:pointer.y-box.top}));}
  svg.innerHTML=paths.map(d=>`<path d="${d}"></path>`).join('');
}

document.addEventListener('click',event=>{
  const button=event.target.closest('button');if(!button)return;
  if(button.dataset.mode){state.mode=button.dataset.mode;sourceRole=null;changed();}
  if(button.dataset.upload)chooseUpload(button.dataset.upload);
  if(button.dataset.editRole)openInputEditor(button.dataset.editRole);
  if(button.dataset.nodeView){state.previewNode=button.dataset.nodeView;renderNodeView();scheduleSave();}
  if(button.dataset.remove){const g=group(button.dataset.remove);g.items=g.items.filter(id=>id!==button.dataset.id);g.selected=g.selected.filter(id=>id!==button.dataset.id);if(!g.selected.length)g.connected=false;changed();}
  if(button.dataset.clear){const g=group(button.dataset.clear);g.selected=[];g.connected=false;changed();}
  if(button.dataset.detail)showTask(button.dataset.detail);
  if(button.dataset.viewImage)showImage(button.dataset.viewImage);
  if(button.dataset.sourcePort){sourceRole=button.dataset.sourcePort;renderInputs();toast('现在点击同名输入端口，或拖线连接');}
  if(button.dataset.inputPort){if(sourceRole)connect(button.dataset.inputPort);else{group(button.dataset.inputPort).connected=!group(button.dataset.inputPort).connected;changed();}}
});
document.addEventListener('change',event=>{
  const input=event.target;
  if(input.dataset.pick){const g=group(input.dataset.pick);g.selected=single(input.dataset.pick)?[input.dataset.id]:input.checked?[...g.selected.filter(id=>id!==input.dataset.id),input.dataset.id]:g.selected.filter(id=>id!==input.dataset.id);g.connected=!!g.selected.length;changed();}
  if(input.dataset.enable){const g=group(input.dataset.enable);g.connected=input.checked;if(g.connected&&!g.selected.length)g.selected=single(input.dataset.enable)?g.items.slice(0,1):g.items.slice();changed();}
  if(input.dataset.selectTask){selectedKey=input.dataset.selectTask;renderPlan();}
  if(['model','size','quality'].includes(input.id)){state.settings[input.id]=input.value;scheduleSave();refreshPlan();}
});
$('#instruction').addEventListener('input',event=>{state.settings.instruction=event.target.value;scheduleSave();refreshPlan();});
$('#simulate').addEventListener('click',()=>execute('simulation',true));
$('#generate-selected').addEventListener('click',()=>execute('live',false));
$('#generate-all').addEventListener('click',()=>execute('live',true));
$('#close-detail').addEventListener('click',()=>$('#task-detail').close());
$('#close-image').addEventListener('click',()=>$('#image-view').close());
$('#close-input-editor').addEventListener('click',()=>$('#input-editor').close());
$('#input-editor').addEventListener('close',()=>{editingRole=null;});
$('#sample-reset').addEventListener('click',()=>{
  for(const [role]of roles){const items=Object.values(assets).filter(a=>a.role===role&&a.source.startsWith('sample')).map(a=>a.id);const enabled=['target','pose','top','bottom'].includes(role)&&!!items.length;state.groups[role]={items,selected:enabled?items.slice(0,1):[],connected:enabled};}
  changed();toast('已恢复示例选择；历史运行结果仍保留');
});
document.addEventListener('dragover',event=>{const area=event.target.closest('[data-drop]');if(!area)return;event.preventDefault();area.classList.add('drop-hover');});
document.addEventListener('dragleave',event=>{const area=event.target.closest('[data-drop]');if(area&&!area.contains(event.relatedTarget))area.classList.remove('drop-hover');});
document.addEventListener('drop',event=>{const area=event.target.closest('[data-drop]');if(!area)return;event.preventDefault();area.classList.remove('drop-hover');uploadFiles(area.dataset.drop,event.dataTransfer.files);});
document.addEventListener('pointerdown',event=>{const port=event.target.closest('[data-source-port]');if(!port)return;sourceRole=port.dataset.sourcePort;dragging=false;});
document.addEventListener('pointermove',event=>{if(!sourceRole||!(event.buttons&1))return;dragging=true;drawWires({x:event.clientX,y:event.clientY});});
document.addEventListener('pointerup',event=>{if(!dragging)return;const input=document.elementFromPoint(event.clientX,event.clientY)?.closest('[data-input-port]');if(input)connect(input.dataset.inputPort);else{sourceRole=null;renderInputs();}dragging=false;});
window.addEventListener('resize',()=>drawWires());

async function boot() {
  try {
    const data=await api('/api/bootstrap');state=data.state;assets=Object.fromEntries(data.assets.map(a=>[a.id,a]));roles=data.roles;runs=data.runs;liveReady=data.liveReady;
    for(const[role]of roles)state.groups[role]??={items:[],selected:[],connected:false};
    $('#connection-status').textContent=liveReady?'● 已连接安装版 shiying API · 真实生成可用':data.liveReason;
    $('#connection-status').classList.toggle('ready',liveReady);
    const models=data.models.length?data.models:['gemini-3-pro-image-preview'];
    if(!models.includes(state.settings.model))state.settings.model=models[0];
    $('#model').innerHTML=models.map(m=>`<option value="${esc(m)}">${esc(m)}</option>`).join('');
    for(const key of ['model','size','quality','instruction'])$('#'+key).value=state.settings[key]||'';
    if(data.previousResult)$('#previous-image').innerHTML=`<button class="image-button" data-view-image="${esc(data.previousResult)}" type="button"><img src="${esc(data.previousResult)}" alt="此前真实API生成的动作与服装组合样张"></button>`;else $('#previous').hidden=true;
    const unresolved=localStorage.getItem('outfit-demo-pending');
    if(unresolved&&!runs.some(r=>r.id===unresolved)){try{runs.unshift(await api('/api/runs/'+unresolved));localStorage.removeItem('outfit-demo-pending');}catch{toast('上次提交结果未确认；没有自动补发，请先检查运行记录');}}
    renderInputs();renderNodeView();await refreshPlan();renderRuns();setInterval(poll,2500);
  }catch(e){$('#connection-status').textContent='演示加载失败：'+e.message;}
}
function renderNodeView() {
  const replicate=state.previewNode==='replicate';
  $('#workspace').hidden=replicate;$('#replicate-workspace').hidden=!replicate;
  $('.plan-section').hidden=replicate;$('.results-section').hidden=replicate;
  document.querySelectorAll('[data-node-view]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.nodeView===(replicate?'replicate':'batch'))));
  if(replicate)renderReplicate();else requestAnimationFrame(drawWires);
}
function renderReplicate() {
  const api=window.CanvasSpecialNodes;if(!api)return;
  state.replicateNode ??= {id:'replicate-preview',type:'poseReplicate',poseReplicateSchemaVersion:2,poseReplicateMode:'depth',poseReplicateProvider:'shiying',poseReplicateModel:state.settings.model,poseReplicateInputMode:'compact'};
  const node=state.replicateNode;
  $('#replicate-mode-switch').innerHTML=api.poseReplicateInputModeHtml(node);
  $('#replicate-body').innerHTML=api.poseReplicateBodyHtml(node,{providers:[{id:'shiying',name:'shiying',models:[$('#model').value]}]});
  $('#replicate-node').querySelectorAll('.preview-pose-port').forEach(port=>port.remove());
  for(const role of ['pose-reference','target-image','model-subject','scene','fabric-detail']){
    const port=document.createElement('span');port.className='port in pose-role-port preview-pose-port';port.dataset.inputRole=role;port.setAttribute('aria-hidden','true');$('#replicate-node').append(port);
  }
  api.bindPoseReplicate($('#replicate-node'),node,{previewOnly:true,toast,onChange:(_node,meta)=>{scheduleSave();if(meta?.render)renderReplicate();}});
  window.lucide?.createIcons?.();
  const run=$('#replicate-body [data-special-action="run-pose-replicate"]');if(run){run.disabled=true;run.querySelector('span').textContent='在安装版画布中生成';}
}
boot();
