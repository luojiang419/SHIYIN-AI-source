const test=require('node:test');
const assert=require('node:assert/strict');
const {build}=require('./planner.js');
function sample(){return {targets:Array.from({length:5},(_,i)=>({id:'p'+i,url:'/p'+i,name:'人物'+i})),shared:[{id:'b',url:'/boots',name:'靴子'},{id:'t',url:'/top',name:'上衣'},{id:'s',url:'/skirt',name:'裙子'}],config:{roles:{b:'boots',t:'top',s:'bottom'},overrides:{p4:{excluded:['b'],framing:'close'}}}};}
test('5个目标与3件参考展开5项，局部项剔除鞋靴并重编附件',()=>{
 const result=build(sample());assert.equal(result.valid,true);assert.equal(result.tasks.length,5);
 assert.deepEqual(result.tasks.map(t=>t.reference_images.length),[4,4,4,4,3]);
 assert.deepEqual(result.tasks[0].reference_images.map(r=>r.url),['/p0','/top','/skirt','/boots']);
 assert.ok(!result.tasks[4].prompt.includes('鞋靴'));assert.ok(!result.tasks[4].prompt.includes('图4'));
 assert.ok(result.tasks[4].prompt.includes('图3'));assert.ok(result.tasks[4].prompt.includes('局部近景'));
});
test('例外按稳定目标ID绑定，目标重排不漂移',()=>{const input=sample();input.targets.reverse();const p=build(input);assert.equal(p.tasks[0].target.id,'p4');assert.equal(p.tasks[0].reference_images.length,3);});
test('新计划读取最新引用URL，旧计划保持提交快照',()=>{const input=sample(),before=build(input);input.shared[1].url='/new-top';const after=build(input);assert.equal(before.tasks[0].reference_images[1].url,'/top');assert.equal(after.tasks[0].reference_images[1].url,'/new-top');});
test('空目标、空参考与全局停用阻止提交',()=>{let i=sample();i.targets=[];assert.equal(build(i).valid,false);i=sample();i.shared=[];assert.equal(build(i).valid,false);i=sample();i.config.disabled=['t','s','b'];assert.equal(build(i).valid,false);});
test('重复上衣角色拦截，其他参考允许多个',()=>{let i=sample();i.config.roles.s='top';assert.equal(build(i).valid,false);i.config.roles.s='reference';i.config.roles.t='reference';assert.equal(build(i).valid,true);});
test('单项目全部参考排除时报错，不静默创建空任务',()=>{const i=sample();i.config.overrides.p0={excluded:['t','s','b']};assert.equal(build(i).valid,false);assert.ok(build(i).errors.some(e=>e.includes('没有可用')));});
test('最终实际附件超限拦截',()=>{const i=sample();i.maxReferences=3;assert.equal(build(i).valid,false);});
test('目标图片混入参考会阻止提交',()=>{const i=sample();i.shared[0].url='/p0';assert.equal(build(i).valid,false);});
test('过期或额外@引用不能重新附加被排除的素材',()=>{const i=sample();i.config.instruction='使用⟦ref:boots⟧';assert.equal(build(i).valid,false);});
test('目标不重复计数，输入对象不被计划器改写',()=>{const i=sample();i.targets.push({...i.targets[0]});const original=JSON.stringify(i);assert.equal(build(i).taskCount,5);assert.equal(JSON.stringify(i),original);});
test('单项补充要求只出现在对应项',()=>{const i=sample();i.config.overrides.p4.note='保留左侧白墙';const p=build(i);assert.ok(p.tasks[4].prompt.includes('保留左侧白墙'));assert.ok(!p.tasks[0].prompt.includes('保留左侧白墙'));});
test('未分类素材必须显式选择角色',()=>{const i=sample();delete i.config.roles.t;assert.equal(build(i).valid,false);i.config.roles.t='reference';assert.equal(build(i).valid,true);});
test('逐项补充也不能追加隐藏的引用附件',()=>{const i=sample();i.config.overrides.p4.note='引用⟦ref:boots⟧';assert.equal(build(i).valid,false);});
test('浏览器临时blob参考阻止提交',()=>{const i=sample();i.targets[0].url='blob:temporary-image';assert.equal(build(i).valid,false);});
