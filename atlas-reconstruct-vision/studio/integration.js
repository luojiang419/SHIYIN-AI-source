(function () {
  'use strict';

  const anchorToZh = {feet:'脚底锚点',center:'中心锚点',waist:'腰线锚点',top_left:'左上角锚点'};
  let templateRevision = null;
  let lastRender = null;
  let syncTimer = null;
  let syncChain = Promise.resolve();

  function slotPayload(){
    return slots.map(s=>({id:s.id,key:s.key,name:s.name,x:s.x,y:s.y,w:s.w,h:s.h,z:s.z,anchor:s.anchor,fit:s.fit||"cover"}));
  }

  async function loadRealTemplate(notify=false){
    const response=await fetch('/api/template',{cache:'no-store'});
    if(!response.ok)throw new Error('Scene Graph 加载失败');
    const data=await response.json();
    const previous=new Map(slots.map(s=>[s.id,s]));
    slots.length=0;
    data.slots.forEach(item=>{
      const id=item.slot_id.slice(-2),old=previous.get(id)||{};
      slots.push({
        id,
        key:item.element_id,
        name:item.name,
        meta:old.meta||`${item.kind} · production slot`,
        x:item.bbox[0],y:item.bbox[1],w:item.bbox[2],h:item.bbox[3],
        z:item.z_index,fit:item.fit||"cover",
        anchor:anchorToZh[item.anchor]||'中心锚点'
      });
    });
    templateRevision=data.version;
    build();
    select(Math.min(state.selected,slots.length-1),false);
    document.querySelector('.project').innerHTML=`<span class="online"></span>项目 <strong>JEANS-BLU-001</strong> / 模板 <strong>Collage-03 v${data.version}</strong>`;
    if(notify)toast(`<b>Scene Graph v${data.version}</b> 已从后端重新载入`);
  }

  async function saveTemplate(payload){
    const response=await fetch('/api/template/sync',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({slots:payload})
    });
    const data=await response.json();
    if(!response.ok)throw new Error(data.detail||'模板保存失败');
    templateRevision=data.version;
    document.querySelector('.project strong:last-child').textContent=`Collage-03 v${data.version}`;
    toast(`<b>模板 v${data.version}</b> 已保存并重新生成 Mask`);
  }

  function syncRealTemplate(){
    const payload=slotPayload();
    syncChain=syncChain.catch(()=>{}).then(()=>saveTemplate(payload));
    return syncChain;
  }

  function queueSync(){
    clearTimeout(syncTimer);
    syncTimer=setTimeout(()=>syncRealTemplate().catch(error=>toast(`保存失败：${error.message}`)),260);
  }

  ['coordX','coordY','coordW','coordH','anchorSelect','fitSelect'].forEach(id=>document.getElementById(id)?.addEventListener('change',queueSync));
  document.addEventListener('atlas-slot-created',queueSync);
  document.getElementById('rebuildBtn')?.addEventListener('click',()=>loadRealTemplate(true).catch(error=>toast(error.message)));
  document.getElementById('scanBtn')?.addEventListener('click',()=>setTimeout(()=>loadRealTemplate(false).catch(error=>toast(error.message)),2200));

  document.getElementById('renderBtn')?.addEventListener('click',async()=>{
    const bindings=Object.keys(state.files).map(Number).filter(i=>state.files[i]).sort((a,b)=>a-b);
    if(!bindings.length){toast('请先向至少一个编号插槽放入真实素材');return;}
    const button=document.getElementById('renderBtn');
    const checks=[...document.querySelectorAll('#modal .check b')];
    document.getElementById('workspace').inert=true;
    button.disabled=true;
    lastRender=null;
    document.getElementById('realDownload')?.remove();
    document.getElementById('manifestDownload')?.remove();
    document.getElementById('modal').classList.add('show');
    document.querySelector('#previewArt img').style.visibility='hidden';
    button.textContent='真实渲染中…';
    checks[0].textContent=`Scene v${templateRevision||'—'}`;
    checks[1].textContent='求解中';
    checks[2].textContent='渲染中';
    checks[3].textContent='检查中';
    try{
      clearTimeout(syncTimer);
      await syncRealTemplate();
      const body=new FormData();
      bindings.forEach(index=>{
        body.append('candidates',state.files[index],state.files[index].name);
        body.append('slot_ids',`SLOT_${slots[index].id}`);
      });
      const response=await fetch('/api/render-batch',{method:'POST',body});
      const data=await response.json();
      if(!response.ok)throw new Error(data.detail||'真实渲染失败');
      lastRender=data;
      const preview=document.getElementById('previewArt');
      preview.querySelectorAll('.replacement-layer').forEach(node=>node.remove());
      const image=preview.querySelector('img');
      image.onload=()=>image.removeAttribute('style');
      image.src=`${data.output_url}?t=${Date.now()}`;
      image.onload=()=>image.removeAttribute('style');
      checks[0].textContent=`Scene v${templateRevision}`;
      checks[1].textContent=data.steps.some(step=>step.mode==='cutout_asset')?'脚底锚定':'中心锚定';
      checks[2].textContent=data.qa.all_steps_outside_mask_zero?'通过':'需复查';
      checks[3].textContent=`${data.qa.changed_outside_mask} px`;
      document.getElementById('previewCount').textContent=`${bindings.length} / ${slots.length}`;
      let download=document.getElementById('realDownload');
      if(!download){
        download=document.createElement('a');
        download.id='realDownload';
        download.className='btn dark';
        download.style.cssText='width:100%;margin-top:8px';
        download.textContent='下载真实输出';
        document.getElementById('modalDone').insertAdjacentElement('beforebegin',download);
      }
      download.href=data.output_url;
      download.download=`atlas-${data.job_id}.png`;
      const manifestLink=document.createElement('a');
      manifestLink.id='manifestDownload';manifestLink.className='btn';manifestLink.textContent='下载渲染清单 / QA';manifestLink.href=data.manifest_url;manifestLink.download=`atlas-${data.job_id}.manifest.json`;download.after(manifestLink);
      toast(`<b>${bindings.length} 个槽位</b> 已完成真实渲染 · Mask 外 ${data.qa.changed_outside_mask} px`);
    }catch(error){
      checks[2].textContent='失败';
      checks[3].textContent='—';
      toast(`渲染失败：${error.message}`);
    }finally{
      document.getElementById('workspace').inert=false;
      button.disabled=false;
      button.textContent='生成最终预览';
    }
  });

  document.getElementById('exportBtn')?.addEventListener('click',()=>{
    if(lastRender)toast(`已生成真实任务 ${lastRender.job_id}；渲染清单可随输出追溯`);
  });

  loadRealTemplate().catch(error=>toast(error.message));
})();
