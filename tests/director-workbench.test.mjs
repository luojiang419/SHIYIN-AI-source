import {test} from 'node:test';
import assert from 'node:assert/strict';
import {clone,baseProject,metadata,projectStamp,createDraft,validateProject,addPlan,loadPlan,anchorsToProject,validateAnchorCoverage} from '../src/director/core.mjs';
import {recordVideo} from '../src/director/media.mjs';
import {runDirectorAgent,parseToolReplies,nativeContext} from '../src/director/agent.mjs';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

export function fixture(){
  const transform=position=>({position,rotation:[0,0,0],scale:[1,1,1]});
  return {version:1,scene:{backgroundColor:'#000000',showGrid:true},assets:[],
    objects:[{id:'person1',name:'人物一',kind:'character',bodyType:'mannequin',color:'#4F8EF7',visible:true,locked:false,
      transform:transform([0,0,0]),characterRig:{rigType:'ue4-mannequin',posePresetId:'stand',controls:{}}},
    {id:'camera_object_1',kind:'camera',name:'机位一',linkedCameraId:'cam1',transform:transform([0,2,8])},
    {id:'camera_object_2',kind:'camera',name:'机位二',linkedCameraId:'cam2',transform:transform([5,3,8])}],
    cameras:[{id:'cam1',name:'机位一',fov:50,targetMode:'manual',target:[0,1,0],transform:transform([0,2,8])},
      {id:'cam2',name:'机位二',fov:35,targetMode:'manual',target:[0,1,0],transform:transform([5,3,8])}],activeCameraId:'cam1',
    timeline:{durationSeconds:5,tracks:[{targetType:'object',targetId:'person1',property:'position',keyframes:[{time:0,value:[0,0,0]},{time:5,value:[1,0,0],easing:{incoming:[-0.5,0]}}]}]}};
}

test('私有草稿原子应用：后续操作失败时整批回滚，原工程不变',()=>{
  const project=fixture(),before=clone(project),draft=createDraft(project,{scope:'scene'});
  assert.throws(()=>draft.edit([{section:'object',id:'person1',path:['name'],op:'replace',value:'新名字'},
    {section:'camera',id:'cam1',path:['transform','position'],op:'replace',value:[1,2]}]),/三维数组/);
  assert.equal(draft.read({section:'object',id:'person1'}).name,'人物一');assert.equal(draft.edited,false);assert.deepEqual(project,before);
});
test('只改当前机位：禁止角色、其他机位和其他机位轨道',()=>{
  const project=fixture(),draft=createDraft(project,{scope:'camera',cameraId:'cam1'});
  for(const operation of [{section:'object',id:'person1',path:['name'],op:'replace',value:'错误'},
    {section:'camera',id:'cam2',path:['fov'],op:'replace',value:80},
    {section:'track',targetType:'camera',targetId:'cam2',property:'fov',op:'upsert',value:[{time:0,value:80}]}])assert.throws(()=>draft.edit([operation]),/范围/);
  draft.edit([{section:'camera',id:'cam1',path:['fov'],op:'replace',value:70}]);
  const result=draft.result();assert.equal(result.cameras[0].fov,70);assert.deepEqual(result.cameras[1],project.cameras[1]);assert.deepEqual(result.timeline,project.timeline);
});
test('只改选中对象：原生姿态轨道可编辑，稳定 ID 不依赖列表顺序',()=>{
  const project=fixture();project.objects.reverse();const draft=createDraft(project,{scope:'selected',selectedIds:['person1']});
  draft.edit([{section:'track',targetType:'object',targetId:'person1',property:'pose',op:'upsert',value:[{time:0,value:{'rightElbow.bend':0}},{time:2,value:{'rightElbow.bend':80}}]}]);
  assert.deepEqual(draft.result().timeline.tracks[0],project.timeline.tracks[0]);assert.equal(draft.result().timeline.tracks[1].keyframes[1].value['rightElbow.bend'],80);
  assert.throws(()=>createDraft(project,{scope:'selected'}),/先选择/);
});

test('原生 Storyboarder 骨架按弧度保存，非法姿态不能污染草稿',()=>{
  const draft=createDraft(fixture(),{scope:'selected',selectedIds:['person1']});
  draft.edit([{section:'object',id:'person1',path:['characterRig','storyboarder'],op:'add',value:{skeleton:{Head:{name:'Head',rotation:{x:0,y:0.5,z:0}}},poleTargets:{}}}]);
  const before=clone(draft.result());assert.equal(before.objects.find(item=>item.id==='person1').characterRig.storyboarder.skeleton.Head.rotation.y,0.5);
  assert.throws(()=>draft.edit([{section:'object',id:'person1',path:['characterRig','storyboarder','skeleton','Head','rotation','y'],op:'replace',value:1000}]),/骨骼旋转/);
  assert.deepEqual(draft.result(),before);assert.deepEqual(before.objects.find(item=>item.id==='person1').characterRig.controls,{});
});

test('禁止原型访问、外部资产和非有限数值',()=>{
  const draft=createDraft(fixture(),{scope:'scene'});
  assert.throws(()=>draft.edit([JSON.parse('{"section":"scene","op":"add","path":["__proto__"],"value":{"polluted":1}}')]),/范围|字段/);
  assert.throws(()=>draft.edit([{section:'object',id:'person1',op:'add',path:['url'],value:'https://invalid/model.glb'}]),/未开放/);
  assert.throws(()=>draft.edit([{section:'camera',id:'cam1',path:['fov'],op:'replace',value:NaN}]),/有限/);
  assert.equal({}.polluted,undefined);
  assert.throws(()=>draft.read({query:{include:'schema'}}),/不接受 query/);
});
test('删除跟随目标必须同时修复镜头引用，删除轨道自动清理',()=>{
  const project=fixture();project.cameras[0].targetMode='object';project.cameras[0].targetObjectId='person1';const draft=createDraft(project,{scope:'scene'});
  assert.throws(()=>draft.edit([{section:'object',id:'person1',op:'remove',path:[]}]),/跟随对象/);
  draft.edit([{section:'camera',id:'cam1',op:'replace',path:['targetMode'],value:'manual'},
    {section:'object',id:'person1',op:'remove',path:[]}]);
  assert.equal(draft.result().timeline.tracks.length,0);assert.equal(draft.result().objects.some(item=>item.id==='person1'),false);
});
test('拒绝关键帧乱序、缺失目标、非法姿态，保留已有缓动',()=>{
  for(const frames of [[{time:1,value:[0,0,0]},{time:1,value:[1,0,0]}],[{time:6,value:[0,0,0]}]]){
    const draft=createDraft(fixture(),{scope:'scene'});assert.throws(()=>draft.edit([{section:'track',targetType:'object',targetId:'person1',property:'position',op:'upsert',value:frames}]),/时间|范围/);
  }
  const invalid=fixture();invalid.timeline.tracks[0].targetId='missing';assert.throws(()=>validateProject(invalid),/不存在/);
  const draft=createDraft(fixture(),{scope:'scene'});assert.throws(()=>draft.edit([{section:'object',id:'person1',op:'add',path:['characterRig','controls','evil'],value:20}]),/未知姿态/);
});
test('多方案保存完整场景，切换不会让后一个场景污染前一个',()=>{
  const initial=fixture(),saved=addPlan(initial,{name:'A'}),changed=baseProject(saved);changed.objects[0].transform.position=[9,0,0];
  const second=addPlan(saved,{name:'B',snapshot:changed}),first=loadPlan(second,second.director.plans[0].id);
  assert.deepEqual(first.objects[0].transform.position,[0,0,0]);assert.deepEqual(second.objects[0].transform.position,[9,0,0]);
  assert.equal(first.director.plans.length,2);assert.equal(first.director.plans[0].snapshot.director,undefined);
});
test('载入其他方案前自动保留手动未保存的场景',()=>{
  let project=addPlan(fixture(),{name:'A'});const id=project.director.selectedPlanId;project.objects[0].name='手动修改';
  project=loadPlan(project,id);assert.equal(project.objects[0].name,'人物一');assert.equal(project.director.plans.at(-1).snapshot.objects[0].name,'手动修改');
});
test('机位锚点生成原生轨道，保留角色动作和其他机位',()=>{
  const initial=fixture(),anchors=[{view:{fov:50,target:[0,1,0]},native:{position:[0,2,8],rotation:[0,0,0]}},
    {view:{fov:60,target:[0,1,0]},native:{position:[4,2,5],rotation:[0,0.4,0]}}];
  const next=anchorsToProject(initial,anchors,3);assert.deepEqual(next.timeline.tracks[0],initial.timeline.tracks[0]);assert.deepEqual(next.cameras[1],initial.cameras[1]);
  assert.equal(next.timeline.tracks.length,4);assert.equal(next.timeline.tracks.at(-1).keyframes.at(-1).time,3);assert.equal(next.timeline.durationSeconds,5);
  assert.throws(()=>anchorsToProject(initial,anchors.slice(0,1),3),/2～24/);
  validateAnchorCoverage(next,anchors,'cam1');
  assert.throws(()=>validateAnchorCoverage(initial,anchors,'cam1'),/按顺序覆盖/);
});
test('仅修改 FOV 不顺带改写相机物体元数据',()=>{
  const project=fixture();delete project.objects[1].name;const draft=createDraft(project,{scope:'camera'});
  draft.edit([{section:'camera',id:'cam1',path:['fov'],op:'replace',value:62}]);assert.deepEqual(draft.result().objects,project.objects);
});
test('选择整个群演可编辑群演轨道，局部选择不能影响整组',()=>{
  const project=fixture();project.objects[0].crowdId='crowd1';const member=clone(project.objects[0]);member.id='person2';project.objects.push(member);
  const operation={section:'track',targetType:'crowd',targetId:'crowd1',property:'pose',op:'upsert',value:[{time:0,value:{'head.yaw':0}},{time:2,value:{'head.yaw':20}}]};
  assert.throws(()=>createDraft(project,{scope:'selected',selectedIds:['person1']}).edit([operation]),/范围/);
  const draft=createDraft(project,{scope:'selected',selectedIds:['person1','person2']});draft.edit([operation]);assert.equal(draft.result().timeline.tracks.at(-1).targetType,'crowd');
});
test('非法视频时长在启动编码器前被拒绝',async()=>{
  await assert.rejects(recordVideo({durationSeconds:0}),/大于 0/);
});
test('AI 工具循环修复非法批次，完成后才产生独立结果',async()=>{
  const project=fixture(),before=projectStamp(project),replies=[
    {tool:'readDocument',arguments:{section:'schema'}},
    {tool:'editDocument',arguments:{operations:[{section:'camera',id:'cam1',path:['fov'],op:'replace',value:500}]}},
    {tool:'editDocument',arguments:{operations:[{section:'camera',id:'cam1',path:['fov'],op:'replace',value:65}]}},
    {tool:'readDocument',arguments:{section:'camera',id:'cam1'}},
    {tool:'finish',arguments:{name:'新镜头',summary:'镜头已调整'}},
  ];let count=0;
  const result=await runDirectorAgent({project,instruction:'调整焦距',scope:'camera',cameraId:'cam1',signal:new AbortController().signal,
    request:async body=>{if(count===2)assert.match(body.message,/toolError/);return {text:JSON.stringify(replies[count++])};}});
  assert.equal(result.project.cameras[0].fov,65);assert.equal(result.rounds,5);assert.equal(projectStamp(project),before);
});
test('真实模型串接工具 JSON 可顺序执行，严格拒绝附带文本及提前 finish',async()=>{
  const calls=[{tool:'readDocument',arguments:{section:'camera',id:'cam1'}},
    {tool:'editDocument',arguments:{operations:[{section:'camera',id:'cam1',path:['fov'],op:'replace',value:62}]}},
    {tool:'finish',arguments:{name:'含 {括号} 与 \\"转义的方案',summary:'已修改'}}];
  const text=calls.map(value=>JSON.stringify(value)).join('');assert.equal(parseToolReplies(text).length,3);
  const result=await runDirectorAgent({project:fixture(),scope:'camera',cameraId:'cam1',instruction:'FOV改62',request:async()=>({text})});
  assert.equal(result.project.cameras[0].fov,62);assert.equal(result.rounds,1);
  assert.throws(()=>parseToolReplies(text+'已完成'),/JSON/);assert.throws(()=>parseToolReplies(JSON.stringify(calls[2])+JSON.stringify(calls[0])),/最后/);
});
test('原生骨架AI上下文有体积上限，优先选中人物且不改本地基础骨架',()=>{
 const pose={skeleton:Object.fromEntries(Array.from({length:67},(_,i)=>['Bone'+i,{rotation:{x:0.123456789,y:0.234567891,z:0.345678912},position:{x:0.123456789,y:0.2,z:0.3}}])),position:[0,-0.006173791,0],rotation:[0,0,0]};
 const characters=Array.from({length:100},(_,i)=>({id:'actor-'+i,model:'adult-male',storyboarder:structuredClone(pose)})),before=structuredClone(characters),context=nativeContext(characters,['actor-99']);
 assert.ok(JSON.stringify(context).length<10000);assert.equal(context[0].id,'actor-99');assert.equal(context[0].storyboarder.skeleton.Bone0.position,undefined);assert.deepEqual(characters,before);
});
test('JSON 仅修复缺失或尾随逗号，原字段与数值保持不变',async()=>{
  const call={tool:'editDocument',arguments:{operations:[{section:'track',targetType:'camera',targetId:'cam1',property:'position',op:'upsert',value:[{time:0,value:[0,2,8]},{time:2,value:[1,2,8]}]}]}};
  const malformed=JSON.stringify(call).replace('},{"time":2','}{"time":2').replace('"cam1","property"','"cam1" "property"').replace('[1,2,8]','[1,2,8,]');
  assert.deepEqual(parseToolReplies(malformed),[call]);
  const result=await runDirectorAgent({project:fixture(),scope:'camera',cameraId:'cam1',instruction:'向右平移',request:async()=>({text:malformed+JSON.stringify({tool:'finish',arguments:{summary:'运镜完成'}})})});
  assert.deepEqual(result.project.timeline.tracks.find(item=>item.targetId==='cam1').keyframes,call.arguments.operations[0].value);
  for(const invalid of ['{"tool":"editDocument","arguments":{"operations":[1-2]}}','{"tool":"editDocument","arguments":{"operations":[0.1+0.2]}}','{"tool":"editDocument","arguments":{"operations":[...frames]}}','{"tool":"editDocument","arguments":{"operations":[{"value":"未闭合}]}'])assert.throws(()=>parseToolReplies(invalid),/JSON|格式/);
});
test('无法安全修复的 JSON 给出具体格式反馈，不混入轨道示例',async()=>{
  let requests=0;
  const result=await runDirectorAgent({project:fixture(),scope:'camera',cameraId:'cam1',instruction:'FOV改62',request:async body=>{
    requests++;if(requests===1)return {text:'{"tool":"editDocument","arguments":{"operations":[{"value":[0.1+0.2]}]}}'};
    const feedback=JSON.parse(body.message);assert.ok(feedback.formatError);assert.equal(feedback.trackFormat,undefined);assert.match(feedback.next,/一个编辑操作/);
    return {text:JSON.stringify({tool:'editDocument',arguments:{operations:[{section:'camera',id:'cam1',path:['fov'],op:'replace',value:62}]}})+JSON.stringify({tool:'finish',arguments:{summary:'已改62'}})};
  }});assert.equal(result.project.cameras[0].fov,62);assert.equal(requests,2);
});
test('范围或能力不匹配的 finish 立即说明原因，不触发重复生成',async()=>{
  let requests=0;const project=fixture(),before=clone(project);
  await assert.rejects(runDirectorAgent({project,scope:'camera',cameraId:'cam1',instruction:'人物开心的招手',request:async()=>{requests++;return {text:JSON.stringify({tool:'finish',arguments:{summary:'请将修改范围切到只改已选对象或整场景；可设置静态招手姿势，关节动画尚未支持。'}})};}}),/修改范围.*静态招手/);
  assert.equal(requests,1);assert.deepEqual(project,before);
});
test('AI 不能把未生效的旧姿态参数或空结果当作成功方案',async()=>{
  await assert.rejects(runDirectorAgent({project:fixture(),scope:'scene',instruction:'抬手',nativeCharacters:[{id:'person1'}],maxRounds:1,
    request:async()=>({text:JSON.stringify({tool:'editDocument',arguments:{operations:[{section:'object',id:'person1',path:['characterRig','controls'],op:'replace',value:{'leftShoulder.pitch':60}}]}})})}),/上限/);
  await assert.rejects(runDirectorAgent({project:fixture(),scope:'scene',instruction:'抬手',maxRounds:3,
    request:async()=>({text:JSON.stringify({tool:'finish',arguments:{summary:'不支持此动画'}})})}),/未产生可应用.*不支持/);
});
test('取消或场景变更时，AI 返回结果不能覆盖用户编辑',async()=>{
  const project=fixture(),controller=new AbortController();
  await assert.rejects(runDirectorAgent({project,instruction:'改变镜头',scope:'camera',cameraId:'cam1',signal:controller.signal,
    request:async()=>{controller.abort(new Error('测试取消'));return {text:'{}'};}}),/测试取消/);
  let current=true;
  await assert.rejects(runDirectorAgent({project,instruction:'改变镜头',scope:'camera',cameraId:'cam1',signal:new AbortController().signal,isCurrent:()=>current,
    request:async()=>{current=false;return {text:'{}'};}}),/场景已被修改/);
  assert.equal(project.cameras[0].fov,50);
});
test('两种画布的真实输出回调保留 video 类型',async()=>{
  for(const [path,name] of [['static/js/canvas.js','createClassicDirectorOutputNode'],['static/js/smart-canvas.js','createSmartDirectorOutputNode']]){
    const source=await readFile(path,'utf8'),start=source.indexOf(`function ${name}(`),end=source.indexOf('\nfunction ',start+10);
    const context={nodes:[],connections:[],selected:new Set(),MEDIA_NODE_DEFAULT_SCALE:1,Date,Number,Math,pushUndo(){},uid:()=>Math.random().toString(),
      smartFreeNodePoint:()=>({x:1,y:1}),positionCanvasNodeRelative(){},connectInputNode(){},render(){},scheduleSave(){}};
    vm.createContext(context);vm.runInContext(source.slice(start,end),context);
    const result=context[name]({id:'director',directorCaptures:[]},{url:'/output/test.mp4',kind:'video'});
    assert.equal(result.images[0].kind,'video');
  }
});
