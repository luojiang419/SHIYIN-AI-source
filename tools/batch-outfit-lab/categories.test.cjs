const test=require('node:test');
const assert=require('node:assert/strict');
const {build}=require('../../static/js/canvas-batch-outfit-planner.js');
const refs=(kind,n)=>Array.from({length:n},(_,i)=>({id:kind+i,url:`/${kind}${i}.jpg`,name:kind+i}));
function sample(){return {groups:{target:refs('person',2),top:refs('top',2),bottom:refs('bottom',3),pose:refs('pose',1),background:refs('bg',1),shared:refs('shared',2)},config:{schema:'categories-v2',inputs:{},preserve:{identity:true,pose:true,scene:true,frame:true},overrides:{},taskOverrides:{}}};}
test('2目标×2上装×3下装=12项，动作背景共享不倍增',()=>{
 const p=build(sample());assert.equal(p.valid,true);assert.equal(p.taskCount,12);
 assert.equal(new Set(p.tasks.map(t=>t.id)).size,12);
 assert.deepEqual(p.tasks[0].reference_roles,['目标人物','参考动作','背景参考','上装','下装','共享参考','共享参考']);
 assert.deepEqual(p.tasks.map(t=>t.target.id),[...Array(6).fill('person0'),...Array(6).fill('person1')]);
});
test('参考图号与无冲突动作背景约束一致',()=>{
 const t=build(sample()).tasks[0];assert.match(t.prompt,/图2只作为动作参考/);assert.match(t.prompt,/替换为图3的环境/);
 assert.match(t.prompt,/图4中的上装/);assert.match(t.prompt,/图5中的下装/);
 assert.doesNotMatch(t.prompt,/保留图1原背景|保留图1原有身体姿态/);
});
test('参考背景强制替换原场景，所有人物搭配按场景重新打光',()=>{
 for(const scene of [true,false]){
  const i=sample();i.config.preserve.scene=scene;
  const p=build(i);assert.equal(p.valid,true);assert.equal(p.taskCount,12);
  for(const t of p.tasks){
   assert.match(t.prompt,/图3是本项唯一的背景与环境光依据/);
   assert.match(t.prompt,/彻底移除原背景、原场景道具及其残留/);
   assert.match(t.prompt,/光源方向、色温、强度、光比与软硬程度/);
   assert.match(t.prompt,/面部、头发、皮肤和每件衣物/);
   assert.match(t.prompt,/不沿用图1或衣物参考图的原始打光/);
   assert.match(t.prompt,/接触阴影及投影/);assert.match(t.prompt,/清除旧背景溢色/);
   assert.match(t.prompt,/禁止抠图粘贴/);assert.match(t.prompt,/不锁定原图打光/);
   assert.doesNotMatch(t.prompt,/保留图1原背景、光线/);
  }
 }
});
test('补充保留要求不覆盖背景替换，关闭身份锁定仍按背景打光',()=>{
 const i=sample();i.config.preserve.identity=false;i.config.instruction='保留原图';
 const id=build(i).tasks[0].id;i.config.taskOverrides[id]={note:'保留原背景和光线'};
 const p=build(i),t=p.tasks[0];assert.equal(p.valid,true);
 assert.match(t.prompt,/本项补充要求：保留原背景和光线/);
 assert.ok(t.prompt.endsWith('人物身份与衣物特征的保留不等于保留原图光照。'));
 assert.match(t.prompt,/均不得恢复图1背景或原始打光/);
 assert.doesNotMatch(t.prompt,/保留图1人物的身份/);
 assert.match(t.prompt,/重新计算面部、头发、皮肤和每件衣物/);
});
test('动作停用后重编背景光源图号，局部近景不强行补全落地',()=>{
 const i=sample();i.config.inputs.pose={enabled:false};
 const id=build(i).tasks[0].id;i.config.taskOverrides[id]={framing:'close'};
 const t=build(i).tasks[0];assert.match(t.prompt,/图2是本项唯一的背景与环境光依据/);
 assert.match(t.prompt,/真实位于图2场景/);assert.doesNotMatch(t.prompt,/图3场景|图3是本项唯一/);
 assert.match(t.prompt,/不为落地补出画外身体/);assert.match(t.prompt,/本项为局部近景/);
});
test('未使用背景时不添加背景替换或重打光约束，保留原场景开关仍有效',()=>{
 for(const mode of ['absent','disabled','excluded'])for(const scene of [true,false]){
  const i=sample();i.config.preserve.scene=scene;
  if(mode==='absent')i.groups.background=[];
  if(mode==='disabled')i.config.inputs.background={enabled:false};
  if(mode==='excluded')i.config.taskOverrides[build(i).tasks[0].id]={excluded:['bg0']};
  const t=build(i).tasks[0];assert.doesNotMatch(t.prompt,/唯一的背景与环境光依据|最终背景约束|不锁定原图打光|禁止抠图粘贴/);
  assert.equal(t.prompt.includes('保留图1原背景、光线'),scene);
 }
});
test('参考背景自动决定景别与人物尺度，覆盖原构图保留且不受动作参考影响',()=>{
 for(const pose of [true,false])for(const frame of [true,false]){
  const i=sample();i.config.preserve.frame=frame;i.config.inputs.pose={enabled:pose};
  i.config.overrides.person0={framing:'original'};
  const p=build(i);assert.equal(p.valid,true);assert.equal(p.taskCount,12);
  for(const t of p.tasks){
   assert.equal(t.framing,'scene-auto');
   assert.match(t.prompt,/先确定人物能真实站立或活动的位置和距离，再决定景别/);
   assert.match(t.prompt,/以同一景深位置的门窗、家具和地面透视校准/);
   assert.match(t.prompt,/自动选用环境全景、中远景或中景/);
   assert.match(t.prompt,/允许缩小人物画面占比/);
   assert.match(t.prompt,/允许根据景别对参考背景等比例缩放、裁切/);
   assert.match(t.prompt,/不要求展示完整建筑/);
   assert.doesNotMatch(t.prompt,/保留原人物大小、景别和裁切边界|在原人物景别基础上适配新动作/);
  }
 }
});
test('背景单项排除和端口停用后恢复原构图策略，不把自动景别带入无背景任务',()=>{
 const i=sample();i.config.inputs.pose={enabled:false};
 const first=build(i).tasks[0];i.config.taskOverrides[first.id]={excluded:['bg0']};
 let p=build(i);assert.equal(p.tasks[0].framing,'original');assert.equal(p.tasks[1].framing,'scene-auto');
 assert.match(p.tasks[0].prompt,/保留原人物大小、景别和裁切边界/);
 assert.doesNotMatch(p.tasks[0].prompt,/自动景别：|同一景深位置/);
 i.config.inputs.background={enabled:false};p=build(i);
 assert.ok(p.tasks.every(t=>t.framing==='original'&&!t.prompt.includes('自动景别：')));
});
test('显式局部近景匹配背景区域尺度，自动景别不补全未知身体',()=>{
 const i=sample(),first=build(i).tasks[0];i.config.taskOverrides[first.id]={framing:'close'};
 const p=build(i);assert.equal(p.tasks[0].framing,'close');
 assert.match(p.tasks[0].prompt,/自动选择与该局部视角相符的背景区域和拍摄距离/);
 assert.doesNotMatch(p.tasks[0].prompt,/自动景别：|允许缩小人物画面占比/);
 assert.match(p.tasks[1].prompt,/半身或局部素材仅使用已有可见身体/);
});
test('停用动作后背景重编为图2；停用背景恢复保留',()=>{
 const i=sample();i.config.inputs.pose={enabled:false};let p=build(i);assert.match(p.tasks[0].prompt,/替换为图2的环境/);
 assert.match(p.tasks[0].prompt,/保留图1原有身体姿态/);assert.equal(p.taskCount,12);
 i.config.inputs.background={enabled:false};p=build(i);assert.match(p.tasks[0].prompt,/保留图1原背景/);
 assert.equal(p.tasks[0].reference_images.length,5);
});
test('开关和单图停用减少组合但保留输入',()=>{
 const i=sample();i.config.inputs.top={disabled:['top0']};assert.equal(build(i).taskCount,6);
 i.config.inputs.bottom={enabled:false};assert.equal(build(i).taskCount,2);assert.equal(i.groups.bottom.length,3);
});
test('动作背景限单张，跨角色重复图片拒绝',()=>{
 let i=sample();i.groups.pose=refs('pose',2);assert.equal(build(i).valid,false);
 i=sample();i.groups.background[0].url=i.groups.target[0].url;assert.equal(build(i).valid,false);
 i=sample();i.groups.top[0].url=i.groups.pose[0].url;assert.equal(build(i).valid,false);
});
test('附件超限、空衣物、空目标及临时blob阻止提交',()=>{
 let i=sample();i.maxReferences=6;assert.equal(build(i).valid,false);
 i=sample();i.groups.top=[];i.groups.bottom=[];assert.equal(build(i).valid,false);
 i=sample();i.groups.target=[];assert.equal(build(i).valid,false);
 i=sample();i.groups.top[0].url='blob:uploading';assert.equal(build(i).valid,false);
});
test('组合限制在展开前阻止大量任务',()=>{const i=sample();i.groups.top=refs('top',20);i.groups.bottom=refs('bottom',20);const p=build(i);assert.equal(p.valid,false);assert.ok(p.tasks.length<=100);assert.ok(p.errors.some(e=>e.includes('100')));});
test('单项例外只作用于同一人物的一套搭配',()=>{
 const i=sample(),first=build(i).tasks[0];i.config.taskOverrides[first.id]={excluded:['bg0'],note:'仅此搭配',framing:'close'};
 const p=build(i);assert.equal(p.taskCount,12);assert.doesNotMatch(p.tasks[0].prompt,/替换为图3的环境/);
 assert.match(p.tasks[0].prompt,/保留图1原背景/);assert.match(p.tasks[0].prompt,/仅此搭配/);
 assert.doesNotMatch(p.tasks[1].prompt,/仅此搭配/);assert.match(p.tasks[1].prompt,/替换为图3的环境/);
});
test('重排目标和候选不改变任务身份，构建不修改输入',()=>{
 const i=sample(),before=JSON.stringify(i),p=build(i);assert.equal(JSON.stringify(i),before);
 i.groups.target.reverse();i.groups.top.reverse();assert.deepEqual(build(i).tasks.map(t=>t.id).sort(),p.tasks.map(t=>t.id).sort());
});
test('目标级旧例外兼容，禁止隐藏@引用',()=>{
 const i=sample();i.config.overrides.person0={excluded:['top0']};assert.equal(build(i).taskCount,9);
 i.config.instruction='⟦ref:hidden⟧';assert.equal(build(i).valid,false);
});
