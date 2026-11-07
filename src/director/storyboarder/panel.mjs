import {modelFor,labelForBone} from './rig.mjs';

export function mountPosePanel({store,storyboarderEngine:engine},{isBusy=()=>false,onError=()=>{}}={}){
  let panel,button,frame=0,disposed=false,signature='';const state=()=>store.getState();
  const esc=value=>String(value).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const current=()=>state().project.objects.find(item=>item.id===state().selectedObjectId&&item.kind==='character');
  const guard=fn=>event=>{try{if(isBusy())throw new Error('请等待当前任务完成');fn(event);}catch(error){onError(error.message);}};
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
        <div class="card"><strong>原生骨骼与 IK 操作</strong><p>点击紫色骨骼选中关节，拖动原生三轴旋转环调整动作。</p><p>拖动头部、双手、双脚与骨盆的控制点，使用原生 IK 联动身体；旁侧的紫色控制点用于调整肘部和膝部弯曲方向。</p><p>控制点悬停后可操作；Ctrl+R 切换旋转，Ctrl+T 切换移动，Ctrl+E 锁定或解锁末端旋转。</p></div>
        <p data-selection class="muted"></p><p data-status role="status"></p></div>`;
      document.body.append(panel);observer.disconnect();
      panel.querySelector('[data-close]').onclick=()=>store.setState({storyboarderPoseEditing:false});
      panel.querySelector('[data-theme-background]').onchange=guard(event=>state().updateScene({directorBackground:event.target.checked?'theme':'custom'}));
      panel.querySelector('[data-character]').onchange=guard(event=>state().selectObject(event.target.value));
      panel.querySelector('[data-model]').onchange=guard(event=>{const item=current();if(item)engine.setModel(item.id,event.target.value);});
    }
    const open=Boolean(state().storyboarderPoseEditing),item=current();panel.hidden=!open;button.setAttribute('aria-expanded',String(open));if(!open)return;
    panel.style.bottom=`${40+(state().timelineOpen?state().timelineHeight:0)}px`;panel.querySelector('[data-theme-background]').checked=state().project.scene.directorBackground!=='custom';
    const characters=state().project.objects.filter(item=>item.kind==='character'),key=characters.map(item=>item.id+item.name).join('|');
    if(key!==signature){signature=key;panel.querySelector('[data-character]').innerHTML='<option value="">请选择人物</option>'+characters.map(item=>`<option value="${esc(item.id)}">${esc(item.name)}</option>`).join('');}
    panel.querySelector('[data-character]').value=item?.id||'';panel.querySelector('[data-model]').disabled=!item||item.locked||isBusy();if(item)panel.querySelector('[data-model]').value=modelFor(item.bodyType,item.characterRig).id;
    panel.querySelector('[data-selection]').textContent=state().storyboarderBoneName?`已选骨骼：${labelForBone(state().storyboarderBoneName)}`:'点击人物骨骼选择关节。';
    panel.querySelector('[data-status]').textContent=!item?'请添加或选择人物。':engine.errors.get(item.id)||(item.locked?'该角色已锁定。':engine.instances.has(item.id)?'动作自动保存，支持撤销和重新打开。':'正在加载模型…');
  }
  const schedule=()=>{if(!frame)frame=requestAnimationFrame(render);},unsubscribe=store.subscribe(schedule),observer=new MutationObserver(schedule);
  observer.observe(document.documentElement,{childList:true,subtree:true});schedule();const timer=setInterval(()=>{if(state().storyboarderPoseEditing)schedule();},500);
  return {dispose(){disposed=true;clearInterval(timer);cancelAnimationFrame(frame);unsubscribe();observer.disconnect();panel?.remove();button?.remove();}};
}
