// 原生导演台的数据与事务层，不依赖浏览器或模型供应商。
import {isModelId,models,boneLabels} from './storyboarder/rig.mjs';
import {validateNativeAnimation,upsertNativeTrack,nativeTracks,describeNativePose} from './storyboarder/animation.mjs';
export const clone = value => structuredClone(value);
export const maxPlans = 12;
const blockedKeys = new Set(['__proto__', 'prototype', 'constructor']);
const objectFields = new Set(['name', 'visible', 'locked', 'color', 'transform', 'characterRig', 'bodyType', 'geometryType']);
const cameraFields = new Set(['name', 'fov', 'transform', 'target', 'targetMode', 'targetObjectId']);
const sceneFields = new Set(['backgroundColor', 'directorBackground', 'showGrid', 'showGround', 'groundOpacity', 'groundHeight', 'directorLighting']);
export const lightingDefaults = Object.freeze({globalEnabled:true, globalIntensity:1.15, sunEnabled:true,
  azimuth:53.13, elevation:45, intensity:1.2, color:'#ffffff', shadows:false, sky:false});
const bodyTypes = ['mannequin','female','broad','muscular','slim','teen','child','chibi'];
const geometryTypes = ['box','sphere','cylinder','torus','cone','pyramid'];
const poseKeys = new Set(['body.offsetY', ...['body','torso','head'].flatMap(name => ['pitch','yaw','roll'].map(axis => `${name}.${axis}`)),
  ...['leftShoulder','rightShoulder','leftHip','rightHip'].flatMap(name => ['pitch','spread','twist'].map(axis => `${name}.${axis}`)),
  ...['leftElbow','rightElbow','leftKnee','rightKnee'].map(name => `${name}.bend`),
  ...['leftHand','rightHand','leftFoot','rightFoot'].flatMap(name => ['pitch','roll','twist'].map(axis => `${name}.${axis}`))]);

function ensure(condition, message) { if (!condition) throw new Error(message); }
function number(value, label, min=-10000, max=10000) {
  ensure(typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max, `${label} 超出范围 ${min}～${max}`);
}
function vector(value, label, min=-10000, max=10000) {
  ensure(Array.isArray(value) && value.length === 3, `${label} 必须是三维数组`);
  value.forEach(item => number(item, label, min, max));
}
function color(value) { ensure(typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value), '颜色必须为 #RRGGBB'); }
function id(value) { ensure(typeof value === 'string' && /^[\w:-]{1,120}$/.test(value), '对象 ID 无效'); }
function safeValue(value, depth=0) {
  ensure(depth <= 32, '数据嵌套过深');
  if (typeof value === 'number') ensure(Number.isFinite(value), '数值必须有限');
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      ensure(!blockedKeys.has(key), '禁止访问原型字段');
      safeValue(item, depth + 1);
    }
  }
}
function pose(value) {
  ensure(value && typeof value === 'object' && !Array.isArray(value), '姿态控制值必须为对象');
  for (const [key, item] of Object.entries(value)) {
    ensure(poseKeys.has(key), `未知姿态参数：${key}`);
    number(item, key, key === 'body.offsetY' ? -3 : -180, key === 'body.offsetY' ? 3 : 180);
  }
}
function transform(value) {
  ensure(value && typeof value === 'object', '缺少物体变换');
  vector(value.position, '位置'); vector(value.rotation, '旋转', -Math.PI*20, Math.PI*20);
  vector(value.scale, '缩放', 0.001, 1000);
}
function storyboarder(value){
  ensure(value&&typeof value==='object'&&!Array.isArray(value),'Storyboarder 姿态无效');
  ensure(value.skeleton&&typeof value.skeleton==='object'&&Object.keys(value.skeleton).length<=300,'Storyboarder 骨骼数据无效');
  for(const [name,bone] of Object.entries(value.skeleton)){
    ensure(/^[A-Za-z][\w.-]{0,100}$/.test(name),'Storyboarder 骨骼名称无效');
    for(const axis of ['x','y','z'])number(bone.rotation?.[axis],'骨骼旋转',-Math.PI*20,Math.PI*20);
    if(bone.position)for(const axis of ['x','y','z'])number(bone.position[axis],'骨骼位置');
  }
  if(value.position)vector(value.position,'人物位置');if(value.rotation)vector(value.rotation,'人物旋转',-Math.PI*20,Math.PI*20);
}
export function validateLighting(input) {
  const value = {...lightingDefaults, ...input};
  for (const key of ['globalEnabled','sunEnabled','shadows','sky']) ensure(typeof value[key] === 'boolean', `${key} 必须是开关`);
  for (const key of Object.keys(value)) ensure(Object.hasOwn(lightingDefaults,key), `未知灯光参数：${key}`);
  number(value.globalIntensity,'环境光',0,10); number(value.intensity,'太阳光',0,20);
  number(value.azimuth,'太阳方位',-360,360); number(value.elevation,'太阳高度',-10,90); color(value.color);
  return value;
}
export function baseProject(project) {
  const {director, ...base} = project;
  return clone(base);
}
export const projectStamp = project => JSON.stringify(baseProject(project));
export function metadata(project) {
  const value = project.director || {};
  return {version:1, anchors:[], plans:[], selectedPlanId:'', ai:{}, references:[], ...clone(value)};
}
export function validateProject(project) {
  ensure(project?.version === 1, '导演台工程版本无效');
  safeValue(project);
  ensure(JSON.stringify(project).length <= 2_000_000, '单个场景过大，请精简关键帧');
  ensure(Array.isArray(project.objects) && project.objects.length <= 2000, '场景最多 2000 个物体');
  ensure(Array.isArray(project.cameras) && project.cameras.length <= 100, '场景最多 100 个机位');
  const objects = new Map();
  for (const item of project.objects) {
    id(item.id); ensure(!objects.has(item.id), '物体 ID 重复'); objects.set(item.id,item);
    ensure(['character','prop','camera'].includes(item.kind), '未知物体类型');
    transform(item.transform);
    for(const key of ['visible','locked'])if(item[key]!==undefined)ensure(typeof item[key]==='boolean',`${key} 必须是开关`);
    if (item.color) color(item.color);
    if (item.kind === 'character') { ensure(bodyTypes.includes(item.bodyType || 'mannequin'),'未知体型'); ensure(!item.characterRig||item.characterRig.rigType==='ue4-mannequin','角色骨架类型无效');if(item.characterRig?.storyboarderModel)ensure(isModelId(item.characterRig.storyboarderModel),'未知 Storyboarder 模型');if(item.characterRig?.storyboarder)storyboarder(item.characterRig.storyboarder);pose(item.characterRig?.controls || {}); }
    if (item.geometryType) ensure(geometryTypes.includes(item.geometryType),'未知几何体');
  }
  const cameras = new Map();
  for (const item of project.cameras) {
    id(item.id); ensure(!cameras.has(item.id),'机位 ID 重复'); cameras.set(item.id,item);
    transform(item.transform); vector(item.target,'镜头朝向'); number(item.fov,'FOV',10,120);
    ensure(['manual','object'].includes(item.targetMode),'未知取景目标模式');
    if (item.targetMode === 'object') ensure(objects.has(item.targetObjectId),'相机跟随对象不存在');
    ensure(project.objects.some(object => object.kind === 'camera' && object.linkedCameraId === item.id), '机位缺少相机物体');
  }
  for (const item of project.objects) if (item.kind === 'camera') ensure(cameras.has(item.linkedCameraId),'相机物体指向不存在的机位');
  if (project.activeCameraId) ensure(cameras.has(project.activeCameraId),'当前机位不存在');
  const timeline = project.timeline;
  number(timeline?.durationSeconds,'动画时长',1/30,300);
  ensure(Array.isArray(timeline.tracks) && timeline.tracks.length <= 2000,'动画轨道过多');
  const keys = new Set(); let frameCount=0;
  for (const track of timeline.tracks) {
    ensure(['object','camera','crowd'].includes(track.targetType),'轨道目标类型无效');
    const key = `${track.targetType}:${track.targetId}:${track.property}`;
    ensure(!keys.has(key),'同一属性存在重复轨道'); keys.add(key);
    const target = track.targetType === 'camera' ? cameras.get(track.targetId) : track.targetType === 'object' ? objects.get(track.targetId)
      : project.objects.find(item => item.crowdId === track.targetId);
    ensure(target,'轨道引用了不存在的物体或机位');
    const properties = track.targetType === 'camera' ? ['position','rotation','fov'] : ['position','rotation','scale','pose'];
    ensure(properties.includes(track.property),'轨道属性无效');
    ensure(Array.isArray(track.keyframes) && track.keyframes.length > 0 && track.keyframes.length <= 2000,'轨道关键帧数量无效');
    let previous=-1;
    for (const frame of track.keyframes) {
      number(frame.time,'关键帧时间',0,timeline.durationSeconds);
      ensure(frame.time > previous,'关键帧时间必须严格递增'); previous=frame.time;
      if (track.property === 'fov') number(frame.value,'镜头 FOV',10,120);
      else if (track.property === 'pose') { ensure(target.kind === 'character','只有角色支持姿态'); pose(frame.value); }
      else vector(frame.value,'关键帧', track.property === 'scale' ? 0.001 : -10000, track.property === 'scale' ? 1000 : 10000);
      if (frame.easing) for (const name of ['incoming','outgoing']) {
        const point=frame.easing[name];
        if (point) { ensure(Array.isArray(point) && point.length === 2,'缓动控制点无效'); point.forEach(value=>number(value,'缓动控制点',-10,10)); }
      }
    }
    frameCount += track.keyframes.length;
  }
  ensure(frameCount <= 20000,'场景最多 20000 个关键帧');
  if (project.scene.directorLighting) validateLighting(project.scene.directorLighting);
  if(project.scene.directorBackground!==undefined)ensure(['theme','custom'].includes(project.scene.directorBackground),'背景模式无效');
  validateNativeAnimation(project);
  return project;
}

export function addPlan(project, {name, instruction='', snapshot=baseProject(project), preview=''}={}) {
  validateProject(snapshot);
  const data=metadata(project);
  if (!data.plans.length && projectStamp(snapshot) !== projectStamp(project)) {
    data.plans.push({id:crypto.randomUUID(),name:'初始场景',instruction:'',snapshot:baseProject(project),createdAt:Date.now()});
  }
  const plan={id:crypto.randomUUID(),name:String(name || `方案 ${data.plans.length + 1}`).trim().slice(0,80),
    instruction:String(instruction).slice(0,6000),createdAt:Date.now(),snapshot:clone(snapshot),preview};
  data.plans=[...data.plans,plan].slice(-maxPlans); data.selectedPlanId=plan.id;
  return {...clone(snapshot),director:data};
}
export function loadPlan(project, planId) {
  const data=metadata(project), plan=data.plans.find(item=>item.id===planId);
  ensure(plan?.snapshot,'方案不存在'); validateProject(plan.snapshot);
  const selected=data.plans.find(item=>item.id===data.selectedPlanId);
  if (!selected || projectStamp(project) !== projectStamp(selected.snapshot)) {
    data.plans=[...data.plans,{id:crypto.randomUUID(),name:'切换前的编辑',instruction:'',createdAt:Date.now(),snapshot:baseProject(project)}].slice(-maxPlans);
    if (!data.plans.some(item=>item.id===plan.id)) data.plans[0]=plan;
  }
  data.selectedPlanId=plan.id;
  return {...clone(plan.snapshot),director:data};
}
export function anchorsToProject(project, anchors, duration, cameraId=project.activeCameraId) {
  ensure(anchors.length >= 2 && anchors.length <= 24,'请记录 2～24 个机位锚点'); number(duration,'运镜时长',0.2,300);
  ensure(duration*30>=anchors.length-1,'运镜时长不足以容纳全部机位，请增加时长');
  const next=baseProject(project), camera=next.cameras.find(item=>item.id===cameraId);
  ensure(camera,'请先选择一个机位');
  next.timeline.durationSeconds=Math.max(duration,next.timeline.durationSeconds);
  const tracks=['position','rotation','fov'].map(property=>({targetType:'camera',targetId:cameraId,property,keyframes:anchors.map((anchor,index)=>({
    time:Math.round(index*duration/(anchors.length-1)*30)/30,
    value:clone(property === 'fov' ? anchor.view.fov : anchor.native[property]),
    easing:{incoming:[-1/3,0],outgoing:[1/3,0]},
  }))}));
  next.timeline.tracks=[...next.timeline.tracks.filter(track=>track.targetType!=='camera'||track.targetId!==cameraId),...tracks];
  camera.targetMode='manual'; camera.targetObjectId=null;
  camera.transform={...camera.transform,...clone(anchors[0].native)}; camera.fov=anchors[0].view.fov; camera.target=clone(anchors[0].view.target);
  const object=next.objects.find(item=>item.linkedCameraId===cameraId);
  object.transform=clone(camera.transform);
  return validateProject(next);
}

export function validateAnchorCoverage(project,anchors,cameraId=project.activeCameraId){
  if(!anchors.length)return;
  const camera=project.cameras.find(item=>item.id===cameraId);
  ensure(camera?.targetMode==='manual','按锚点运镜需要将当前机位设为 manual，并保留其他机位');
  const tracks=project.timeline.tracks.filter(item=>item.targetType==='camera'&&item.targetId===cameraId);
  const position=tracks.find(item=>item.property==='position'),rotation=tracks.find(item=>item.property==='rotation'),fov=tracks.find(item=>item.property==='fov');
  const close=(left,right)=>Array.isArray(left)?Array.isArray(right)&&left.length===right.length&&left.every((item,index)=>Math.abs(item-right[index])<0.0001):Math.abs(left-right)<0.0001;
  let previous=-1;
  for(const [index,anchor] of anchors.entries()){
    const frame=position?.keyframes.find(item=>item.time>previous&&close(item.value,anchor.native.position));
    ensure(frame,`镜头必须按顺序覆盖机位锚点 ${index+1} 的 native.position`);
    const rotationValue=rotation?.keyframes.find(item=>Math.abs(item.time-frame.time)<0.0001)?.value||camera.transform.rotation;
    const fovValue=fov?.keyframes.find(item=>Math.abs(item.time-frame.time)<0.0001)?.value??camera.fov;
    ensure(close(rotationValue,anchor.native.rotation)&&close(fovValue,anchor.view.fov),`机位锚点 ${index+1} 同时需要正确的 native.rotation 和 view.fov`);
    previous=frame.time;
  }
}

function patchPath(target,path,op,value) {
  ensure(Array.isArray(path) && path.length>0 && path.length<=12,'编辑路径无效');
  for (const key of path) ensure(typeof key==='string' && !blockedKeys.has(key),'编辑路径无效');
  let parent=target;
  for (const key of path.slice(0,-1)) { ensure(parent && Object.hasOwn(parent,key) && typeof parent[key]==='object','编辑路径不存在'); parent=parent[key]; }
  const key=path.at(-1);
  ensure(!Array.isArray(parent),'数组请整体替换');
  if (op==='replace') ensure(Object.hasOwn(parent,key),'替换字段不存在');
  if (op==='add') ensure(!Object.hasOwn(parent,key),'字段已存在，请使用 replace');
  if (op==='remove') { ensure(Object.hasOwn(parent,key),'删除字段不存在'); delete parent[key]; }
  else { ensure(op==='add'||op==='replace','未知编辑操作'); parent[key]=clone(value); }
}

export function createDraft(project,{scope='camera',selectedIds=[],cameraId=project.activeCameraId,nativeCharacters=[]}={}) {
  let draft=baseProject(project), edited=false;
  const original=baseProject(project), selected=new Set(selectedIds);
  const allowedCamera = camera => scope==='scene' || (scope==='camera' && camera===cameraId)
    || original.objects.some(item=>item.linkedCameraId===camera && selected.has(item.id));
  const allowedObject = item => scope==='scene' || (scope==='selected' && selected.has(item.id))
    || (item.kind==='camera' && allowedCamera(item.linkedCameraId));
  ensure(['scene','selected','camera'].includes(scope),'编辑范围无效');
  if (scope==='selected') ensure(selected.size,'请先选择要修改的对象');
  if (scope==='camera') ensure(cameraId && original.cameras.some(item=>item.id===cameraId),'请先选择机位');
  function apply(operation,next) {
    const {section,op,path=[],value}=operation;
    safeValue(operation);
    if(section==='nativeAnimation'){
      const item=next.objects.find(item=>item.id===operation.id&&item.kind==='character');
      ensure(item&&allowedObject(item)&&!item.locked,'原生动作目标不在本次编辑范围内或角色已锁定');
      ensure(['upsert','remove'].includes(op),'原生动作只支持 upsert/remove');
      if(op==='remove')next.storyboarderAnimation={version:1,tracks:nativeTracks(next).filter(track=>track.targetId!==item.id)};
      else Object.assign(next,upsertNativeTrack(next,item.id,value,nativeCharacters.find(value=>value.id===item.id)?.storyboarder));
      return;
    }
    if (section==='track') {
      ensure(['object','camera','crowd'].includes(operation.targetType)&&typeof operation.targetId==='string'&&['position','rotation','scale','pose','fov'].includes(operation.property),'轨道缺少 targetType/targetId/property。相机位置轨道使用 {section:"track",targetType:"camera",targetId:"实际机位ID",property:"position",op:"upsert",value:[{time:0,value:[x,y,z]},{time:2,value:[x,y,z]}]}；不使用 id/path。');
      const {targetType,targetId,property}=operation;
      const crowd=targetType==='crowd'?next.objects.filter(item=>item.crowdId===targetId):[];
      ensure(targetType==='camera' ? allowedCamera(targetId) : targetType==='crowd' ? crowd.length>0&&crowd.every(allowedObject)
        : targetType==='object' && next.objects.some(item=>item.id===targetId&&allowedObject(item)), '该轨道不在本次编辑范围内');
      ensure(['upsert','remove'].includes(op),'轨道只支持 upsert/remove');
      const match=item=>item.targetType===targetType&&item.targetId===targetId&&item.property===property;
      next.timeline.tracks=next.timeline.tracks.filter(item=>!match(item));
      if (op==='upsert') next.timeline.tracks.push({targetType,targetId,property,keyframes:clone(value)});
      return;
    }
    if (section==='timeline') {
      ensure(scope==='scene','只有整场景编辑可改变时长');
      ensure(path.length===1&&path[0]==='durationSeconds'&&op==='replace','只能修改动画时长');
      next.timeline.durationSeconds=value; return;
    }
    if (section==='scene') {
      ensure(scope==='scene'&&sceneFields.has(path[0]),'该场景字段不在编辑范围内');
      patchPath(next.scene,path,op,value); return;
    }
    ensure(section==='object'||section==='camera','未知编辑区域');
    const list=section==='camera' ? next.cameras : next.objects;
    const item=list.find(item=>item.id===operation.id);
    if (!path.length) {
      ensure(scope==='scene','只有整场景编辑可添加或删除对象');
      ensure(op==='add'||op==='remove','不能整体替换已有对象');
      if (op==='add') {
        ensure(!item,'对象 ID 已存在'); id(operation.id); ensure(value?.id===operation.id,'新增对象 ID 不一致');
        const fields=section==='camera'?cameraFields:objectFields;
        for (const key of Object.keys(value)) ensure(['id','kind','linkedCameraId'].includes(key)||fields.has(key),'新增物体含未开放字段');
        if (section==='object') ensure(value.kind==='character'||(value.kind==='prop'&&geometryTypes.includes(value.geometryType)),'只能新增角色或基础几何体');
        list.push(clone(value));
        if (section==='camera') next.objects.push({id:`camera_object_${operation.id}`,kind:'camera',name:value.name,visible:true,locked:false,linkedCameraId:operation.id,transform:clone(value.transform)});
      } else {
        ensure(item,'删除对象不存在'); list.splice(list.indexOf(item),1);
        const removedCamera=section==='camera'?item.id:item.linkedCameraId;
        if (removedCamera) {next.cameras=next.cameras.filter(value=>value.id!==removedCamera); next.objects=next.objects.filter(value=>value.linkedCameraId!==removedCamera);}
        next.timeline.tracks=next.timeline.tracks.filter(track=>track.targetId!==operation.id && track.targetId!==removedCamera);
        if(next.storyboarderAnimation)next.storyboarderAnimation={version:1,tracks:nativeTracks(next).filter(track=>track.targetId!==operation.id)};
        if (!next.cameras.some(value=>value.id===next.activeCameraId)) next.activeCameraId=next.cameras[0]?.id||null;
      }
      return;
    }
    ensure(item,'目标对象不存在'); ensure(section==='camera'?allowedCamera(item.id):allowedObject(item),'目标不在本次编辑范围内');
    const fields=section==='camera'?cameraFields:objectFields;
    ensure(fields.has(path[0]),'该字段未开放给 AI 编辑');
    if (section==='object'&&item.kind==='camera') ensure(path[0]==='name'||path[0]==='visible'||path[0]==='locked','请通过 camera 区域编辑机位变换');
    patchPath(item,path,op,value);
    if (section==='camera') {
      const object=next.objects.find(value=>value.linkedCameraId===item.id);
      if (object && path[0]==='transform') object.transform=clone(item.transform);
      if (object && path[0]==='name') object.name=item.name;
    }
  }
  return {
    get edited(){return edited;},
    summary(){return {scope,cameraId,selectedIds:[...selected],duration:draft.timeline.durationSeconds,objects:draft.objects.map(({id,name,kind,geometryType,crowdId})=>({id,name,kind,geometryType,crowdId})),cameras:draft.cameras.map(({id,name})=>({id,name})),tracks:draft.timeline.tracks.map(({targetType,targetId,property,keyframes})=>({targetType,targetId,property,frames:keyframes.length})),nativeAnimations:nativeTracks(draft).map(track=>({id:track.targetId,frames:track.keyframes.length}))};},
    read(args={}) {
      ensure(args&&typeof args==='object'&&!Array.isArray(args),'读取参数必须是对象');
      ensure(Object.keys(args).every(key=>['section','id','targetType','property'].includes(key)), 'readDocument 不接受 query/include；请使用 arguments:{section:"schema"} 或 {section:"camera",id:"机位ID"}');
      const {section,id:targetId,targetType,property}=args;
      ensure(['summary','schema','scene','timeline','object','camera','track','nativeAnimation','nativePose'].includes(section),'请提供 section:summary|schema|scene|timeline|object|camera|track|nativeAnimation|nativePose');
      if (section==='summary') return this.summary();
      if (section==='schema') return draftSchema;
      if (section==='scene') return clone(draft.scene);
      if (section==='timeline') return {durationSeconds:draft.timeline.durationSeconds};
      if (section==='nativeAnimation') return clone(nativeTracks(draft).find(track=>track.targetId===targetId)||{targetId,keyframes:[]});
      if(section==='nativePose'){const item=draft.objects.find(item=>item.id===targetId&&item.kind==='character');ensure(item,'原生人物不存在');const native=nativeCharacters.find(item=>item.id===targetId);return {id:targetId,storyboarder:describeNativePose(native?.storyboarder||item.characterRig?.storyboarder),boneAxes:native?.boneAxes,poseProbes:native?.poseProbes};}
      const item=section==='object'?draft.objects.find(item=>item.id===targetId):section==='camera'?draft.cameras.find(item=>item.id===targetId)
        :section==='track'?draft.timeline.tracks.find(item=>item.targetId===targetId&&item.targetType===targetType&&item.property===property):undefined;
      ensure(item,'读取的对象或轨道不存在'); return clone(item);
    },
    edit(operations) {
      ensure(Array.isArray(operations)&&operations.length>0&&operations.length<=100,'每批编辑需要 1～100 个操作');
      ensure(JSON.stringify(operations).length<=300000,'编辑批次过大');
      const next=clone(draft); operations.forEach(operation=>apply(operation,next)); validateProject(next);
      draft=next; edited=true; return {applied:operations.length,valid:true};
    },
    result(){ensure(edited,'AI 没有修改场景');return clone(validateProject(draft));},
  };
}

export const draftSchema = {
  readDocument:{arguments:{section:'summary|schema|scene|timeline|object|camera|track|nativeAnimation|nativePose',id:'稳定 ID（对象/机位/群演）',targetType:'object|camera|crowd（读取轨道时）',property:'position|rotation|scale|pose|fov'}},
  editDocument:{arguments:{operations:[{section:'object|camera|scene|timeline|track|nativeAnimation',id:'稳定 ID',path:['transform','position'],op:'add|replace|remove|upsert',value:'新值；track/nativeAnimation用下方精确示例'}]}},
  trackExample:{section:'track',targetType:'object',targetId:'人物 ID',property:'position',op:'upsert',value:[{time:0,value:[0,0,0]},{time:2,value:[1,0,0]}]},
  cameraTrackExample:{section:'track',targetType:'camera',targetId:'机位 ID',property:'position',op:'upsert',value:[{time:0,value:[0,2,8]},{time:3,value:[2,2,8]}]},
  nativeAnimationExample:{section:'nativeAnimation',id:'角色ID',op:'upsert',value:[{time:0,pose:{skeleton:{LeftForeArm:{rotation:{x:0,y:0,z:0}}}},interpolation:'smooth'},{time:1,pose:{skeleton:{LeftForeArm:{rotation:{x:0,y:0,z:0.6}}}},interpolation:'smooth'}]},
  notes:['通过 object/camera 的 id 定位；track 使用 targetType/targetId/property，value 是 keyframes 数组。upsert 整体替换该属性轨道，其他轨道保留。',
    'transform={position:[x,y,z],rotation:[x,y,z],scale:[1,1,1]}，根旋转是 XYZ 弧度，Y 轴朝上。',
    '角色使用 characterRig={rigType:"ue4-mannequin",posePresetId:"stand",storyboarderModel:"adult-male",controls:{}}；rigType/controls 仅保留旧工程兼容标识，新渲染使用 Storyboarder，不得编辑旧 controls。',
    '新人物关节直接使用 characterRig.storyboarder.skeleton[骨骼名]={name,rotation:{x,y,z},position:{x,y,z}}，旋转为 XYZ 弧度；与 Storyboarder 原生结构一致。不要改旧 controls 来调整新模型，不转换旧姿态参数。只修改目标骨骼并保留其他字段。',
    '添加对象：section:object,op:add,path:[],id:新ID,value:{id,name,kind:character,visible:true,locked:false,bodyType:mannequin,color:#4F8EF7,transform,characterRig}。',
    '基础几何体使用 kind:prop,geometryType；机位新增用 section:camera，应用自动创建其相机物体。',
    '机位有 fov、transform、target、targetMode:manual|object、targetObjectId。手工镜头用 manual、targetObjectId:null；目标点不是人物位置。',
    'scene 只开放背景、地面、网格和 directorLighting。数组整体替换，禁止未知字段、脚本、资产路径或外部 URL。',
    '原生人物动画使用 section:nativeAnimation,id:角色ID,op:upsert,value:关键帧数组。每帧 {time,pose:{skeleton:{骨名:{rotation:{x,y,z}}}},interpolation:"smooth|linear|step"}；弧度为原生局部XYZ，基础骨架从 nativeCharacters 自动补齐，未写骨骼保持基础姿势。各帧需写全本次参与动画的骨骼，不要输出67根完整骨架。例子角度只说明格式，应根据实际骨轴与初始姿态编排。',
    '原生动画每个角色最多240帧、全场最多2000帧；time递增且在timeline.durationSeconds内。scope:selected不能改全片时长，scope:scene可在同一批修改时长和动画。只能编辑允许范围内且未锁定的角色；删除角色时一并清理动作。',
    '关键帧时间为秒，严格递增，不能超出时长，建议使用30fps整数帧时间。旧pose轨道仅保留历史数据，不能用它驱动新的原生骨架。',
    '贝塞尔 easing 可选 {outgoing:[1/3,0],incoming:[-1/3,0]}；没有离散切镜属性，不要伪造 cut。'],
  objectFields:[...objectFields],cameraFields:[...cameraFields],sceneFields:[...sceneFields],bodyTypes,geometryTypes,poseKeys:[...poseKeys],storyboarder:{models:models.map(item=>item.id),bones:boneLabels,rotationUnit:'radians',skeletonPath:'characterRig.storyboarder.skeleton'},lighting:lightingDefaults,
};
