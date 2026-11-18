import {cameraTimelineEnd} from './camera-track.mjs';
import {motionGeometry,sampleMotion} from './motion-curves.mjs';
import {actionPoses,buildWorldLife,findPath,sampleLife,samplePolyline,sampleTrack} from './world.mjs';

const movingEvents = ['walk','run','gather','scatter'];
const transforms = ['position','rotation','rotationX','rotationZ','scale'];
const epsilon = 1e-7;

export function motionEnd(object,duration){
  const motion = object.motion;
  if(!motion?.path?.length)return 0;
  return motion.loop ? Math.max(duration,motion.start) : motion.start+motionGeometry(object).total/motion.speed;
}

export function storyEnd(project){
  return Math.max(cameraTimelineEnd(project),
    ...project.objects.map(o=>Math.max(motionEnd(o,project.duration),o.keyframes?.at(-1)?.time||0,o.actionClips?.at(-1)?.end||0)),
    ...(project.events||[]).map(e=>e.time+e.duration),...project.script.map(line=>line.time+line.duration));
}

export function buildEventPaths(project,objects=project.objects){
  const paths = new Map();
  for(const event of project.events||[]){
    if(!event.target||!movingEvents.includes(event.action))continue;
    for(const object of objects){
      if(object.kind!=='person'||(event.actorId&&event.actorId!==object.id))continue;
      const [x,,z]=object.position;
      const target=event.action==='scatter'?[x+Math.sin(z+1)*10,0,z+Math.cos(x+1)*10]:event.target;
      paths.set(event.id+object.id,findPath(object.position,target,project.objects,project.terrain,{maxVisited:2000}));
    }
  }
  return paths;
}

function sampleBase(project,object,time,{life,eventPaths,drawing}){
  const manual=!!object.motion?.path?.length;
  let sample=object.kind==='person'&&sampleLife(life?.get(object.id),time)||sampleMotion(object,time);
  if(drawing)sample={position:object.position,rotation:object.rotation,moving:false};
  let pose=object.motion?.pose||'stand';
  const event=object.kind==='person'&&!drawing&&(project.events||[]).findLast(e=>
    (e.actorId===object.id||!e.actorId&&!object.motion?.stationary&&!object.rotationX&&!object.rotationZ)&&time>=e.time&&time<e.time+e.duration);
  if(event){
    pose=event.action;
    if(!manual&&movingEvents.includes(event.action)&&event.target){
      const target=event.action==='scatter'?[object.position[0]*1.8,0,object.position[2]*1.8]:event.target;
      const path=eventPaths?.get(event.id+object.id);
      sample={...sample,...samplePolyline([object.position,...(path?.length?path:[target])],(time-event.time)*(event.action==='run'?3:1.2)),moving:true};
    }
    if(!manual&&(event.action==='look'||event.action==='talk'))sample.rotation=Math.atan2((event.target?.[0]??0)-sample.position[0],(event.target?.[2]??0)-sample.position[2])*180/Math.PI;
  }
  const track=sampleTrack(object.keyframes,time);
  return {position:drawing||manual?sample.position:track?.position||sample.position,
    rotation:drawing||manual&&object.kind==='person'?sample.rotation:track?.rotation??sample.rotation,
    rotationX:track?.rotationX??object.rotationX??0,rotationZ:track?.rotationZ??object.rotationZ??0,
    scale:track?.scale||object.scale,pose:sample.pose||pose,jointPose:track?.pose||{},moving:sample.moving,manual};
}

function sampleClip(clip,time){
  const local=time-clip.start;
  const {pose:jointPose,...value}=sampleTrack(clip.keys,local);
  const moving=local<clip.end-clip.start&&['walk','run'].includes(clip.pose);
  const pose=!moving&&['walk','run'].includes(clip.pose)?'stand':clip.pose;
  return {...value,pose,jointPose:jointPose||{},moving,manual:false,animationTime:Math.min(time,clip.end)};
}

export function sampleSceneObject(project,object,time,context={}){
  const clips=object.actionClips;
  const index=context.drawing||!clips?-1:clips.findLastIndex(clip=>clip.start<=time);
  if(index<0)return sampleBase(project,object,time,context);
  const clip=clips[index],value=sampleClip(clip,time);
  const blend=Math.min(1,(time-clip.start)/Math.min(.35,(clip.end-clip.start)/2));
  if(blend<1){
    const before=Math.max(0,clip.start-epsilon);
    value.transition={from:index?sampleClip(clips[index-1],before):sampleBase(project,object,before,context),time:before,blend};
  }
  return value;
}

export function storySamplingContext(project,objects){
  return {life:buildWorldLife(project),eventPaths:buildEventPaths(project,objects)};
}

export function storyObjectState(project,object,time,{atCut=false,context}={}){
  const endedEvent=object.kind==='person'&&(project.events||[]).some(e=>(!e.actorId||e.actorId===object.id)&&Math.abs(e.time+e.duration-time)<epsilon);
  if(atCut&&!object.actionClips?.length&&(object.motion?.loop||endedEvent))time=Math.max(0,time-epsilon);
  return sampleSceneObject(project,object,time,context||storySamplingContext(project,[object]));
}

export function appendAction(project,object,{start,duration,pose,keyframes=[],name=''}){
  if(typeof start!=='number'||!Number.isFinite(start)||start<0||typeof duration!=='number'||!Number.isFinite(duration)||duration<.1||start+duration>300)throw new Error('续写动作需明确开始时间和时长，结束时间不得超过300秒');
  if((object.actionClips?.at(-1)?.end||0)>start+epsilon)throw new Error('续写动作与该对象的上一段重叠');
  if(!Array.isArray(keyframes)||keyframes.length>299||typeof name!=='string'||name.length>200)throw new Error('续写动作参数无效');
  const initial=storyObjectState(project,object,start,{atCut:true});
  const initialPose=actionPoses.includes(initial.pose)?initial.pose:'stand';
  if(pose!==undefined&&(!actionPoses.includes(pose)||object.kind!=='person'))throw new Error('只有角色支持续写动作姿势');
  if(!keyframes.length&&pose===undefined)throw new Error('续写动作需要关键帧或角色姿势');
  const base=Object.fromEntries(transforms.map(field=>[field,initial[field]]));
  const jointNames=new Set(pose===undefined?Object.keys(initial.jointPose):[]);
  for(const frame of keyframes){
    if(!frame?.value||typeof frame.value!=='object'||Array.isArray(frame.value)||!Object.keys(frame.value).length||Object.keys(frame.value).some(k=>!transforms.includes(k)&&k!=='pose'))throw new Error('续写关键帧需要位置、转向、缩放或关节姿态');
    if(frame.value.pose!==undefined&&(object.kind!=='person'||!frame.value.pose||typeof frame.value.pose!=='object'||Array.isArray(frame.value.pose)))throw new Error('续写关节姿态无效');
    for(const joint of Object.keys(frame.value.pose||{}))jointNames.add(joint);
  }
  const joints=Object.fromEntries([...jointNames].map(joint=>[joint,initial.jointPose[joint]||[0,0,0]]));
  let value={...base,...(jointNames.size?{pose:joints}:{})};
  const keys=[{time:0,interpolation:keyframes[0]?.interpolation||'linear',value}];
  for(const frame of keyframes){
    if(typeof frame.time!=='number'||!Number.isFinite(frame.time)||frame.time<=keys.at(-1).time||frame.time>duration)throw new Error('续写关键帧用片段相对秒数，从大于0开始并递增至片段时长');
    value={...value,...frame.value,...(jointNames.size?{pose:{...value.pose,...frame.value.pose}}:{})};
    keys.push({time:frame.time,interpolation:frame.interpolation||'linear',value});
  }
  const end=start+duration;
  object.actionClips=[...(object.actionClips||[]),{start,end,name,pose:pose??initialPose,keys}];
  if(end>project.duration&&project.world?.enabled)project.world.lifeDuration??=project.duration;
  project.duration=Math.max(project.duration,end);
}
