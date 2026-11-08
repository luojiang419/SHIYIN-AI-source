import {modelFor,labelForBone} from './rig.mjs';
import {nativeTrack} from './animation.mjs';

export function mountPosePanel({store,storyboarderEngine:engine},{isBusy=()=>false,onError=()=>{}}={}){
  let panel,button,frame=0,disposed=false,signature='',frameSignature='',localError='';const state=()=>store.getState();
  const esc=value=>String(value).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const current=()=>state().project.objects.find(item=>item.id===state().selectedObjectId&&item.kind==='character');
  const guard=fn=>event=>{try{if(isBusy()||state().timelineExporting)throw new Error('请等待当前任务完成');localError='';fn(event);}catch(error){localError=error.message;onError(error.message);}schedule();};
  function selectTime(value){state().setTimelinePlaying(false);state().setTimelineTime(Number(value));}
  function play(){if(!state().timelineOpen)state().toggleTimeline();state().setViewMode('director');state().setTimelinePlaying(!state().timelinePlaying);}
  function render(){
    frame=0;if(disposed)return;
    if(!button){const bar=document.querySelector('.top-bar-actions');if(!bar)return;
      button=document.createElement('button');button.type='button';button.className='top-bar-action-button director-workbench-toggle';button.textContent='关节控制';bar.prepend(button);
      button.onclick=guard(()=>{const value=!state().storyboarderPoseEditing;if(value){const ai=[...bar.querySelectorAll('button')].find(item=>item.textContent==='AI 导演');if(ai?.getAttribute('aria-expanded')==='true')ai.click();if(!current()){const item=state().project.objects.find(item=>item.kind==='character'&&item.visible&&!item.locked);if(item)state().selectObject(item.id);}}store.setState({storyboarderPoseEditing:value,viewMode:'director'});});
      panel=document.createElement('aside');panel.className='storyboarder-pose-panel';panel.setAttribute('aria-label','Storyboarder 原生关节控制');
      panel.innerHTML=`<header><strong>Storyboarder 人物与动作</strong><button type="button" data-close aria-label="关闭关节控制">×</button></header><div class="storyboarder-pose-scroll">
        <label class="storyboarder-theme-check"><input type="checkbox" data-theme-background>背景跟随主题</label>
        <label>当前角色<select data-character aria-label="关节控制角色"></select></label>
        <label>人物模型<select data-model aria-label="Storyboarder 人物模型">${engine.models.map(item=>`<option value="${item.id}">${item.name}</option>`).join('')}</select></label>
        <section class="native-animation-controls" aria-label="原生人物动画"><strong>人物动作时间轴</strong>
        <div class="native-animation-fields"><label>当前时间（秒）<input data-native-time type="number" min="0" step="0.0333333333" aria-label="人物动画当前时间"></label><label>总时长（秒）<input data-native-duration type="number" min="0.0333333333" max="300" step="0.1" aria-label="人物动画总时长"></label></div>
        <input data-native-scrub type="range" min="0" step="0.0333333333" aria-label="人物动作时间轴滑杆">
        <div class="native-animation-fields"><button type="button" data-native-play>播放动作</button><button type="button" data-native-record>记录当前姿势</button></div>
        <div class="native-animation-fields"><label class="storyboarder-theme-check"><input type="checkbox" data-native-auto>自动开始录帧</label><label class="storyboarder-theme-check"><input type="checkbox" data-native-loop>循环播放</label></div>
        <label>播放速度<select data-native-speed aria-label="人物动画播放速度"><option value="0.5">0.5×</option><option value="1">1×</option><option value="2">2×</option></select></label>
        <p class="muted" data-native-hint></p><div class="native-animation-frames" data-native-frames aria-label="人物动作关键帧"></div>
        <div class="native-animation-fields"><button type="button" data-native-delete>删除当前帧</button><button type="button" data-native-clear>清除该角色动画</button></div>
        <button type="button" data-native-ai>用 AI 编排连续动作</button></section>
        <div class="card"><strong>原生骨骼与 IK 操作</strong><p>点击紫色骨骼选中关节，拖动原生三轴旋转环调整动作。</p><p>拖动头部、双手、双脚与骨盆的控制点，使用原生 IK 联动身体；旁侧的紫色控制点用于调整肘部和膝部弯曲方向。</p><p>控制点悬停后可操作；Ctrl+R 切换旋转，Ctrl+T 切换移动，Ctrl+E 锁定或解锁末端旋转。</p></div>
        <p data-selection class="muted"></p><p data-status role="status"></p></div>`;
      document.body.append(panel);observer.disconnect();
      panel.querySelector('[data-close]').onclick=()=>store.setState({storyboarderPoseEditing:false});
      panel.querySelector('[data-theme-background]').onchange=guard(event=>state().updateScene({directorBackground:event.target.checked?'theme':'custom'}));
      panel.querySelector('[data-character]').onchange=guard(event=>state().selectObject(event.target.value));
      panel.querySelector('[data-model]').onchange=guard(event=>{const item=current();if(item)engine.setModel(item.id,event.target.value);});
      panel.querySelector('[data-native-time]').onchange=guard(event=>selectTime(event.target.value));
      panel.querySelector('[data-native-scrub]').oninput=guard(event=>selectTime(event.target.value));
      panel.querySelector('[data-native-duration]').onchange=guard(event=>{state().setTimelinePlaying(false);state().setTimelineDuration(Math.min(300,Math.max(1/30,Number(event.target.value))));});
      panel.querySelector('[data-native-play]').onclick=guard(play);
      panel.querySelector('[data-native-record]').onclick=guard(()=>{const item=current();if(!item)throw new Error('请先选择人物');state().setTimelinePlaying(false);engine.recordFrame(item.id);if(!state().timelineOpen)state().toggleTimeline();});
      panel.querySelector('[data-native-auto]').onchange=guard(event=>store.setState({storyboarderAutoKey:event.target.checked}));
      panel.querySelector('[data-native-loop]').onchange=guard(event=>store.setState({storyboarderLoop:event.target.checked}));
      panel.querySelector('[data-native-speed]').onchange=guard(event=>{state().setTimelinePlaying(false);store.setState({storyboarderPlaybackRate:Number(event.target.value)});});
      panel.querySelector('[data-native-delete]').onclick=guard(()=>{const item=current();if(item&&!item.locked){state().setTimelinePlaying(false);state().removeStoryboarderFrame(item.id,state().timelineTime);}});
      panel.querySelector('[data-native-clear]').onclick=guard(()=>{const item=current();if(item&&!item.locked){state().setTimelinePlaying(false);state().clearStoryboarderFrames(item.id);}});
      panel.querySelector('[data-native-ai]').onclick=guard(()=>{const item=current();if(!item)throw new Error('请先选择人物');globalThis.ShiyinDirector?.openAnimationAi(item.id);});
      panel.querySelector('[data-native-frames]').onclick=guard(event=>{const button=event.target.closest('[data-native-jump]');if(button)selectTime(button.dataset.nativeJump);});
      panel.querySelector('[data-native-frames]').onchange=guard(event=>{
        const item=current(),track=item&&nativeTrack(state().project,item.id);if(!track)return;
        const index=Number(event.target.dataset.frameIndex),frames=structuredClone(track.keyframes);if(!frames[index])return;
        state().setTimelinePlaying(false);
        if(event.target.matches('[data-frame-time]'))frames[index].time=Math.round(Number(event.target.value)*30)/30;
        else if(event.target.matches('[data-frame-interpolation]'))frames[index].interpolation=event.target.value;else return;
        frames.sort((a,b)=>a.time-b.time);state().updateStoryboarderFrames(item.id,frames);
      });
    }
    const open=Boolean(state().storyboarderPoseEditing),item=current();panel.hidden=!open;button.setAttribute('aria-expanded',String(open));if(!open)return;
    panel.style.bottom=`${40+(state().timelineOpen?state().timelineHeight:0)}px`;panel.querySelector('[data-theme-background]').checked=state().project.scene.directorBackground!=='custom';
    const characters=state().project.objects.filter(item=>item.kind==='character'),key=characters.map(item=>item.id+item.name).join('|');
    if(key!==signature){signature=key;panel.querySelector('[data-character]').innerHTML='<option value="">请选择人物</option>'+characters.map(item=>`<option value="${esc(item.id)}">${esc(item.name)}</option>`).join('');}
    panel.querySelector('[data-character]').value=item?.id||'';panel.querySelector('[data-model]').disabled=!item||item.locked||isBusy();if(item)panel.querySelector('[data-model]').value=modelFor(item.bodyType,item.characterRig).id;
    panel.querySelector('[data-selection]').textContent=state().storyboarderBoneName?`已选骨骼：${labelForBone(state().storyboarderBoneName)}`:'点击人物骨骼选择关节。';
    panel.querySelector('[data-status]').textContent=localError||(!item?'请添加或选择人物。':engine.errors.get(item.id)||(item.locked?'该角色已锁定。':engine.instances.has(item.id)?'动作自动保存，支持撤销和重新打开。':'正在加载模型…'));
    const track=item&&nativeTrack(state().project,item.id),frames=track?.keyframes||[],time=state().timelineTime,duration=state().project.timeline.durationSeconds;
    for(const [selector,value] of [['[data-native-time]',Number(time.toFixed(3))],['[data-native-scrub]',time],['[data-native-duration]',duration],['[data-native-speed]',state().storyboarderPlaybackRate||1]]){const control=panel.querySelector(selector);if(control!==document.activeElement)control.value=value;}
    panel.querySelector('[data-native-time]').max=duration;panel.querySelector('[data-native-scrub]').max=duration;
    panel.querySelector('[data-native-play]').textContent=state().timelinePlaying?'暂停动作':'播放动作';
    panel.querySelector('[data-native-auto]').checked=!!state().storyboarderAutoKey;panel.querySelector('[data-native-loop]').checked=state().storyboarderLoop??true;
    panel.querySelector('[data-native-hint]').textContent=frames.length?`已有 ${frames.length} 帧。拖动原生关节／IK 会更新当前时间的动作帧。`: '在 0 秒摆好姿势并记录，再移动时间、调整关节并记录；也可开启自动录帧。';
    const nextSignature=(item?.id||'')+JSON.stringify(frames);
    if(frameSignature!==nextSignature&&!panel.querySelector('[data-native-frames]')?.contains(document.activeElement)){
      frameSignature=nextSignature;panel.querySelector('[data-native-frames]').innerHTML=frames.map((value,index)=>`<div class="native-animation-frame"><button type="button" data-native-jump="${value.time}" aria-label="跳到人物关键帧 ${index+1}">◆ ${value.time.toFixed(2)}s</button><input data-frame-time data-frame-index="${index}" aria-label="人物关键帧 ${index+1} 时间" type="number" min="0" max="${duration}" step="0.0333333333" value="${value.time}"><select data-frame-interpolation data-frame-index="${index}" aria-label="人物关键帧 ${index+1} 插值">${[['smooth','平滑'],['linear','匀速'],['step','保持']].map(([id,label])=>`<option value="${id}" ${id===(value.interpolation||'smooth')?'selected':''}>${label}</option>`).join('')}</select></div>`).join('');
    }
    panel.querySelectorAll('[data-native-record],[data-native-delete],[data-native-clear],[data-native-auto],[data-native-ai],[data-frame-time],[data-frame-interpolation]').forEach(control=>control.disabled=!item||item.locked||isBusy()||state().timelineExporting||!engine.instances.has(item.id));
    panel.querySelector('[data-native-play]').disabled=!frames.length||state().timelineExporting||isBusy();
  }
  const schedule=()=>{if(!frame)frame=requestAnimationFrame(render);},unsubscribe=store.subscribe(schedule),observer=new MutationObserver(schedule);
  observer.observe(document.documentElement,{childList:true,subtree:true});schedule();const timer=setInterval(()=>{if(state().storyboarderPoseEditing)schedule();},500);
  return {dispose(){disposed=true;clearInterval(timer);cancelAnimationFrame(frame);unsubscribe();observer.disconnect();panel?.remove();button?.remove();}};
}
