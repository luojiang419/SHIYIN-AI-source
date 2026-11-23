import {test} from 'node:test';
import assert from 'node:assert/strict';
import {catalog,freshProject,template,templates,validate,transaction,object,sampleActor,sampleShot,clone,sceneSnapshot} from '../src/ai-set/core.mjs';
import {runAgent} from '../src/ai-set/agent.mjs';
test('全部程序化模板合法，随机布局可由seed恢复',()=>{for(const key of Object.keys(templates)){const a=template(key,17),b=template(key,17);validate(a);assert.deepEqual(a.objects.map(o=>[o.kind,o.position,o.params]),b.objects.map(o=>[o.kind,o.position,o.params]));}});
test('批次任意操作失败，不泄露前序编辑；锁定对象和无效坐标被拒绝',()=>{const p=template('coast'),stamp=JSON.stringify(p),id=p.objects[0].id;assert.throws(()=>transaction(p,[{type:'update',id,changes:{name:'更名'}},{type:'update',id:'missing',changes:{name:'错误'}}]));assert.equal(JSON.stringify(p),stamp);assert.throws(()=>transaction(p,[{type:'update',id,changes:{position:[NaN,0,0]}}]));const locked=clone(p);locked.objects[0].locked=true;assert.throws(()=>transaction(locked,[{type:'remove',id}]));});
test('动线按米每秒采样，循环在原路径上往返并转向',()=>{
  const o=object('person');o.motion={...o.motion,path:[[3,0,0],[3,0,4]],speed:1,start:1};
  assert.deepEqual(sampleActor(o,0).position,[0,0,0]);
  assert.deepEqual(sampleActor(o,3).position,[2,0,0]);
  assert.deepEqual(sampleActor(o,6).position,[3,0,2]);
  assert.equal(sampleActor(o,20).moving,false);
  o.motion.loop=true;
  assert.deepEqual([7.75,8,8.25,10,12,14.75,15,15.25,22].map(t=>sampleActor(o,t).position),[
    [3,0,3.75],[3,0,4],[3,0,3.75],[3,0,2],[3,0,0],[.25,0,0],[0,0,0],[.25,0,0],[3,0,4]
  ]);
  assert.deepEqual([6,10,14,16].map(t=>sampleActor(o,t).rotation),[0,-180,-90,90]);
  o.motion.end=11;
  assert.deepEqual(sampleActor(o,20),{position:[3,0,1],rotation:-180,moving:false});
});

test('全部构件与GLB统一动线，兼容无motion旧工程，拒绝无效非人物动线',()=>{
  for(const kind of Object.keys(catalog)){
    const p=freshProject(),o=object(kind);o.rotation=37;p.objects=[o];
    if(kind!=='person'){delete o.motion;validate(p);assert.equal(o.motion,undefined);assert.deepEqual(sampleActor(o,2).position,[0,0,0]);}
    const motion={path:[[3,0,0],[3,0,4]],speed:1,start:1,loop:false,pose:'stand'},next=transaction(p,[{type:'update',id:o.id,changes:{motion}}]);
    assert.deepEqual(sampleActor(next.objects[0],3).position,[2,0,0],kind);assert.deepEqual(sampleActor(next.objects[0],8).position,[3,0,4],kind);assert.equal(sampleActor(next.objects[0],8).moving,false);
    if(kind!=='person')assert.equal(sampleActor(next.objects[0],3).rotation,37);
    next.objects[0].motion.loop=true;assert.deepEqual(sampleActor(next.objects[0],10).position,[3,0,2],kind);
    if(kind!=='person')assert.equal(sampleActor(next.objects[0],10).rotation,37,kind);
    assert.throws(()=>transaction(p,[{type:'update',id:o.id,changes:{motion:{...motion,speed:0}}}]));
    assert.throws(()=>transaction(p,[{type:'update',id:o.id,changes:{motion:{...motion,path:[[NaN,0,0]]}}}]));
    assert.throws(()=>transaction(p,[{type:'update',id:o.id,changes:{motion:{...motion,loop:'yes'}}}]));
  }
  const a=object('car'),b=object('car');a.motion.path.push([1,0,0]);assert.equal(b.motion.path.length,0);
});
test('顺序剪辑与角色跟拍，删除角色安全清除跟拍引用',()=>{const p=freshProject(),o=object('person');o.motion.path=[[10,0,0]];p.objects.push(o);const view={position:[0,2,5],target:[0,1,0],fov:45};p.shots=[{id:'a',name:'跟拍',duration:3,from:view,to:clone(view),follow:o.id},{id:'b',name:'固定',duration:3,from:{...view,position:[30,2,5]},to:{...view,position:[36,2,5]}}];validate(p);assert.equal(sampleShot(p,1).view.position[0],1.2);assert.equal(sampleShot(p,3).shot.id,'b');assert.equal(sampleShot(p,4.5).view.position[0],33);assert.equal(transaction(p,[{type:'remove',id:o.id}]).shots[0].follow,'');});
test('场次快照不嵌套历史，工程校验阻止原型与过大输入',()=>{const p=template('interior');p.scenes.push({id:'scene1',name:'室内',snapshot:sceneSnapshot(p)});validate(p);assert.equal(p.scenes[0].snapshot.scenes,undefined);const bad=JSON.parse(JSON.stringify(p));bad.objects[0].params=JSON.parse('{"__proto__":{}}');assert.throws(()=>validate(bad));const nested=clone(p);nested.scenes[0].snapshot.scenes=clone(p.scenes);assert.throws(()=>validate(nested),/嵌套场次/);assert.throws(()=>validate({...p,objects:Array(601).fill(p.objects[0])}));});
test('AI工具只编辑草稿，错误反馈后可恢复，完成才返回结果',async()=>{const p=freshProject(),stamp=JSON.stringify(p),calls=[{tool:'read',arguments:{}},{tool:'edit',arguments:{operations:[{type:'add',kind:'person',id:'actor1',position:[0,0,0]}]}},{tool:'edit',arguments:{operations:[{type:'update',id:'actor1',changes:{motion:{path:[[3,0,0]],speed:1,start:0,loop:false,pose:'walk'}}}]}},{tool:'finish',arguments:{summary:'角色向右行走'}}];let round=0;const result=await runAgent({project:p,instruction:'放入一个角色走向右侧',request:async body=>{assert.ok(body.system_prompt);assert.equal(typeof body.message,'string');return {text:JSON.stringify(calls[round++])};}});assert.equal(result.project.objects.length,1);assert.equal(result.project.objects[0].motion.path.length,1);assert.equal(JSON.stringify(p),stamp);});
test('取消AI与连续错误均不改变原工程',async()=>{const p=template('courtyard'),stamp=JSON.stringify(p);await assert.rejects(runAgent({project:p,instruction:'改镜头',request:async()=>({text:'{"tool":"unknown"}'})}),/连续3次/);const controller=new AbortController();controller.abort();await assert.rejects(runAgent({project:p,instruction:'改镜头',request:async()=>{},signal:controller.signal}));assert.equal(JSON.stringify(p),stamp);});

test('名称显示及显式颜色可保存，兼容旧工程并拒绝非法开关',()=>{
  const p=freshProject(),o=object('person');delete o.showName;delete o.colorOverride;p.objects=[o];validate(p);
  const next=transaction(p,[{type:'update',id:o.id,changes:{showName:true,color:'#1256ab'}}]);assert.equal(next.objects[0].showName,true);assert.equal(next.objects[0].colorOverride,true);assert.equal(p.objects[0].colorOverride,undefined);
  for(const flag of ['showName','colorOverride'])assert.throws(()=>transaction(p,[{type:'update',id:o.id,changes:{[flag]:'true'}}]));
});
