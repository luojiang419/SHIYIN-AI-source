// 原生 skeleton 动画的纯数据层；不依赖 Three 或旧 controls/pose。
export const nativeAnimationDefaults=Object.freeze({version:1,tracks:[]});
const copy=value=>structuredClone(value),axes=['x','y','z'];
const finite=(n,min=-10000,max=10000)=>typeof n==='number'&&Number.isFinite(n)&&n>=min&&n<=max;
const ensure=(ok,message)=>{if(!ok)throw new Error(message);};
export const frameTime=time=>Math.round(time*30)/30;
export const nativeTracks=project=>Array.isArray(project.storyboarderAnimation?.tracks)?project.storyboarderAnimation.tracks:[];
export const nativeTrack=(project,id)=>nativeTracks(project).find(track=>track.targetId===id);
export const hasNativeAnimation=project=>nativeTracks(project).some(track=>track.keyframes.length>0);
// 给模型的只读描述保留所有骨骼旋转，省略绑定位置与编辑器约束；真正基础骨架仍留在本地。
export function describeNativePose(pose={}){
  const rounded=n=>Number(Number(n).toFixed(6));
  return {skeleton:Object.fromEntries(Object.entries(pose.skeleton||{}).filter(([,bone])=>bone.rotation).map(([name,bone])=>[name,{rotation:Object.fromEntries(axes.map(axis=>[axis,rounded(bone.rotation[axis])]))}])),
    ...(pose.position?{position:pose.position.map(rounded)}:{}),...(pose.rotation?{rotation:pose.rotation.map(rounded)}:{})};
}

export function mergePose(base={},pose={}){
  const skeleton={...(base.skeleton||{})};
  for(const [name,bone] of Object.entries(pose.skeleton||{}))skeleton[name]={...skeleton[name],...bone};
  return {...base,...pose,skeleton};
}
export function compactPose(base,pose){
  const changed=(a,b)=>JSON.stringify(a)!==JSON.stringify(b)&&(!Array.isArray(a)||a.some((n,i)=>Math.abs(n-(b?.[i]||0))>1e-6));
  const skeleton={};
  for(const [name,bone] of Object.entries(pose.skeleton||{})){
    const previous=base.skeleton?.[name],value={};
    for(const key of ['rotation','position'])if(bone[key]&&(!previous?.[key]||axes.some(axis=>Math.abs(bone[key][axis]-previous[key][axis])>1e-6)))value[key]=copy(bone[key]);
    if(Object.keys(value).length)skeleton[name]=value;
  }
  const result={skeleton};for(const key of ['position','rotation','poleTargets'])if(pose[key]&&changed(pose[key],base[key]))result[key]=copy(pose[key]);
  return result;
}
export function quaternion(rotation){
  const [x,y,z]=Array.isArray(rotation)?rotation:axes.map(axis=>rotation?.[axis]||0),sx=Math.sin(x/2),cx=Math.cos(x/2),sy=Math.sin(y/2),cy=Math.cos(y/2),sz=Math.sin(z/2),cz=Math.cos(z/2);
  return [sx*cy*cz+cx*sy*sz,cx*sy*cz-sx*cy*sz,cx*cy*sz+sx*sy*cz,cx*cy*cz-sx*sy*sz];
}
export function interpolateRotation(a,b,t){
  if((Array.isArray(a)?a:axes.map(axis=>a?.[axis]||0)).every((n,i)=>n===(Array.isArray(b)?b[i]:b?.[axes[i]]||0)))return Array.isArray(a)?[...a]:axes.map(axis=>a?.[axis]||0);
  const qa=quaternion(a),qb=quaternion(b);let dot=qa.reduce((sum,n,i)=>sum+n*qb[i],0);if(dot<0){dot=-dot;qb.forEach((n,i)=>qb[i]=-n);}
  let q;
  if(dot>0.9995)q=qa.map((n,i)=>n+(qb[i]-n)*t);
  else{const angle=Math.acos(Math.min(1,dot)),sin=Math.sin(angle),u=Math.sin((1-t)*angle)/sin,v=Math.sin(t*angle)/sin;q=qa.map((n,i)=>n*u+qb[i]*v);}
  const length=Math.hypot(...q);q=q.map(n=>n/length);const [x,y,z,w]=q;
  const m13=2*(x*z+w*y),m23=2*(y*z-w*x),m33=1-2*(x*x+y*y),m12=2*(x*y-w*z),m11=1-2*(y*y+z*z);
  return Math.abs(m13)<0.9999999?[Math.atan2(-m23,m33),Math.asin(Math.max(-1,Math.min(1,m13))),Math.atan2(-m12,m11)]:[Math.atan2(2*(y*z+w*x),1-2*(x*x+z*z)),Math.asin(Math.max(-1,Math.min(1,m13))),0];
}
const lerp=(a,b,t)=>a.map((n,i)=>n+(b[i]-n)*t);
export function sampleNativePose(base,frames,time){
  if(!frames?.length)return base;
  if(time<=frames[0].time)return mergePose(base,frames[0].pose);
  if(time>=frames.at(-1).time)return mergePose(base,frames.at(-1).pose);
  const index=frames.findIndex(frame=>frame.time>time),from=frames[index-1],to=frames[index];let t=(time-from.time)/(to.time-from.time);
  if(from.interpolation==='step')return mergePose(base,from.pose);
  if((from.interpolation||'smooth')==='smooth')t=t*t*(3-2*t);
  const a=mergePose(base,from.pose),b=mergePose(base,to.pose),result=mergePose(base),skeleton={};
  for(const name of new Set([...Object.keys(a.skeleton||{}),...Object.keys(b.skeleton||{})])){
    const left=a.skeleton[name]||b.skeleton[name],right=b.skeleton[name]||left,value={...left};
    if(left.rotation&&right.rotation){const rotation=interpolateRotation(left.rotation,right.rotation,t);value.rotation=Object.fromEntries(axes.map((axis,i)=>[axis,rotation[i]]));}
    if(left.position&&right.position){const position=lerp(axes.map(axis=>left.position[axis]),axes.map(axis=>right.position[axis]),t);value.position=Object.fromEntries(axes.map((axis,i)=>[axis,position[i]]));}
    skeleton[name]=value;
  }
  result.skeleton=skeleton;
  for(const key of ['position','rotation'])if(a[key]&&b[key])result[key]=key==='rotation'?interpolateRotation(a[key],b[key],t):lerp(a[key],b[key],t);
  // Pole targets 是编辑约束；播放使用已由上游 IK 解出的骨骼旋转，不再次运行非确定性求解。
  result.poleTargets=t<0.5?a.poleTargets:b.poleTargets;return result;
}
export function sampleNativeProject(project,time,sample){
  if(!nativeTracks(project).length)return sample;
  const tracks=new Map(nativeTracks(project).map(track=>[track.targetId,track]));
  return {...sample,objects:sample.objects.map(item=>{const track=tracks.get(item.id);return track?{...item,characterRig:{...item.characterRig,storyboarder:sampleNativePose(item.characterRig.storyboarder,track.keyframes,time)}}:item;})};
}
export function validateNativeAnimation(project){
  const animation=project.storyboarderAnimation;if(!animation)return;
  ensure(animation.version===1&&Array.isArray(animation.tracks)&&animation.tracks.length<=100&&Object.keys(animation).every(key=>['version','tracks'].includes(key)),'原生动画版本或轨道数量无效');
  const ids=new Set();let total=0;
  for(const track of animation.tracks){
    ensure(Object.keys(track).every(key=>['targetId','keyframes'].includes(key)),'原生动画轨道含未知字段');
    const item=project.objects.find(item=>item.id===track.targetId&&item.kind==='character');ensure(item&&!ids.has(track.targetId),'原生动画目标不存在或轨道重复');ids.add(track.targetId);
    ensure(Array.isArray(track.keyframes)&&track.keyframes.length>0&&track.keyframes.length<=240,'每个角色最多240个原生动作关键帧');let last=-1;
    const base=item.characterRig?.storyboarder;ensure(base?.skeleton,'原生动画缺少基础骨架，请先记录姿势');
    for(const frame of track.keyframes){
      ensure(Object.keys(frame).every(key=>['time','pose','interpolation'].includes(key)),'原生关键帧含未知字段');
      ensure(finite(frame.time,0,project.timeline.durationSeconds)&&frame.time>last,'原生关键帧时间必须递增且位于时间轴内');last=frame.time;
      ensure(!frame.interpolation||['smooth','linear','step'].includes(frame.interpolation),'原生关键帧插值方式无效');
      ensure(frame.pose&&typeof frame.pose==='object'&&!Array.isArray(frame.pose)&&frame.pose.skeleton&&typeof frame.pose.skeleton==='object'&&!Array.isArray(frame.pose.skeleton),'原生关键帧缺少 pose.skeleton');
      ensure(Object.keys(frame.pose.skeleton).length<=300,'原生关键帧骨骼过多');
      for(const [name,bone] of Object.entries(frame.pose.skeleton)){
        ensure(Object.hasOwn(base.skeleton,name)&&/^[A-Za-z][\w.-]{0,100}$/.test(name),'原生关键帧引用未知骨骼');
        ensure(bone&&typeof bone==='object'&&!Array.isArray(bone)&&Object.keys(bone).every(key=>['name','rotation','position'].includes(key)),'原生关键帧骨骼字段无效');
        if(bone.rotation)ensure(axes.every(axis=>finite(bone.rotation[axis],-Math.PI*20,Math.PI*20)),'原生关键帧旋转必须为有限弧度');
        if(bone.position)ensure(axes.every(axis=>finite(bone.position[axis])),'原生关键帧骨骼位置无效');
      }
      ensure(Object.keys(frame.pose).every(key=>['skeleton','position','rotation','poleTargets'].includes(key)),'原生关键帧 pose 含未知字段');
      for(const key of ['position','rotation'])if(frame.pose[key])ensure(Array.isArray(frame.pose[key])&&frame.pose[key].length===3&&frame.pose[key].every(n=>finite(n,key==='rotation'?-Math.PI*20:-10000,key==='rotation'?Math.PI*20:10000)),'原生关键帧人物变换无效');
    }
    total+=track.keyframes.length;
  }
  ensure(total<=2000,'场景最多2000个原生动作关键帧');
}
export function upsertNativeTrack(project,id,keyframes,baseline){
  const item=project.objects.find(item=>item.id===id&&item.kind==='character');ensure(item&&!item.locked,'角色不存在或已锁定');
  const pose=mergePose(baseline||{},item.characterRig?.storyboarder||{});
  return {...project,objects:project.objects.map(value=>value.id===id?{...value,characterRig:{...value.characterRig,storyboarder:copy(pose)}}:value),
    storyboarderAnimation:{version:1,tracks:[...nativeTracks(project).filter(track=>track.targetId!==id),{targetId:id,keyframes:copy(keyframes)}]}};
}
export function recordNativeFrame(project,id,time,pose,baseline){
  const item=project.objects.find(item=>item.id===id&&item.kind==='character');ensure(item&&!item.locked,'角色不存在或已锁定');
  const track=nativeTrack(project,id),base=mergePose(baseline||pose,item.characterRig?.storyboarder||{}),t=Math.max(0,Math.min(project.timeline.durationSeconds,frameTime(time))),frames=[...(track?.keyframes||[])];
  if(!track&&t>0)frames.push({time:0,pose:{skeleton:{}},interpolation:'smooth'});
  const existing=frames.findIndex(frame=>Math.abs(frame.time-t)<1/60),frame={time:t,pose:compactPose(base,pose),interpolation:existing>=0?frames[existing].interpolation||'smooth':'smooth'};
  if(existing>=0)frames[existing]=frame;else frames.push(frame);frames.sort((a,b)=>a.time-b.time);
  const next=upsertNativeTrack(project,id,frames,base);validateNativeAnimation(next);return next;
}
export function editNativePose(project,id,pose,time,{autoKey=false,baseline}={}){
  if(autoKey||nativeTrack(project,id))return recordNativeFrame(project,id,time,pose,baseline);
  return {...project,objects:project.objects.map(item=>item.id===id&&!item.locked?{...item,characterRig:{...item.characterRig,storyboarder:copy(pose)}}:item)};
}
export function removeNativeFrame(project,id,time){
  const track=nativeTrack(project,id);if(!track)return project;
  const frames=track.keyframes.filter(frame=>Math.abs(frame.time-time)>1/60);
  return {...project,storyboarderAnimation:{version:1,tracks:frames.length?nativeTracks(project).map(value=>value===track?{...track,keyframes:frames}:value):nativeTracks(project).filter(value=>value!==track)}};
}
export function trimNativeAnimation(project,duration){
  const tracks=nativeTracks(project).filter(track=>project.objects.some(item=>item.id===track.targetId&&item.kind==='character')).map(track=>{
    if(track.keyframes.at(-1).time<=duration)return track;
    const base=project.objects.find(item=>item.id===track.targetId).characterRig.storyboarder,pose=sampleNativePose(base,track.keyframes,duration);
    return {...track,keyframes:[...track.keyframes.filter(frame=>frame.time<duration),{time:duration,pose:compactPose(base,pose),interpolation:'smooth'}]};
  });return project.storyboarderAnimation?{...project,storyboarderAnimation:{version:1,tracks}}:project;
}
export function copyNativeTracks(project,idMap){
  if(!nativeTracks(project).length)return {};
  const copied=nativeTracks(project).filter(track=>idMap.has(track.targetId)).map(track=>({...copy(track),targetId:idMap.get(track.targetId)}));
  return {storyboarderAnimation:{version:1,tracks:[...nativeTracks(project),...copied]}};
}
