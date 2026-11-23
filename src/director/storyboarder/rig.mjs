// Shot Generator 的模型与中文骨骼名称；不转换旧导演台的关节参数。
export const models = Object.freeze([
  {id:'adult-male',name:'成年男性',height:1.8}, {id:'adult-female',name:'成年女性',height:1.68},
  {id:'teen-male',name:'少年',height:1.55}, {id:'teen-female',name:'少女',height:1.5},
  {id:'child',name:'儿童',height:1.15}, {id:'baby',name:'幼儿',height:0.75},
]);
export const boneLabels = Object.freeze({Hips:'骨盆',Spine:'腰部',Spine1:'胸部',Spine2:'上胸',Neck:'颈部',Head:'头部',
  LeftShoulder:'左肩',LeftArm:'左上臂',LeftForeArm:'左肘',LeftHand:'左手腕',RightShoulder:'右肩',RightArm:'右上臂',RightForeArm:'右肘',RightHand:'右手腕',
  LeftUpLeg:'左髋',LeftLeg:'左膝',LeftFoot:'左脚踝',LeftToeBase:'左脚趾',RightUpLeg:'右髋',RightLeg:'右膝',RightFoot:'右脚踝',RightToeBase:'右脚趾'});
const modelIds=new Set(models.map(item=>item.id));
export const isModelId=id=>modelIds.has(id);
export function modelFor(bodyType,rig={}){
  return models.find(item=>item.id===rig.storyboarderModel)||models.find(item=>item.id===({female:'adult-female',teen:'teen-male',child:'child',chibi:'baby'}[bodyType]||'adult-male'));
}
export function labelForBone(name){
  if(boneLabels[name])return boneLabels[name];
  const match=/^(Left|Right)Hand(Thumb|Index|Middle|Ring|Pinky)(\d*)$/.exec(name);
  if(match)return `${match[1]==='Left'?'左':'右'}${{Thumb:'拇指',Index:'食指',Middle:'中指',Ring:'无名指',Pinky:'小指'}[match[2]]}${match[3]}`;
  return name;
}
