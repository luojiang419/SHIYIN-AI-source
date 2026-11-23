/* 角色设定设计器独立演示；正式节点适配见任务 298。 */
'use strict';
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const roleNames = {same_character:'同一人物补充',face:'脸部身份',head:'头部 / 发型',clothing:'整套服装',clothing_front:'服装正面',clothing_back:'服装背面',hands:'双手',footwear:'鞋履'};
const partNames = {head_hair:'头发与头饰',face:'脸部',upper_clothing:'上装',back_clothing:'服装背面',lower_body:'下装',hands:'双手',footwear:'鞋履',other:'其他部位要求'};
const styleNames = {none:'跟随参考原貌',anime:'动漫',photo:'写实摄影',realistic_painting:'写实绘画',semi_realistic_anime:'半写实动漫',oil_painting:'油画',watercolor:'水彩',gouache:'水粉',colored_pencil:'彩铅', '3d':'3D 渲染'};
let config, compiled, references = [], selectedViews = [], activeTab = 'layout', result = null, busy = false, compileSequence = 0, startedAt = 0;
let timer, lastSample, compileTimer;

async function api(path, body) {
  const response = await fetch(path, body === undefined ? {} : {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : '请求失败，请检查参数');
  return data;
}
function status(text, mode = '') {
  $('#statusText').textContent = text;
  $('#statusBar').className = `status-bar ${mode}`;
}
function payload() {
  const parts = {};
  $$('[data-part]').forEach(input => { if (input.value.trim()) parts[input.dataset.part] = input.value; });
  return {views:selectedViews, references, style:$('#style').value, use_layout:$('#useLayout').checked,
    part_prompts:parts, hand_state:$('#handState').value, footwear_state:$('#footwearState').value,
    clothing_type:$('#clothingType').value, model:$('#model').value, resolution:$('#resolution').value};
}
function escapeHTML(text) { const node = document.createElement('span'); node.textContent = text; return node.innerHTML; }
function updateReferences() {
  const main = references[0];
  $('#mainImage').hidden = !main;
  $('#uploadHint').hidden = Boolean(main);
  $('.image-replace').hidden = !main;
  if (main) $('#mainImage').src = main.url;
  $('#extraReferences').replaceChildren();
  references.slice(1).forEach((ref, index) => {
    const row = document.createElement('div'); row.className = 'extra-reference';
    const image = document.createElement('img'); image.src = ref.url; image.alt = `部位参考 ${index + 1}`;
    const select = document.createElement('select'); select.setAttribute('aria-label', `参考 ${index+1} 的作用`);
    Object.entries(roleNames).forEach(([value, name]) => select.add(new Option(name, value)));
    select.value = ref.role;
    select.onchange = () => { ref.role = select.value; scheduleCompile(); };
    const remove = document.createElement('button'); remove.textContent = '×'; remove.setAttribute('aria-label','移除此参考');
    remove.onclick = () => { references.splice(index + 1, 1); updateReferences(); scheduleCompile(); };
    row.append(image, select, remove); $('#extraReferences').append(row);
  });
  $('#addReference').disabled = references.length >= 4 || !main || busy;
  $('#generateButton').disabled = !main || busy || !selectedViews.length;
}
function presetName() {
  return $$('[data-preset]').find(button => {
    const views = config.presets[button.dataset.preset] || [];
    return views.length === selectedViews.length && views.every(view => selectedViews.includes(view));
  })?.textContent || '自定义组合';
}
function scheduleCompile() { clearTimeout(compileTimer); compileTimer = setTimeout(compileCurrent, 150); }
async function compileCurrent() {
  const sequence = ++compileSequence;
  try {
    const next = await api('/api/compile', payload());
    if (sequence !== compileSequence) return;
    compiled = next;
    $('#viewCount').textContent = `${selectedViews.length} 视图`;
    $('#canvasSize').textContent = `${next.aspect_ratio} · ${$('#resolution').value.toUpperCase()}`;
    $('#canvasSize').title = `上游布局 ${next.width} × ${next.height}；API 请求 ${next.api_size}，以模型实际返回尺寸为准`;
    $('#layoutName').textContent = presetName();
    $$('[data-preset]').forEach(button => button.classList.toggle('active',button.textContent === presetName()));
    $('#layoutHint').textContent = $('#useLayout').checked ? '几何布局参考将作为第 2 张图片送入模型，仅提供位置，不提供外观。' : '当前仅使用文字布局指令，几何参考图不发送给模型。';
    $('#promptText').textContent = next.prompt;
    $('#referencePlan').replaceChildren();
    next.reference_plan.forEach(ref => {
      const span = document.createElement('span');
      const name = ref.role === 'character' ? (references[0] ? '主角色' : '主角色 · 待上传') : ref.role === 'layout' ? '布局图' : roleNames[ref.role];
      span.textContent = `图 ${ref.picture_number} · ${name}`;
      $('#referencePlan').append(span);
    });
    renderLayout(next.layout);
    if (!busy) status('准备就绪 · 可生成角色设定表');
    updateReferences();
  } catch (error) { if (sequence === compileSequence) { status(error.message, 'error'); $('#generateButton').disabled = true; } }
}
function silhouette(id) {
  if (id.startsWith('body_')) {
    if (id === 'body_left') return '<ellipse cx="53" cy="15" rx="9" ry="11"/><path d="M48 27Q60 24 61 44L56 64 59 92 48 92 44 65 45 42Z"/><path d="M55 30L67 57 62 60 50 40Z"/>';
    return '<ellipse cx="50" cy="15" rx="10" ry="11"/><path d="M34 29Q50 24 66 29L62 56 59 63 57 92 47 92 44 65 42 92 32 92 37 57Z"/><path d="M34 29L23 56 29 60 41 37ZM66 29L77 56 71 60 59 37Z"/>';
  }
  if (id.startsWith('face_')) {
    const side = ['face_left','face_right'].includes(id);
    return `<ellipse cx="50" cy="35" rx="${side ? 18 : 23}" ry="27"/><path d="M39 57L38 67Q15 68 12 93L88 93Q85 68 62 67L61 57Z"/>${id === 'face_back' ? '' : '<path d="M40 35H43M57 35H60" stroke="white" stroke-width="2"/>'}`;
  }
  if (id === 'hands') return '<path d="M20 78L13 47Q12 40 17 40L22 49 19 23Q19 17 24 20L29 42 28 15Q29 10 33 15L36 42 38 20Q40 15 43 20L43 47Q49 31 53 36L49 66 40 80ZM78 78L86 47Q88 40 83 40L77 49 80 23Q80 17 75 20L70 42 71 15Q70 10 66 15L63 42 61 20Q59 15 56 20L56 47Q50 31 46 36L50 66 60 80Z"/>';
  if (id === 'feet') return '<path d="M22 28H39L40 57Q42 64 45 69L43 81 13 81 12 70 20 56Z M62 28H79L80 57Q83 65 89 69L88 81 56 81 55 70 61 57Z"/>';
  return '<path d="M33 14L42 21H58L67 14 88 31 77 48 67 41V86H33V41L23 48 12 31Z"/>';
}
function renderLayout(layout) {
  const stage = $('#layoutStage'); stage.replaceChildren();
  stage.style.aspectRatio = `${layout.canvas[0]}/${layout.canvas[1]}`;
  layout.panels.forEach(panel => {
    const box = document.createElement('div');
    box.className = `layout-panel ${panel.id.startsWith('body_') ? 'body' : panel.id.startsWith('face_') ? '' : 'detail'}`;
    const [x,y,w,h] = panel.rect;
    Object.assign(box.style, {left:`${x*100}%`,top:`${y*100}%`,width:`${w*100}%`,height:`${h*100}%`});
    box.innerHTML = `<svg viewBox="0 0 100 100" fill="currentColor" aria-hidden="true">${silhouette(panel.id)}</svg><span class="panel-caption">${escapeHTML(config.views[panel.id])}</span>`;
    stage.append(box);
  });
}
function setTab(name) {
  activeTab = name;
  $$('[data-tab]').forEach(button => { button.classList.toggle('active',button.dataset.tab === name); button.setAttribute('aria-selected',String(button.dataset.tab === name)); });
  ['layout','result','crops','prompt'].forEach(tab => $(`#${tab}Panel`).hidden = tab !== name);
}
function showResult(job) {
  result = job;
  $('#resultEmpty').hidden = true;
  $('#resultContent').hidden = false;
  $('#sheetImage').src = job.url;
  $('#downloadSheet').href = job.url;
  $('#resultLabel').textContent = `本次结果：${job.views?.length || 0} 视图 · ${job.compiled.guide_enabled ? '布局参考开启' : '布局参考关闭'}`;
  $('#visualReview').hidden = !job.visual_review;
  $('#visualReview').textContent = job.visual_review ? `视觉复查：${job.visual_review.findings.join('；')}` : '';
  $('#resultMetrics').replaceChildren();
  [`${job.provider} / ${job.model}`,`${job.dimensions.join(' × ')} px`,`${job.elapsed_s ?? '—'} 秒 · API 返回`].forEach(text => { const span=document.createElement('span'); span.textContent=text; $('#resultMetrics').append(span); });
  $('#cropGrid').replaceChildren();
  (job.crops || []).forEach(crop => {
    const card = document.createElement('div'); card.className='crop-card';
    const image=document.createElement('img'); image.src=crop.url; image.alt=crop.name;
    const name=document.createElement('span'); name.textContent=crop.name;
    const download=document.createElement('a'); download.href=crop.url; download.download=`${crop.name}.png`; download.textContent='下载视图 ↓';
    card.append(image,name,download); $('#cropGrid').append(card);
  });
}
async function refreshExamples() {
  try {
    const examples = await api('/api/examples');
    $('#exampleCards').replaceChildren();
    if (!examples.length) { const p=document.createElement('p'); p.className='muted'; p.textContent='真实生成完成后显示在这里。'; $('#exampleCards').append(p); }
    examples.forEach(job => {
      const card=document.createElement('button'); card.className='example-card';
      const image=document.createElement('img'); image.src=job.url; image.alt=`${job.views.length} 视图生成案例`;
      const title=document.createElement('span'); title.className='example-title'; title.textContent=`${job.views.length} 视图 · ${job.compiled.guide_enabled ? '布局 ON' : '布局 OFF'}`;
      const meta=document.createElement('span'); meta.className='example-meta'; meta.textContent=job.visual_review?.label || `${job.dimensions.join(' × ')} · ${job.elapsed_s} 秒`;
      card.append(image,title,meta); card.onclick=()=>{ showResult(job); setTab('result'); status('正在查看已完成案例 · 左侧为当前生成设置'); };
      $('#exampleCards').append(card);
    });
    if (!result && examples.length) { showResult(examples.at(-1)); setTab('result'); }
  } catch(error) { status(error.message,'error'); }
}
function setBusy(value) {
  busy=value;
  $('#generateButton').innerHTML=value ? '<span>◌</span> 正在生成…' : '<span>✦</span> 生成角色设定表 <span class="arrow">↗</span>';
  $('#sampleButton').disabled=value;
  updateReferences();
  if (!value) { clearInterval(timer); $('#elapsed').textContent=''; }
}
async function watchJob(job) {
  setBusy(true); startedAt=Date.now();
  timer=setInterval(()=>$('#elapsed').textContent=`已等待 ${Math.floor((Date.now()-startedAt)/1000)} 秒`,1000);
  localStorage.setItem('character-sheet-lab-job',job.id);
  try {
    while (['queued','running'].includes(job.status)) {
      status(job.stage || '正在生成，请稍候…','running');
      await new Promise(resolve=>setTimeout(resolve,1800));
      job=await api(`/api/jobs/${job.id}`);
    }
    if (job.status !== 'succeeded') throw new Error(job.error || job.stage || '生成任务未完成');
    if (job.kind === 'sample') {
      references=[{url:job.url,role:'character'}]; lastSample=job.url; updateReferences();
      $('#sampleButton').textContent='载入演示角色'; await compileCurrent();
    } else { showResult(job); setTab('result'); await refreshExamples(); }
    status(`真实 API 生成完成 · ${job.elapsed_s} 秒 · 请检查人物与视角`);
    localStorage.removeItem('character-sheet-lab-job');
  } catch(error) { status(error.message,'error'); }
  finally { setBusy(false); }
}
async function upload(event, extra) {
  const file=event.target.files[0]; if (!file) return;
  try {
    if (file.size > 12*1024*1024) throw new Error('图片不能超过 12 MiB');
    const url=await new Promise((resolve,reject)=>{ const reader=new FileReader(); reader.onload=()=>resolve(reader.result); reader.onerror=reject; reader.readAsDataURL(file); });
    if (extra) { if (references.length >= 4) throw new Error('最多添加 3 张部位参考'); references.push({url,role:'same_character'}); }
    else references[0]={url,role:'character'};
    updateReferences(); await compileCurrent();
  } catch(error) { status(error.message,'error'); }
  event.target.value='';
}
function downloadJSON(data, name) {
  const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
  const link=document.createElement('a'); link.href=url; link.download=name; link.click(); setTimeout(()=>URL.revokeObjectURL(url),5000);
}
async function init() {
  try {
    config=await api('/api/config'); selectedViews=[...config.default.views];
    if (!config.presets.seven) config.presets.seven=['face_front','face_left','body_front','body_left','body_back','hands','feet'];
    Object.entries(config.views).forEach(([id,name])=>{
      const label=document.createElement('label'); const input=document.createElement('input'); input.type='checkbox'; input.value=id; input.checked=selectedViews.includes(id);
      input.onchange=()=>{ if (!input.checked && selectedViews.length===1) { input.checked=true; status('请至少保留一个视图','error'); return; } selectedViews=Object.keys(config.views).filter(view=>view===id ? input.checked : selectedViews.includes(view)); scheduleCompile(); };
      label.append(input,document.createTextNode(name)); $('#viewOptions').append(label);
    });
    Object.entries(partNames).forEach(([id,name])=>{ const label=document.createElement('label'); label.className='part-field'; const span=document.createElement('span'); span.textContent=name; const input=document.createElement('textarea'); input.dataset.part=id; input.maxLength=1000; input.placeholder='留空则保持参考外观'; input.oninput=scheduleCompile; label.append(span,input); $('#partPrompts').append(label); });
    config.styles.forEach(name=>$('#style').add(new Option(styleNames[name] || name,name)));
    config.models.forEach(name=>$('#model').add(new Option(name,name)));
    if (config.models.includes('gemini-3-pro-image-preview')) $('#model').value='gemini-3-pro-image-preview';
    if (config.sample) { lastSample=config.sample; references=[{url:config.sample,role:'character'}]; }
    else $('#sampleButton').textContent='生成演示角色';
    $$('[data-preset]').forEach(button=>button.onclick=()=>{ selectedViews=[...config.presets[button.dataset.preset]]; $$('#viewOptions input').forEach(input=>input.checked=selectedViews.includes(input.value)); scheduleCompile(); });
    $$('[data-tab]').forEach(button=>button.onclick=()=>setTab(button.dataset.tab));
    ['style','useLayout','model','resolution','handState','footwearState','clothingType'].forEach(id=>$(`#${id}`).onchange=scheduleCompile);
    $('#mainUpload').onchange=event=>upload(event,false); $('#extraUpload').onchange=event=>upload(event,true);
    $('#mainUploadLabel').onkeydown=event=>{ if (event.key==='Enter' || event.key===' ') { event.preventDefault(); $('#mainUpload').click(); } };
    $('#addReference').onclick=()=>$('#extraUpload').click();
    $('#sampleButton').onclick=async()=>{ if (lastSample) { references=[{url:lastSample,role:'character'}]; updateReferences(); await compileCurrent(); } else { try { await watchJob(await api('/api/sample',{})); } catch(error) { status(error.message,'error'); setBusy(false); } } };
    $('#generateButton').onclick=async()=>{ if (busy) return; setBusy(true); try { const data={...payload(),request_id:crypto.randomUUID().replaceAll('-','')}; localStorage.setItem('character-sheet-lab-job',data.request_id); const job=await api('/api/generate',data); await watchJob(job); } catch(error) { status(error.message,'error'); setBusy(false); } };
    $('#refreshExamples').onclick=refreshExamples;
    $('#copyPrompt').onclick=async()=>{ try { await navigator.clipboard.writeText(compiled.prompt); status('已复制当前编译提示词'); } catch { status('复制失败，可在提示词区手动选择复制','error'); } };
    $('#exportJson').onclick=()=>downloadJSON({schema:'shiyin-character-sheet-demo-v1',settings:payload(),compiled},'角色设定设计器.json');
    $('#openResult').onclick=()=>{ $('#imageDialog img').src=result.url; $('#imageDialog').showModal(); };
    $('#aboutButton').onclick=()=>$('#aboutDialog').showModal();
    $$('.dialog-close').forEach(button=>button.onclick=()=>button.closest('dialog').close());
    await compileCurrent(); await refreshExamples();
    const previous=localStorage.getItem('character-sheet-lab-job');
    if (previous) { try { await watchJob(await api(`/api/jobs/${previous}`)); } catch(error) { status(error.message,'error'); } }
  } catch(error) { status(`演示初始化失败：${error.message}`,'error'); }
}
init();
