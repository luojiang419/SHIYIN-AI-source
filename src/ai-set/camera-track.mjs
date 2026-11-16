// 镜头局部时间与轨道编辑共用，避免剪辑边界把末帧写进下一镜。
export function cameraShotAt(project,time,preferredId=''){
  let start=0;const slots=project.shots.map((shot,index)=>{const slot={shot,index,start};start+=shot.duration;return slot;});
  return slots.find(s=>s.shot.id===preferredId&&time>=s.start-.00001&&time<=s.start+s.shot.duration+.00001)
    ||slots.find((s,i)=>time<s.start+s.shot.duration||i===slots.length-1)||null;
}
export function cameraKeys(shot){return shot.keys||[{time:0,value:structuredClone(shot.from),interpolation:'smooth'},{time:shot.duration,value:structuredClone(shot.to),interpolation:'smooth'}];}
export function putCameraKey(shot,time,view,interpolation='smooth'){
  if(!['smooth','linear','hold'].includes(interpolation))throw new Error('未知镜头插值');
  const t=Math.max(0,Math.min(shot.duration,time));
  const keys=[...cameraKeys(shot).filter(k=>Math.abs(k.time-t)>.001),{time:t,value:structuredClone(view),interpolation}].sort((a,b)=>a.time-b.time);
  if(keys.length>300)throw new Error('每个镜头最多300个关键帧');
  return {...structuredClone(shot),keys,from:structuredClone(keys[0].value),to:structuredClone(keys.at(-1).value)};
}
