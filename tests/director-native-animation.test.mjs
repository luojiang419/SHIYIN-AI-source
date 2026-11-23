import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sampleNativePose,sampleNativeProject,quaternion,recordNativeFrame,editNativePose,removeNativeFrame,trimNativeAnimation,validateNativeAnimation,copyNativeTracks} from '../src/director/storyboarder/animation.mjs';
import {createDraft,validateProject} from '../src/director/core.mjs';
const bone=z=>({rotation:{x:0,y:0,z},position:{x:0,y:1,z:0}});
const pose=z=>({skeleton:{LeftForeArm:bone(z),Head:bone(0.1)},position:[0,0,0],rotation:[0,0,0],poleTargets:{}});
const project=()=>({version:1,scene:{backgroundColor:'#000000'},assets:[],cameras:[],activeCameraId:null,timeline:{durationSeconds:2,tracks:[]},objects:[{id:'actor',kind:'character',name:'人物',visible:true,locked:false,bodyType:'mannequin',transform:{position:[0,0,0],rotation:[0,0,0],scale:[1,1,1]},characterRig:{rigType:'ue4-mannequin',controls:{},storyboarder:pose(0)}}]});
test('原生动画使用最短四元数插值，跨±180°不绕远且未动画骨骼保留',()=>{
 const base=pose(0),frames=[{time:0,pose:{skeleton:{LeftForeArm:{rotation:{x:0,y:0,z:170*Math.PI/180}}}},interpolation:'linear'},{time:2,pose:{skeleton:{LeftForeArm:{rotation:{x:0,y:0,z:-170*Math.PI/180}}}}}];
 const before=structuredClone(base),sample=sampleNativePose(base,frames,1),q=quaternion(sample.skeleton.LeftForeArm.rotation);
 assert.ok(Math.abs(q[2])>0.999,'中间姿势应接近180°而非0°');assert.deepEqual(sample.skeleton.Head,base.skeleton.Head);assert.deepEqual(base,before);
});
test('手动录帧量化30fps，同时间覆盖，首帧保留之前姿势，撤掉最后帧回到静态',()=>{
 const original=project(),before=structuredClone(original);let current=editNativePose(original,'actor',pose(1),1.01,{autoKey:true,baseline:pose(0)});
 assert.deepEqual(current.storyboarderAnimation.tracks[0].keyframes.map(frame=>frame.time),[0,1]);assert.deepEqual(original,before);
 assert.equal(sampleNativePose(current.objects[0].characterRig.storyboarder,current.storyboarderAnimation.tracks[0].keyframes,0).skeleton.LeftForeArm.rotation.z,0);
 current=recordNativeFrame(current,'actor',1,pose(1.2));assert.equal(current.storyboarderAnimation.tracks[0].keyframes.length,2);
 const sampled=sampleNativeProject(current,0.5,{objects:current.objects,cameras:[]});assert.ok(Math.abs(sampled.objects[0].characterRig.storyboarder.skeleton.LeftForeArm.rotation.z-0.6)<1e-6);
 current=removeNativeFrame(current,'actor',1);current=removeNativeFrame(current,'actor',0);assert.equal(current.storyboarderAnimation.tracks.length,0);
});
test('缩短时长保存边界采样、清理已删除人物轨道，不改变旧项目',()=>{
 let current=recordNativeFrame(project(),'actor',0,pose(0));current=recordNativeFrame(current,'actor',2,pose(1));
 const next=trimNativeAnimation({...current,timeline:{...current.timeline,durationSeconds:1}},1);assert.equal(next.storyboarderAnimation.tracks[0].keyframes.at(-1).time,1);assert.ok(Math.abs(next.storyboarderAnimation.tracks[0].keyframes.at(-1).pose.skeleton.LeftForeArm.rotation.z-0.5)<1e-6);validateProject(next);
 const removed=trimNativeAnimation({...current,objects:[]},2);assert.equal(removed.storyboarderAnimation.tracks.length,0);
 const old=project();delete old.objects[0].characterRig.storyboarder;const sample={objects:old.objects,cameras:[]};assert.equal(sampleNativeProject(old,1,sample),sample);
});
test('原生动作AI事务保留其他数据，越界、未知骨骼和重复时间整批回滚',()=>{
 const p=project(),draft=createDraft(p,{scope:'selected',selectedIds:['actor']}),frames=[{time:0,pose:{skeleton:{}}},{time:2,pose:{skeleton:{LeftForeArm:{rotation:{x:0,y:0,z:1}}}}}];
 draft.edit([{section:'nativeAnimation',id:'actor',op:'upsert',value:frames}]);const before=draft.result();assert.equal(before.storyboarderAnimation.tracks.length,1);assert.deepEqual(before.objects[0].characterRig.controls,{});assert.equal(p.storyboarderAnimation,undefined);
 for(const invalid of [[...frames,{time:3,pose:{skeleton:{}}}],[frames[0],{...frames[1],time:0}],[frames[0],{time:1,pose:{skeleton:{ImaginaryBone:bone(1)}}}]]){
  assert.throws(()=>draft.edit([{section:'object',id:'actor',path:['name'],op:'replace',value:'不能落盘'},{section:'nativeAnimation',id:'actor',op:'upsert',value:invalid}]));assert.deepEqual(draft.result(),before);
 }
 const noBase=project();delete noBase.objects[0].characterRig.storyboarder;
 const seeded=createDraft(noBase,{scope:'selected',selectedIds:['actor'],nativeCharacters:[{id:'actor',storyboarder:pose(0)}]});seeded.edit([{section:'nativeAnimation',id:'actor',op:'upsert',value:frames}]);validateProject(seeded.result());
 const locked=project();locked.objects[0].locked=true;assert.throws(()=>createDraft(locked,{scope:'selected',selectedIds:['actor']}).edit([{section:'nativeAnimation',id:'actor',op:'upsert',value:frames}]),/锁定/);
});
test('step保持前帧，根位置线性采样，非法插值被拒绝',()=>{
 const base=pose(0),frames=[{time:0,pose:{skeleton:{},position:[0,0,0]},interpolation:'step'},{time:2,pose:{skeleton:{},position:[2,1,0]}}];
 assert.deepEqual(sampleNativePose(base,frames,1).position,[0,0,0]);frames[0].interpolation='linear';assert.deepEqual(sampleNativePose(base,frames,1).position,[1,0.5,0]);
 const p=project();p.storyboarderAnimation={version:1,tracks:[{targetId:'actor',keyframes:[{...frames[0],interpolation:'invalid'},frames[1]]}]};assert.throws(()=>validateNativeAnimation(p),/插值/);
});
test('复制人物动作轨道按ID重新绑定，编辑副本不改变原帧',()=>{
 const current=recordNativeFrame(project(),'actor',0,pose(0)),result=copyNativeTracks(current,new Map([['actor','actor2']]));assert.deepEqual(result.storyboarderAnimation.tracks.map(t=>t.targetId),['actor','actor2']);result.storyboarderAnimation.tracks[1].keyframes[0].pose.skeleton.Head={rotation:{x:1,y:0,z:0}};assert.equal(current.storyboarderAnimation.tracks[0].keyframes[0].pose.skeleton.Head,undefined);
});
