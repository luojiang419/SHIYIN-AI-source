import {cameraSlots,cameraTimelineEnd} from './camera-track.mjs';
import {actionEnd,storyEnd} from './action-timeline.mjs';
import {transaction} from './core.mjs';

const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const later=/接下来|接着|继续|续写|延续|随后|之后|以后的|后(?:来|再|走|坐|去|转身|休息|进入)|\b(?:continue|next|then|afterwards)\b/i;
const rewrite=/重来|重排|重做|重写|重编|覆盖|从头|清空|新建.{0,12}(?:世界|场景|片场)|重新(?:排|编排|搭建|剪辑)|(?:改|删|替换|移除|去掉).{0,12}(?:原有|之前|前面|已有|现有|先前|旧的|第.{1,3}段)|(?:原有|之前|前面|已有|现有|先前|旧的|第.{1,3}段).{0,12}(?:改为|改成|删掉|替换|移除|去掉)|\b(?:replace|rewrite|start over|retime)\b/i;
const editCamera=/(?:删除|移除|去掉).{0,12}(?:摄影机|机位|镜头)|(?:调整|修改|改一下)(?:选中|当前|原有|指定|第).{0,10}(?:摄影机|机位|镜头)/;
const removeObject=/^(?:请|帮我|把)?(?:删除|移除|去掉|删掉).{0,20}(?:主角|角色|演员|人物|对象|道具)/;
const rangeText=/(\d+(?:\.\d+)?)\s*(?:秒)?\s*(?:到|至|[-–—~～])\s*(\d+(?:\.\d+)?)\s*秒/;
const rangeChange=/(?:动作|走位|表演|剧情|进门|书桌|沙发|坐下|休息|躺|转身).{0,50}(?:改为|改成|换成|替换为|替换成)|(?:改为|改成|换成|替换为|替换成).{0,40}(?:走到|来到|沙发|书桌|坐下|休息|躺|转身)/;
const animatedFields=['position','scale','rotation','rotationX','rotationZ','keyframes','visible'];

export function continuationPolicy(project,instruction,{cameraCorrection=false}={}){
  const requested=instruction.replace(/(?:不要|不能|不可|不许|禁止|别)(?:再)?(?:覆盖|替换|重做|重排|删除|改动|修改)(?:原有|之前|前面|已有|现有|先前|旧的|第.{1,3}段)?/g,'');
  const start=Math.min(300,storyEnd(project)),intent=later.test(instruction);
  const times=requested.match(rangeText);
  if(start>0&&(times&&/(改|换|替|调整|重排|重做)/.test(requested)||rangeChange.test(requested))){
    return {mode:'range',start,intent,window:times?{start:Number(times[1]),end:Number(times[2])}:null};
  }
  const replacing=rewrite.test(requested)||!intent&&removeObject.test(requested.trim());
  return {mode:!replacing&&start>0?'append':'edit',start,intent,cameraCorrection:!intent&&(cameraCorrection||editCamera.test(requested))};
}

function assertPrefix(previous,next,label){
  if(!previous.every((entry,index)=>same(entry,next[index])))throw new Error(`已有${label}必须保留；请把新增内容追加到原列表末尾。`);
}

function assertContinuation(previous,next,policy){
  if(policy.mode!=='append')return;
  const {start,intent,cameraCorrection}=policy;
  const afterStart=(time,label)=>{if(time<start-1e-7)throw new Error(`新增${label}需要从 ${start.toFixed(2)} 秒或之后开始。`);};
  for(const [field,label] of [['events','事件'],['script','对白']]){
    const prior=previous[field]||[];
    assertPrefix(prior,next[field]||[],label);
    for(const entry of (next[field]||[]).slice(prior.length)){
      afterStart(entry.time,label);
      if(entry.time+entry.duration>300)throw new Error(`新增${label}的结束时间超过300秒。`);
    }
  }
  if(!cameraCorrection)assertPrefix(previous.shots,next.shots,'镜头及机位');
  const ids=new Set(previous.shots.map(shot=>shot.id));
  for(const slot of cameraSlots(next))if(!ids.has(slot.shot.id))afterStart(slot.start,'镜头');
  const objects=new Map(next.objects.map(o=>[o.id,o]));
  for(const before of previous.objects){
    const after=objects.get(before.id);
    const animated=intent||before.kind==='person'||before.motion?.path?.length||before.keyframes?.length||actionEnd(before)>0||
      after?.motion?.path?.length||after?.keyframes?.length;
    if(!after){
      if(animated)throw new Error(`续写需要保留原对象「${before.name}」，请使用其现有 ID 追加动作。`);
      continue;
    }
    const {colorIndex:beforeColor,...oldMotion}=before.motion||{};
    const {colorIndex:afterColor,...newMotion}=after.motion||{};
    if(animated&&(!same(oldMotion,newMotion)||animatedFields.some(key=>!same(before[key],after[key]))))
      throw new Error(`请保留「${before.name}」的起点、原动线和关键帧，使用 append-action 在后面接续。`);
    assertPrefix(before.actionClips||[],after.actionClips||[],`「${before.name}」的动作片段`);
    if(!same(before.actionEdits,after.actionEdits))throw new Error('续写需保留已生效的局部动作修改');
    for(const clip of (after.actionClips||[]).slice(before.actionClips?.length||0))afterStart(clip.start,'动作');
  }
  const oldIds=new Set(previous.objects.map(o=>o.id));
  for(const object of next.objects)if(!oldIds.has(object.id)){
    if(object.motion?.path?.length)afterStart(object.motion.start,'走位');
    if(object.keyframes?.length)afterStart(object.keyframes[0].time,'动作');
    for(const clip of object.actionClips||[])afterStart(clip.start,'动作');
  }
}

export function storyTransaction(project,operations,policy){
  if(!Array.isArray(operations))return transaction(project,operations);
  const append=policy?.mode==='append';
  const range=policy?.mode==='range';
  const start=policy?.start??Math.min(300,storyEnd(project));
  const actionEnds=new Map(project.objects.map(o=>[o.id,actionEnd(o)]));
  const shotIds=new Set(project.shots.map(s=>s.id));
  let shotEnd=cameraTimelineEnd(project);
  const prepared=operations.map(op=>{
    if(append&&['actionClips','actionEdits'].some(field=>op.type==='update'&&Object.hasOwn(op.changes||{},field)||op.type==='add'&&op[field]!==undefined))
      throw new Error('续写片段需使用 append-action，以实际上一段画面作为起点。');
    if(range){
      if(op.type==='add'&&!op.keyframes?.length&&!op.motion?.path?.length&&!op.actionClips&&!op.actionEdits)return op;
      if(!['replace-action-range','plan-sofa-rest'].includes(op.type))throw new Error('局部修改请使用 replace-action-range 或 plan-sofa-rest，保留范围外的原编排。');
      const at=op.start??policy.window?.start,end=op.end??policy.window?.end;
      if(!Number.isFinite(at)||!Number.isFinite(end))throw new Error('请先读取并指定要替换的起止秒数。');
      if(policy.window&&(at<policy.window.start||end>policy.window.end))throw new Error('替换动作超出用户指定的时间范围。');
      return {...op,start:at,end,extendTail:!policy.window&&op.extendTail!==false};
    }
    if(append&&(op.type==='replace-action-range'||op.type==='plan-sofa-rest'&&op.end!==undefined))throw new Error('当前请求是续写，请把新动作放在剧情末尾。');
    if(op.type==='plan-sofa-rest')return {...op,start:op.start??Math.max(start,actionEnds.get(op.id)||0)};
    if(op.type==='append-action'){
      const at=op.start??Math.max(start,actionEnds.get(op.id)||0);
      actionEnds.set(op.id,at+op.duration);
      return {...op,start:at};
    }
    if(append&&op.type==='shot'&&op.shot&&!shotIds.has(op.shot.id)){
      const at=op.shot.start??Math.max(start,shotEnd);
      shotEnd=Math.max(shotEnd,at+op.shot.duration);
      shotIds.add(op.shot.id);
      return {...op,shot:{...op.shot,start:at}};
    }
    return op;
  });
  const next=transaction(project,prepared,{extendDuration:append});
  if(append)assertContinuation(project,next,policy);
  return next;
}
