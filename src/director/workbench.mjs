import * as native from 'director:legacy';
import {clone,metadata,baseProject,projectStamp,addPlan,loadPlan,anchorsToProject,validateProject,validateAnchorCoverage,lightingDefaults} from './core.mjs';
import {runDirectorAgent} from './agent.mjs';
import {createHostClient} from './host.mjs';
import {recordVideo} from './media.mjs';
import {createRuntime} from './runtime.mjs';
import {mountPosePanel} from './storyboarder/panel.mjs';
import {hasNativeAnimation,nativeTracks} from './storyboarder/animation.mjs';
import './workbench.css';

const {store,THREE}=native,host=createHostClient(),runtime=createRuntime(native);
const posePanel=mountPosePanel(native,{isBusy:()=>busy(),onError:message=>status(message,true)});
let panel,button,providers=[],activeTab='create',open=false,job=null,exportJob=null,exporting=false,exportSaving=false,previewing=false,disposed=false,refreshFrame=0,jobTimer=null,jobStarted=0;
let statusText='选择编辑范围，或先记录关键机位。',statusError=false;
const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const state=()=>store.getState(),data=()=>metadata(state().project);
const persist=value=>state().setDirectorMetadata({...data(),...value});
function status(text,error=false){statusText=String(text||'');statusError=error;refreshStatus();}
function refreshStatus(){if(!panel)return;panel.querySelector('[data-status]').textContent=statusText+(job?` · 已等待 ${Math.floor((Date.now()-jobStarted)/1000)} 秒`:'');panel.querySelector('.director-workbench-status').dataset.error=String(statusError);}
function allReferences(){return [...(host.session.references||[]),...(data().references||[])];}
function busy(){return Boolean(job||exporting||previewing);}
function checkEditable(){if(busy())throw new Error('请等待当前任务完成，或先取消任务');}
function guarded(callback){return async event=>{try{await callback(event);}catch(error){status(error.message||String(error),true);}};}
function bindAction(name,callback){panel.querySelector(`[data-action="${name}"]`)?.addEventListener('click',guarded(callback));}
function updateBusy(){
  if(!panel)return;
  panel.querySelectorAll('[data-edit]').forEach(control=>control.disabled=busy());
  panel.querySelector('[data-action="cancel"]').hidden=!job;
  panel.querySelector('[data-action="cancel-export"]').hidden=!exportJob||!exporting||exportSaving;
  const play=panel.querySelector('[data-action="play-plan"]');if(play)play.disabled=busy()||(!state().project.timeline.tracks.length&&!hasNativeAnimation(state().project));
}
function chooseTab(tab){activeTab=tab;panel.querySelectorAll('[data-tab]').forEach(item=>item.setAttribute('aria-selected',String(item.dataset.tab===tab)));panel.querySelectorAll('[data-page]').forEach(item=>item.hidden=item.dataset.page!==tab);refresh();}
function setOpen(value){open=Boolean(value);if(open)store.setState({storyboarderPoseEditing:false});if(panel)panel.hidden=!open;if(button)button.setAttribute('aria-expanded',String(open));if(!open)runtime.stopFly();}
function optionsForModels(providerId){return (providers.find(item=>item.id===providerId)?.chat_models||[]).map(model=>`<option value="${esc(model)}">${esc(model)}</option>`).join('');}
function saveAi(){
  persist({ai:{...data().ai,provider:panel.querySelector('[data-provider]').value,model:panel.querySelector('[data-model]').value,
    instruction:panel.querySelector('[data-instruction]').value.slice(0,6000),scope:panel.querySelector('[data-scope]').value,useAnchors:panel.querySelector('[data-use-anchors]').checked}});
}
function refresh(){
  if(!panel||disposed||globalThis.__shiyinDirectorPreview)return;
  const current=state(),meta=data();
  panel.style.bottom=`${40+(current.timelineOpen?current.timelineHeight:0)}px`;
  for(const [selector,value] of [['[data-instruction]',meta.ai.instruction||''],['[data-scope]',meta.ai.scope||'camera']]){
    const control=panel.querySelector(selector);if(document.activeElement!==control)control.value=value;
  }
  const anchorToggle=panel.querySelector('[data-use-anchors]');if(anchorToggle&&document.activeElement!==anchorToggle)anchorToggle.checked=Boolean(meta.ai.useAnchors);
  panel.querySelector('[data-selection]').textContent=`当前机位：${current.project.cameras.find(item=>item.id===current.project.activeCameraId)?.name||'未选择'} · 已选 ${current.selectedObjectIds?.length||0} 个对象`;
  const anchors=panel.querySelector('[data-anchors]');
  anchors.innerHTML=meta.anchors.length?meta.anchors.map((anchor,index)=>`<div class="card" draggable="true" data-anchor="${esc(anchor.id)}"><div class="row"><strong>${index+1}. ${esc(anchor.name)}</strong><button class="subtle" data-anchor-action="remove" data-id="${esc(anchor.id)}" aria-label="删除机位锚点 ${index+1}" ${busy()?'disabled':''}>删除</button></div><button class="subtle" data-anchor-action="restore" data-id="${esc(anchor.id)}" aria-label="回看机位锚点 ${index+1}">${anchor.preview?`<img src="${esc(anchor.preview)}" alt="机位锚点 ${index+1}">`:'回看机位'}</button><div class="row"><button data-anchor-action="up" data-id="${esc(anchor.id)}" ${index===0||busy()?'disabled':''}>上移</button><button data-anchor-action="down" data-id="${esc(anchor.id)}" ${index===meta.anchors.length-1||busy()?'disabled':''}>下移</button><button data-anchor-action="export" data-id="${esc(anchor.id)}" ${busy()?'disabled':''}>导出图片</button></div></div>`).join(''):'<p class="muted">调整视角后记录机位。记录两个以上机位即可生成运镜。</p>';
  panel.querySelector('[data-anchor-count]').textContent=`机位锚点 · ${meta.anchors.length}/24`;
  panel.querySelector('[data-plans]').innerHTML=meta.plans.length?meta.plans.map(plan=>`<div class="card ${plan.id===meta.selectedPlanId?'selected':''}">${plan.preview?`<img src="${esc(plan.preview)}" alt="${esc(plan.name)}">`:''}<strong>${esc(plan.name)}</strong><p class="muted">${Number(plan.snapshot?.timeline?.durationSeconds||0).toFixed(1)} 秒 · ${new Date(plan.createdAt).toLocaleString('zh-CN')}</p>${plan.instruction?`<p>${esc(plan.instruction)}</p>`:''}<div class="row"><button data-plan-action="load" data-id="${esc(plan.id)}" ${busy()?'disabled':''}>载入</button><button data-plan-action="edit" data-id="${esc(plan.id)}">编辑指令</button><button data-plan-action="delete" data-id="${esc(plan.id)}" ${busy()?'disabled':''}>删除</button></div></div>`).join(''):'<p class="muted">保存当前场景，或生成一个新的导演方案。每个方案保留完整场景和时间轴。</p>';
  const references=allReferences();
  panel.querySelector('[data-references]').innerHTML=references.map((item,index)=>`<div class="reference"><span title="${esc(item.name||item.text||'')}" >${item.kind==='text'?'文本':item.kind==='video'?'视频':'图片'} · ${esc(item.name||item.text?.slice(0,40)||`参考 ${index+1}`)}</span>${index>=(host.session.references||[]).length?`<button class="subtle" data-remove-reference="${index-(host.session.references||[]).length}" ${busy()?'disabled':''}>移除</button>`:'<small class="muted">画布</small>'}</div>`).join('');
  const lighting={...lightingDefaults,...current.project.scene.directorLighting};
  panel.querySelectorAll('[data-light]').forEach(control=>{
    if(document.activeElement===control)return;
    if(control.type==='checkbox')control.checked=lighting[control.dataset.light];else control.value=lighting[control.dataset.light];
    const label=panel.querySelector(`[data-light-value="${control.dataset.light}"]`);if(label)label.textContent=String(lighting[control.dataset.light]);
  });
  updateBusy();refreshStatus();
}
function scheduleRefresh(){if(!refreshFrame)refreshFrame=requestAnimationFrame(()=>{refreshFrame=0;refresh();});}
function recordAnchor(){
  checkEditable();const meta=data();if(meta.anchors.length>=24)throw new Error('最多记录 24 个机位锚点');
  const view=runtime.capture(),nativeTransform={position:native.viewToCameraPosition(view),rotation:native.lookAtRotation(view.position,view.target)};
  meta.anchors.push({id:crypto.randomUUID(),name:`机位 ${meta.anchors.length+1}`,view,native:nativeTransform,preview:runtime.thumbnail()});
  persist({anchors:meta.anchors});status('机位已记录，可拖动或使用上移、下移调整顺序。');
}
async function commitPlan(snapshot,{name,instruction='',signal}={}){
  validateProject(snapshot);const baseStamp=projectStamp(state().project);
  status('正在检查场景预览…');const preview=await previewSnapshot(snapshot,signal);signal?.throwIfAborted();
  if(projectStamp(state().project)!==baseStamp)throw new Error('预览期间场景已变更，本次结果未应用');
  const previous=state().project;
  state().applyDirectorProject(addPlan(previous,{name,instruction,snapshot,preview}));showPlanResult(previous,snapshot);status('方案已保存，可在“方案”中切换或继续编辑。');
}
function showPlanResult(previous,next){
  const cameraChanged=JSON.stringify(previous.cameras)!==JSON.stringify(next.cameras)||next.timeline.tracks.some(track=>track.targetType==='camera');
  state().setViewMode(cameraChanged?'camera':'director');
  if((next.timeline.tracks.length||hasNativeAnimation(next))&&!state().timelineOpen)state().toggleTimeline();
}
function playPlan(){checkEditable();if(!state().project.timeline.tracks.length&&!hasNativeAnimation(state().project))throw new Error('当前方案没有运动轨道');
  if(state().project.timeline.tracks.some(track=>track.targetType==='camera'))state().setViewMode('camera');
  if(!state().timelineOpen)state().toggleTimeline();state().setTimelineTime(0);state().setTimelinePlaying(true);status('正在播放当前方案，可在底部时间轴暂停或拖动查看。');}
async function previewSnapshot(snapshot,signal){
  previewing=true;updateBusy();
  try{return await runtime.preview(snapshot,signal);}finally{previewing=false;updateBusy();}
}
async function generate(){
  checkEditable();saveAi();const settings=data().ai;
  if(!settings.instruction?.trim())throw new Error('请输入场景、动作或运镜要求');
  if(!settings.provider||!settings.model)throw new Error('请先选择已配置的 AI 助手模型');
  const base=clone(state().project),ids=[...(state().selectedObjectIds||[])];
  const controller=new AbortController();job=controller;jobStarted=Date.now();jobTimer=setInterval(refreshStatus,1000);status('正在读取画布输入…');updateBusy();
  try{
    const connected=await host.request('storyai:director-get-inputs',{},10000);
    controller.signal.throwIfAborted();
    const references=clone([...(connected||[]),...(data().references||[])]);
    if(references.filter(item=>item.kind==='image').length>20||references.filter(item=>item.kind==='video').length>3)throw new Error('一次最多使用 20 张图片和 3 个视频参考，请减少输入素材');
    const anchors=settings.useAnchors?data().anchors:[];
    const nativeCharacters=[...native.storyboarderEngine.instances.values()].filter(instance=>settings.scope==='scene'||(settings.scope==='selected'&&ids.includes(instance.id))).map(instance=>{
      instance.root.updateWorldMatrix(true,true);
      return {id:instance.id,model:instance.model.id,storyboarder:native.storyboarderEngine.snapshot(instance),poseProbes:native.storyboarderEngine.poseProbes(instance.id),
        boneAxes:[...instance.bones].filter(([name])=>['LeftArm','RightArm','LeftForeArm','RightForeArm','LeftUpLeg','RightUpLeg','Head'].includes(name)).map(([name,bone])=>({name,worldQuaternion:bone.getWorldQuaternion(new THREE.Quaternion()).toArray(),worldPosition:bone.getWorldPosition(new THREE.Vector3()).toArray()}))};
    });
    if(settings.useAnchors&&(anchors.length<2||settings.scope==='selected'))throw new Error('按锚点运镜需要至少两个机位锚点，并选择“只改当前机位”或“整场景”');
    const result=await runDirectorAgent({project:base,instruction:settings.instruction,scope:settings.scope||'camera',selectedIds:ids,
      cameraId:base.activeCameraId,anchors,references,nativeCharacters,signal:controller.signal,isCurrent:stamp=>!disposed&&projectStamp(state().project)===stamp,
      validateResult:result=>{
        validateAnchorCoverage(result,anchors,base.activeCameraId);
        if(nativeCharacters.length&&/连续|动画|招手|挥手|挥动|跳跃|走路|跑步/.test(settings.instruction)&&!/静态|定格|不要.*(?:动画|连续)/.test(settings.instruction)){
          const waving=/招手|挥手|挥动/.test(settings.instruction),changed=nativeTracks(result).filter(track=>nativeCharacters.some(item=>item.id===track.targetId)&&JSON.stringify(track)!==JSON.stringify(nativeTracks(base).find(item=>item.targetId===track.targetId)));
          const moving=changed.some(track=>track.keyframes.length>=2&&Object.keys(track.keyframes.reduce((names,frame)=>({...names,...frame.pose.skeleton}),{})).some(name=>(!waving||/Arm|Hand/.test(name))&&new Set(track.keyframes.map(frame=>JSON.stringify(frame.pose.skeleton[name]?.rotation||result.objects.find(item=>item.id===track.targetId).characterRig.storyboarder.skeleton[name]?.rotation))).size>1));
          if(!moving)throw new Error('要求的是连续人物动作，结果必须包含实际变化的原生骨骼关键帧；招手应有手臂或手腕的交替旋转。请使用 nativeAnimation，不能只改静态姿势或整体位置。');
          if(waving&&/肩膀|肩部|举手|抬手|抬.*手/.test(settings.instruction)){
            const sides=/右手|右臂/.test(settings.instruction)?['Right']:/左手|左臂/.test(settings.instruction)?['Left']:['Left','Right'];
            for(const track of changed){const measured=native.storyboarderEngine.measureAnimation(result,track.targetId),samples=measured.flatMap(frame=>sides.filter(side=>frame[side+'Hand']&&frame[side+'Arm']).map(side=>({hand:frame[side+'Hand'][1],shoulder:frame[side+'Arm'][1]}))).sort((a,b)=>(b.hand-b.shoulder)-(a.hand-a.shoulder)),best=samples[0];
              if(best&&best.hand<best.shoulder-0.06)throw new Error(`原生骨骼实际采样中手最高相对肩膀仍不足：手 ${best.hand.toFixed(2)} 米，肩 ${best.shoulder.toFixed(2)} 米。请参考 nativeCharacters.poseProbes 中的抬手旋转实测值，修正上臂后重新提交原生动作，不能只凭本地Z角猜测抬手。`);
            }
          }
        }
      },
      onProgress:text=>status(text),request:async (body,signal)=>{
        const response=await fetch('/api/canvas-llm',{method:'POST',headers:{'Content-Type':'application/json'},signal,
          body:JSON.stringify({...body,provider:settings.provider,model:settings.model,ms_model:settings.provider==='modelscope'?settings.model:'',retry_524:0})});
        const value=await response.json().catch(()=>({}));if(!response.ok)throw new Error(typeof value.detail==='string'?value.detail:value.detail?.message||`AI 请求失败（${response.status}）`);return value;
      }});
    controller.signal.throwIfAborted();await commitPlan(result.project,{name:result.name,instruction:settings.instruction,signal:controller.signal});
    if(result.summary)status(result.summary+((result.project.timeline.tracks.length||hasNativeAnimation(result.project))?' 点击“播放当前方案”查看运动。':''));chooseTab('plans');
  }catch(error){status(controller.signal.aborted?'已取消生成，原场景保留。':error.message,true);}
  finally{if(job===controller)job=null;clearInterval(jobTimer);jobTimer=null;updateBusy();refresh();}
}
async function loadProviders(){
  try{
    const response=await fetch('/api/providers');if(!response.ok)throw new Error('无法加载 AI 助手配置');const value=await response.json();
    providers=(value.providers||[]).filter(item=>item.enabled!==false&&item.chat_models?.length);
    const saved=data().ai,provider=providers.find(item=>item.id===saved.provider)||providers.find(item=>item.id===value.default_provider_ids?.chat)||providers[0];
    panel.querySelector('[data-provider]').innerHTML=providers.length?providers.map(item=>`<option value="${esc(item.id)}">${esc(item.name||item.label||item.id)}</option>`).join(''):'<option value="">请先在设置中配置 AI 助手</option>';
    if(provider){panel.querySelector('[data-provider]').value=provider.id;panel.querySelector('[data-model]').innerHTML=optionsForModels(provider.id);if(provider.chat_models.includes(saved.model))panel.querySelector('[data-model]').value=saved.model;}
  }catch(error){status(error.message,true);}
}
function showTour(){
  if(new URLSearchParams(location.search).has('director-preview'))return;
  try{if(localStorage.getItem('shiyin.director-tour.v1'))return;}catch{}
  const tour=document.createElement('div');tour.className='director-tour';tour.setAttribute('role','dialog');tour.setAttribute('aria-modal','true');tour.setAttribute('aria-label','导演台新功能引导');
  tour.innerHTML='<div><h2>把构图变成导演方案</h2><p>① 保留原有搭景、人物姿态和时间轴操作。右上角“AI 导演”打开新增工作台。</p><p>② 在“机位”中记录构图、排列顺序，再生成运镜；也可直接输入动作或镜头要求。</p><p>③ 每个方案保存独立场景。视频导出后会直接回到画布。</p><button type="button">开始创作</button></div>';
  tour.querySelector('button').onclick=()=>{try{localStorage.setItem('shiyin.director-tour.v1','1');}catch{}tour.remove();button?.focus();};document.body.appendChild(tour);tour.querySelector('button').focus();
}
function mount(){
  if(panel||!document.querySelector('.top-bar-actions'))return;
  button=document.createElement('button');button.className='top-bar-action-button director-workbench-toggle';button.type='button';button.textContent='AI 导演';button.setAttribute('aria-expanded','false');button.onclick=()=>setOpen(!open);
  document.querySelector('.top-bar-actions').prepend(button);
  panel=document.createElement('aside');panel.className='director-workbench';panel.hidden=true;panel.setAttribute('aria-label','AI 导演工作台');
  panel.innerHTML=`<header class="director-workbench-header"><strong>AI 导演</strong><button class="subtle" data-action="help" aria-label="使用帮助">?</button><button class="subtle" data-action="close" aria-label="关闭 AI 导演面板">×</button></header>
  <nav class="director-workbench-tabs" role="tablist" aria-label="导演功能"><button role="tab" data-tab="create">创作</button><button role="tab" data-tab="anchors">机位</button><button role="tab" data-tab="plans">方案</button><button role="tab" data-tab="lights">灯光</button></nav>
  <div class="director-workbench-scroll"><section data-page="create"><p class="muted" data-selection></p><label>修改范围<select data-scope data-edit><option value="camera">只改当前机位</option><option value="selected">只改已选对象</option><option value="scene">整场景</option></select></label><label>AI 助手<select data-provider data-edit><option value="">正在加载…</option></select></label><label>模型<select data-model data-edit></select></label><label>导演要求<textarea data-instruction maxlength="6000" placeholder="保留人物动作，让镜头从右后方缓慢绕到正面。" data-edit></textarea></label><div class="row"><button class="primary" data-action="generate" data-edit>生成新方案</button><button data-action="cancel" hidden>取消生成</button></div><p class="muted">支持静态摆姿、布景和镜头／物体整体运动。修改人物请选择“只改已选对象”或“整场景”；人物关节支持原生动作关键帧与连续播放。</p><p class="muted">原场景保留，成功后新增方案。可参考画布输入或本地图片／视频。</p><div class="list" data-references></div><button data-action="upload" data-edit>添加图片 / 视频参考</button><input type="file" data-file accept="image/*,video/*" multiple hidden></section>
  <section data-page="anchors" hidden><strong data-anchor-count>机位锚点</strong><div class="row"><button class="primary" data-action="anchor" data-edit>记录当前视角</button><button data-action="fly" data-edit>自由取景</button></div><p class="muted">自由取景：WASD 移动，空格上升，Shift 下降，滚轮调焦，右键记录，左键或 Esc 退出。</p><div class="list" data-anchors></div><label>运镜时长（秒）<input type="number" min="0.2" max="300" step="0.1" value="5" data-duration data-edit></label><button data-action="motion" data-edit>按机位顺序生成运镜</button><p class="muted">使用当前机位，保留人物及其他机位动画。锚点可拖动排序，也可作为 AI 运镜参考。</p></section>
  <section data-page="plans" hidden><button class="primary" data-action="play-plan" data-edit>播放当前方案</button><label>方案名称<input type="text" maxlength="80" data-plan-name placeholder="当前场景方案" data-edit></label><button data-action="save-plan" data-edit>保存当前场景为方案</button><div class="list" data-plans></div><p class="muted">最多保留 12 个方案；载入前自动保存尚未归档的编辑。删除后可使用原导演台撤销恢复。</p></section>
  <section data-page="lights" hidden><label class="check">环境光<input type="checkbox" data-light="globalEnabled" data-edit></label><label>环境光强度 <span data-light-value="globalIntensity"></span><input type="range" min="0" max="5" step="0.05" data-light="globalIntensity" data-edit></label><label class="check">太阳光<input type="checkbox" data-light="sunEnabled" data-edit></label><label>太阳方位（度） <span data-light-value="azimuth"></span><input type="range" min="-180" max="180" step="1" data-light="azimuth" data-edit></label><label>太阳高度（度） <span data-light-value="elevation"></span><input type="range" min="-10" max="90" step="1" data-light="elevation" data-edit></label><label>太阳光强度 <span data-light-value="intensity"></span><input type="range" min="0" max="10" step="0.1" data-light="intensity" data-edit></label><label>太阳光颜色<input type="color" data-light="color" data-edit></label><label class="check">投射阴影<input type="checkbox" data-light="shadows" data-edit></label><label class="check">天空<input type="checkbox" data-light="sky" data-edit></label><p class="muted">灯光跟随工程和方案保存，并用于截图与视频。使用全景背景时保留原背景。</p><button data-action="reset-lights" data-edit>恢复默认灯光</button></section></div>
  <footer class="director-workbench-status" role="status" aria-live="polite"><span data-status></span><div class="progress" hidden data-export-progress><i style="width:0%"></i></div><button data-action="cancel-export" hidden>取消视频导出</button></footer>`;
  document.body.appendChild(panel);
  const anchorLabel=document.createElement('label');anchorLabel.className='check';anchorLabel.innerHTML='按已记录机位规划运镜<input type="checkbox" data-use-anchors data-edit>';
  panel.querySelector('[data-instruction]').closest('label').after(anchorLabel);
  panel.querySelectorAll('[data-tab]').forEach(control=>control.onclick=()=>chooseTab(control.dataset.tab));
  bindAction('close',()=>setOpen(false));bindAction('help',()=>{try{localStorage.removeItem('shiyin.director-tour.v1');}catch{}showTour();});
  bindAction('anchor',recordAnchor);bindAction('fly',()=>{checkEditable();return runtime.startFly(()=>{try{recordAnchor();}catch(error){status(error.message,true);}});});
  bindAction('generate',generate);bindAction('cancel',()=>job?.abort(new Error('已取消生成')));bindAction('cancel-export',()=>exportJob?.abort(new Error('已取消视频导出')));
  bindAction('play-plan',playPlan);
  bindAction('motion',async()=>{checkEditable();const project=anchorsToProject(state().project,data().anchors,Number(panel.querySelector('[data-duration]').value));await commitPlan(project,{name:'机位运镜',instruction:`按 ${data().anchors.length} 个机位顺序运镜`});state().setViewMode('camera');chooseTab('plans');});
  bindAction('save-plan',()=>{checkEditable();state().applyDirectorProject(addPlan(state().project,{name:panel.querySelector('[data-plan-name]').value||undefined,preview:runtime.thumbnail()}));status('当前场景已保存。');});
  bindAction('reset-lights',()=>{checkEditable();runtime.setLighting(lightingDefaults);});
  panel.querySelectorAll('[data-light]').forEach(control=>control.addEventListener('input',guarded(()=>{checkEditable();const value=control.type==='checkbox'?control.checked:control.type==='color'?control.value:Number(control.value);runtime.setLighting({...lightingDefaults,...state().project.scene.directorLighting,[control.dataset.light]:value});const label=panel.querySelector(`[data-light-value="${control.dataset.light}"]`);if(label)label.textContent=String(value);})));
  panel.querySelector('[data-provider]').addEventListener('change',()=>{panel.querySelector('[data-model]').innerHTML=optionsForModels(panel.querySelector('[data-provider]').value);saveAi();});
  for(const selector of ['[data-model]','[data-scope]','[data-instruction]','[data-use-anchors]'])panel.querySelector(selector).addEventListener('change',saveAi);
  panel.addEventListener('click',guarded(async event=>{
    const anchorButton=event.target.closest('[data-anchor-action]'),planButton=event.target.closest('[data-plan-action]'),remove=event.target.closest('[data-remove-reference]');
    if(anchorButton){checkEditable();const meta=data(),index=meta.anchors.findIndex(item=>item.id===anchorButton.dataset.id),anchor=meta.anchors[index];if(!anchor)return;
      if(anchorButton.dataset.anchorAction==='restore')globalThis.ShiyinDirectorViewport?.restore(anchor.view);
      if(anchorButton.dataset.anchorAction==='remove'){meta.anchors.splice(index,1);persist({anchors:meta.anchors});}
      if(['up','down'].includes(anchorButton.dataset.anchorAction)){const to=index+(anchorButton.dataset.anchorAction==='up'?-1:1);if(to>=0&&to<meta.anchors.length){[meta.anchors[index],meta.anchors[to]]=[meta.anchors[to],meta.anchors[index]];persist({anchors:meta.anchors});}}
      if(anchorButton.dataset.anchorAction==='export'){
        globalThis.ShiyinDirectorViewport?.restore(anchor.view);await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        await host.request('storyai:director-captures-sent',{captures:[{dataUrl:runtime.captureImage(),fileName:`${anchor.name}.png`}]});status('机位图片已保存到画布。');
      }
    }
    if(planButton){const plan=data().plans.find(item=>item.id===planButton.dataset.id);if(!plan)return;
      if(planButton.dataset.planAction==='edit'){panel.querySelector('[data-instruction]').value=plan.instruction||'';saveAi();chooseTab('create');}
      if(planButton.dataset.planAction==='load'){checkEditable();const previous=state().project,next=loadPlan(previous,plan.id);await previewSnapshot(baseProject(next));state().applyDirectorProject(next);showPlanResult(previous,next);status((next.timeline.tracks.length||hasNativeAnimation(next))?'方案已载入，点击“播放当前方案”查看运动。':'方案已载入。');}
      if(planButton.dataset.planAction==='delete'){checkEditable();const meta=data();meta.plans=meta.plans.filter(item=>item.id!==plan.id);if(meta.selectedPlanId===plan.id)meta.selectedPlanId='';persist(meta);}
    }
    if(remove){checkEditable();const refs=data().references;refs.splice(Number(remove.dataset.removeReference),1);persist({references:refs});}
  }));
  let dragged='';panel.addEventListener('dragstart',event=>{const item=event.target.closest('[data-anchor]');if(!item||busy()){event.preventDefault();return;}dragged=item.dataset.anchor;event.dataTransfer.setData('text/plain',dragged);});
  panel.addEventListener('dragover',event=>{if(dragged&&event.target.closest('[data-anchor]'))event.preventDefault();});
  panel.addEventListener('drop',guarded(event=>{event.preventDefault();checkEditable();const target=event.target.closest('[data-anchor]');if(!target||!dragged)return;const anchors=data().anchors,from=anchors.findIndex(item=>item.id===dragged),to=anchors.findIndex(item=>item.id===target.dataset.anchor);if(from>=0&&to>=0){anchors.splice(to,0,anchors.splice(from,1)[0]);persist({anchors});}dragged='';}));
  bindAction('upload',()=>{checkEditable();panel.querySelector('[data-file]').click();});
  panel.querySelector('[data-file]').addEventListener('change',guarded(async event=>{
    checkEditable();const files=[...event.target.files];event.target.value='';if(!files.length)return;
    const refs=data().references;if(refs.length+files.length>23)throw new Error('最多添加 20 张图片和 3 个视频参考');
    status('正在上传参考素材…');const uploaded=await host.request('storyai:director-upload-reference',{files});persist({references:[...data().references,...uploaded]});status('参考素材已添加。');
  }));
  const ai=data().ai;panel.querySelector('[data-instruction]').value=ai.instruction||'';panel.querySelector('[data-scope]').value=ai.scope||'camera';panel.querySelector('[data-use-anchors]').checked=Boolean(ai.useAnchors);
  chooseTab(activeTab);loadProviders();showTour();observer.disconnect();
}

globalThis.ShiyinDirectorEnhancements={...runtime,
  async recordVideo(options){
    if(job)throw new Error('请先等待或取消 AI 编排');
    exportJob=new AbortController();exporting=true;setOpen(true);updateBusy();
    const progress=panel?.querySelector('[data-export-progress]');if(progress)progress.hidden=false;
    try{return await recordVideo(options,{signal:exportJob.signal,onProgress:value=>{status(`正在导出视频 · ${value}%`);if(progress)progress.firstElementChild.style.width=`${value}%`;}});}
    catch(error){finishExport();status(error.message,true);throw error;}
  },
  async sendVideo(payload){
    exportSaving=true;updateBusy();status('正在保存视频到画布…');
    try{exportJob?.signal.throwIfAborted();await host.request('storyai:director-video-sent',payload);status('视频已保存到画布，可连接下游视频节点。');}
    catch(error){status(error.message,true);throw error;}finally{finishExport();}
  },
};
function finishExport(){exporting=false;exportSaving=false;exportJob=null;const progress=panel?.querySelector('[data-export-progress]');if(progress)progress.hidden=true;updateBusy();}
store.subscribe(scheduleRefresh);host.subscribe(()=>queueMicrotask(()=>{if(!panel||disposed)return;const ai=data().ai;panel.querySelector('[data-instruction]').value=ai.instruction||'';panel.querySelector('[data-scope]').value=ai.scope||'camera';panel.querySelector('[data-use-anchors]').checked=Boolean(ai.useAnchors);refresh();loadProviders();}));
window.addEventListener('message',event=>{if(event.origin===location.origin&&event.source===window.parent&&event.data?.type==='storyai:director-session-end'){disposed=true;clearInterval(jobTimer);job?.abort();exportJob?.abort();posePanel.dispose();runtime.dispose();host.dispose();}});
const observer=new MutationObserver(mount);observer.observe(document.documentElement,{childList:true,subtree:true});mount();
// 只暴露本地编辑状态，方便现有测试和故障定位；不包含模型密钥。
globalThis.ShiyinDirector={store,runtime,host,engine:native.storyboarderEngine,generate,recordAnchor,
  openAnimationAi(id){checkEditable();state().selectObject(id);persist({ai:{...data().ai,scope:'selected',instruction:'让选中人物开心地连续招手：先抬手，左右挥动两次，再放下。使用原生骨骼关键帧，保留其他对象与机位。'}});setOpen(true);chooseTab('create');},
  get busy(){return busy();}};
