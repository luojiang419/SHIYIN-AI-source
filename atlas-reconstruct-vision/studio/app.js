const state={template:null,slotId:'SLOT_01',file:null};
const $=s=>document.querySelector(s);
async function boot(){
  const response=await fetch('/api/template');
  state.template=await response.json();
  $('#status').textContent=`${state.template.template_id} · v${state.template.version}`;
  $('#slots').innerHTML=state.template.slots.map(s=>`<button class="slot ${s.slot_id===state.slotId?'active':''}" data-id="${s.slot_id}" ${s.mask_url?'':'disabled'}><strong>${s.slot_id.slice(-2)}</strong><span>${s.name}<small>${s.bbox.join(' · ')}${s.mask_url?'':' · Mask 待标定'}</small></span></button>`).join('');
  document.querySelectorAll('.slot').forEach(b=>b.addEventListener('click',()=>selectSlot(b.dataset.id)));
}
function selectSlot(id){
  state.slotId=id; const slot=state.template.slots.find(s=>s.slot_id===id);
  document.querySelectorAll('.slot').forEach(b=>b.classList.toggle('active',b.dataset.id===id));
  $('#selectedTitle').textContent=`${slot.slot_id} · ${slot.name}`;
  if(slot.mask_url)$('#mask').src=slot.mask_url;
}
$('#showMask').addEventListener('change',e=>document.querySelector('.art').classList.toggle('show-mask',e.target.checked));
$('#candidate').addEventListener('change',e=>{state.file=e.target.files[0]||null;$('#fileName').textContent=state.file?state.file.name:'PNG / JPG / WebP · 必须 770×884';$('#render').disabled=!state.file;});
$('#render').addEventListener('click',async()=>{
  const button=$('#render');button.disabled=true;button.textContent='正在限域合成…';$('#error').textContent='';
  const body=new FormData();body.append('candidate',state.file);body.append('slot_id',state.slotId);body.append('grow_px',$('#grow').value);body.append('feather_px',$('#feather').value);
  try{
    const response=await fetch('/api/render',{method:'POST',body});const data=await response.json();
    if(!response.ok)throw new Error(data.detail||'渲染失败');
    $('#result').src=`${data.output_url}?t=${Date.now()}`;$('#outside').textContent=`${data.qa.changed_outside_mask} px`;$('#ratio').textContent=`${(data.qa.inside_change_ratio*100).toFixed(1)}%`;$('#hash').textContent=data.qa.output_sha256.slice(0,16)+'…';$('#manifest').href=data.manifest_url;$('#manifest').hidden=false;$('#status').textContent='渲染完成 · Mask 外像素已锁定';
  }catch(error){$('#error').textContent=error.message;}finally{button.disabled=false;button.textContent='生成限域替换结果';}
});
boot().catch(error=>{$('#status').textContent='模板加载失败';$('#error').textContent=error.message});
