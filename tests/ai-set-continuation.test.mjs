import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname,resolve,sep} from 'node:path';
import {chromium} from 'playwright';
import {freshProject,object,sampleShot} from '../src/ai-set/core.mjs';
import {readScene} from '../src/ai-set/agent-context.mjs';
import {storyEnd,storyObjectState} from '../src/ai-set/action-timeline.mjs';
import {continuationPolicy,storyTransaction} from '../src/ai-set/story-continuation.mjs';

const web=resolve(process.env.AI_SET_WEB_ROOT||resolve(import.meta.dirname,'../static'));
const request='进入家中后来到书桌休息';
const replacement='进门来到书桌休息改为进门后来到沙发躺着';
const view={position:[7,4,8],target:[0,1,0],fov:45};

function openingScene(){
  const project=freshProject();project.duration=6;
  const actor={...object('person',[0,0,5]),id:'actor-a',name:'A'};
  actor.motion={...actor.motion,start:1,path:[[0,0,2],[0,0,-1]],speed:1.2};
  const door={...object('custom',[0,0,1]),id:'front-door',name:'门',shape:{type:'box',size:[1,2,.1],position:[.5,1,0]}};
  door.keyframes=[{time:0,value:{rotation:0}},{time:1,value:{rotation:0}},{time:3,value:{rotation:90}}];
  project.objects=[actor,door,{...object('table',[3,0,-2.5]),id:'desk',name:'书桌'},{...object('chair',[3,0,-1]),id:'desk-chair',name:'书桌旁的椅子'}];
  project.events=[{id:'door-open',name:'A 开门',actorId:actor.id,action:'look',target:door.position,time:1,duration:2}];
  project.script=[{time:4,duration:1,who:'A',text:'到家了。'}];
  project.shots=[{id:'entry-shot',name:'开门进屋',duration:6,from:view,to:view,follow:actor.id}];
  return project;
}

const walk={type:'append-action',id:'actor-a',duration:3,name:'从玄关走到书桌',pose:'walk',
  keyframes:[{time:1.5,value:{position:[1.5,0,-1],rotation:90}},{time:3,value:{position:[3,0,-1],rotation:180}}]};
const rest={type:'append-action',id:'actor-a',duration:2,name:'坐在椅子上休息',pose:'sit'};
const deskShot={id:'desk-shot',name:'书桌休息',duration:6,from:view,to:view};

test('续稿保留开门、进屋、事件、对白和机位，并从原结尾自动扩时',()=>{
  const base=openingScene(),story=continuationPolicy(base,request);
  assert.deepEqual([story.mode,story.start],['append',6]);
  assert.ok(Math.abs(readScene(base,{ids:['actor-a'],at:'end'}).objects[0].position[2]+1)<1e-6);
  const next=storyTransaction(base,[walk,rest,{type:'shot',shot:deskShot},
    {type:'script',lines:[...base.script,{time:10.2,duration:1.3,who:'A',text:'歇一会儿。'}]}],story);
  const actor=next.objects[0],sample=time=>storyObjectState(next,actor,time);
  assert.equal(next.duration,12);
  assert.equal(next.shots[1].start,6);
  assert.deepEqual(actor.actionClips.map(c=>[c.start,c.end,c.pose]),[[6,9,'walk'],[9,11,'sit']]);
  assert.deepEqual(actor.motion,base.objects[0].motion);
  assert.deepEqual(next.objects[1],base.objects[1]);
  assert.deepEqual(next.events,base.events);
  assert.deepEqual(next.script[0],base.script[0]);
  assert.deepEqual(next.shots[0],base.shots[0]);
  for(const time of [0,1,3,5.99]){
    assert.deepEqual(sample(time),storyObjectState(base,base.objects[0],time));
    assert.deepEqual(sampleShot(next,time),sampleShot(base,time));
  }
  assert.ok(Math.abs(sample(6).position[2]+1)<1e-6);
  assert.deepEqual(sample(7.5).position,[1.5,0,-1]);
  assert.deepEqual(sampleShot(next,7.5,'entry-shot').view.target,[1.5,1.1,-1]);
  assert.deepEqual(sample(11).position,[3,0,-1]);
  assert.equal(sample(11).pose,'sit');
  const more=storyTransaction(next,[{...rest,name:'抬头',keyframes:[{time:1,value:{pose:{head:[-.3,0,0]}}}]}],continuationPolicy(next,'接下来抬头'));
  assert.equal(more.duration,14);
  assert.deepEqual(more.objects[0].actionClips.slice(0,2),actor.actionClips);
});

test('没有后续镜头时用事件和对白结束时间扩时，续写拒绝覆盖和重叠',()=>{
  const base=openingScene(),story=continuationPolicy(base,'接着走。不要覆盖前面');
  assert.equal(story.mode,'append');
  assert.throws(()=>storyTransaction(base,[{type:'update',id:'actor-a',changes:{position:[3,0,-1],motion:{...base.objects[0].motion,path:[]}}}],story),/保留.*原动线/);
  assert.throws(()=>storyTransaction(base,[{type:'events',events:[]}],story),/已有事件/);
  assert.throws(()=>storyTransaction(base,[{type:'shot',shot:{...base.shots[0],duration:2}}],story),/已有镜头/);
  assert.throws(()=>storyTransaction(base,[{...walk,start:5}],story),/从 6.00/);
  assert.throws(()=>storyTransaction(base,[walk,{...rest,start:8}],story),/重叠/);
  assert.throws(()=>storyTransaction(base,[{type:'update',id:'actor-a',changes:{actionClips:[]}}],story),/实际上一段画面/);
  assert.equal(continuationPolicy(base,'重排第一段动作').mode,'edit');
  const next=storyTransaction(base,[{type:'events',events:[...base.events,{id:'rest',name:'休息恢复',time:7,duration:8,action:'idle'}]},
    {type:'script',lines:[...base.script,{time:12,duration:5,who:'A',text:'我已经休息好了。'}]}],story);
  assert.equal(next.duration,17);
  assert.equal(storyEnd(next),17);
});

test('旧工程仅有事件走位时，续写从事件结束位置接上',()=>{
  const base=freshProject(),actor={...object('person'),id:'actor-a'};
  base.objects=[actor];
  base.events=[{id:'walk-in',name:'走进屋',actorId:actor.id,action:'walk',target:[3,0,0],time:0,duration:3}];
  const next=storyTransaction(base,[rest],continuationPolicy(base,'走进屋后坐下休息'));
  assert.equal(next.objects[0].actionClips[0].start,3);
  assert.deepEqual(storyObjectState(next,next.objects[0],3).position,[3,0,0]);
  assert.deepEqual(storyObjectState(next,next.objects[0],2),storyObjectState(base,actor,2));
  assert.equal(next.duration,base.duration);
});

test('按秒替换中段，只在指定范围内变化，到边界恢复原走位和后续动作',()=>{
  const base=openingScene();
  const project=storyTransaction(base,[walk,rest],continuationPolicy(base,request));
  const policy=continuationPolicy(project,'把 7 到 8.5 秒的走位改成挥手');
  assert.deepEqual(policy.window,{start:7,end:8.5});
  assert.throws(()=>storyTransaction(project,[{type:'replace-action-range',id:'actor-a',start:6,end:8.5,segments:[rest]}],policy),/指定的时间范围/);
  const revised=storyTransaction(project,[{type:'replace-action-range',id:'actor-a',segments:[{name:'挥手',duration:.8,pose:'wave'}]}],policy);
  const before=project.objects[0],after=revised.objects[0];
  assert.equal(revised.duration,project.duration);
  assert.equal(after.actionEdits[0].resume,true);
  assert.deepEqual(after.actionClips,before.actionClips);
  assert.equal(storyObjectState(revised,after,7.5).pose,'wave');
  assert.ok(Math.abs(storyObjectState(revised,after,8.499999).position[0]-storyObjectState(project,before,8.5).position[0])<1e-5);
  for(const time of [0,5.8,6.9,8.5,9.3,11])assert.deepEqual(storyObjectState(revised,after,time),storyObjectState(project,before,time));
});

test('语义替换自动摆沙发及避障，支持已有沙发、指定位置和途经点',()=>{
  const base=openingScene();
  base.objects.push(object('floor',[0,0,0],{width:12,depth:10}));
  const project=storyTransaction(base,[walk,rest],continuationPolicy(base,request));
  const policy=continuationPolicy(project,replacement);
  assert.equal(policy.mode,'range');
  const operation={type:'plan-sofa-rest',id:'actor-a',start:6,end:11};
  const changed=storyTransaction(project,[operation],policy),actor=changed.objects[0];
  const sofa=changed.objects.find(o=>o.kind==='sofa');
  assert.ok(sofa&&Math.abs(sofa.position[0])<6&&Math.abs(sofa.position[2])<5);
  assert.equal(actor.actionEdits[0].start,6);
  assert.equal(storyObjectState(changed,actor,changed.duration).rotationZ,90);
  assert.deepEqual(storyObjectState(changed,actor,4),storyObjectState(project,project.objects[0],4));
  assert.deepEqual(changed.events,project.events);
  const via=[-1,0,-2],placed=[-3,0,-4];
  const specified=storyTransaction(project,[{...operation,position:placed,rotation:0,waypoints:[via]}],policy);
  assert.deepEqual(specified.objects.find(o=>o.kind==='sofa').position,placed);
  assert.ok(specified.objects[0].actionEdits[0].clips[0].keys.some(k=>JSON.stringify(k.value.position)===JSON.stringify(via)));
  const reused=storyTransaction(specified,[{...operation,end:specified.duration,sofaId:specified.objects.at(-1).id}],policy);
  assert.equal(reused.objects.filter(o=>o.kind==='sofa').length,1);
  assert.throws(()=>storyTransaction(project,[{...operation,position:[30,0,30]}],policy),/没有无碰撞/);
});

test('已有片场可重排时间、插入动作、删除镜头并准确裁掉尾部',()=>{
  const base=openingScene(),actor=base.objects[0];
  actor.keyframes=[{time:0,value:{rotationX:0}},{time:6,value:{rotationX:60},interpolation:'linear'}];
  base.shots[0].keys=[
    {time:0,value:view,interpolation:'smooth'},
    {time:6,value:{...view,fov:60},interpolation:'linear'}
  ];
  const scheduled=storyTransaction(base,[walk,rest,{type:'shot',shot:deskShot}],continuationPolicy(base,request));
  const instruction='第二个镜头挪到第8秒，缩到3秒，删掉坐下的动作，第5秒插入挥手，提前第一句对白，拉长开门事件';
  const policy=continuationPolicy(scheduled,instruction);
  assert.equal(policy.mode,'edit');
  const edited=storyTransaction(scheduled,[
    {type:'edit-shot',id:'desk-shot',changes:{start:8,duration:3}},
    {type:'remove-action',id:actor.id,index:1},
    {type:'insert-action',id:actor.id,name:'挥手',start:5,duration:1,pose:'wave'},
    {type:'timed-entry',section:'script',index:0,changes:{time:3.5,duration:3}},
    {type:'timed-entry',section:'events',id:'door-open',changes:{duration:4}}
  ],policy);
  assert.equal(edited.shots[1].start,8);
  assert.equal(edited.shots[1].duration,3);
  assert.deepEqual(edited.objects[0].actionClips.map(c=>[c.start,c.end,c.pose]),[[5,6,'wave'],[6,9,'walk']]);
  assert.equal(edited.script[0].time,3.5);
  assert.equal(edited.events[0].duration,4);
  assert.equal(scheduled.shots[1].start,6);
  assert.throws(()=>storyTransaction(edited,[
    {type:'remove-shot',id:'entry-shot'},
    {type:'insert-action',id:actor.id,start:6,duration:1,pose:'wave'}
  ],policy),/重叠/);
  assert.equal(edited.shots.length,2);
  const cut=storyTransaction(edited,[{type:'duration',value:4}],policy);
  assert.equal(cut.duration,4);
  assert.deepEqual(cut.shots.map(s=>[s.id,s.duration,s.keys.at(-1).time]),[['entry-shot',4,4]]);
  assert.equal(cut.objects[0].keyframes.at(-1).time,4);
  assert.equal(cut.objects[0].actionClips.length,0);
  assert.equal(cut.objects[0].motion.end,4);
  assert.equal(cut.events[0].duration,3);
  assert.equal(cut.script[0].duration,.5);
  for(const time of [0,1.25,3,4]){
    assert.ok(Math.abs(sampleShot(edited,time).view.fov-sampleShot(cut,time).view.fov)<1e-10);
    assert.ok(Math.abs(storyObjectState(edited,edited.objects[0],time).rotationX-storyObjectState(cut,cut.objects[0],time).rotationX)<1e-10);
  }
  const extended=storyTransaction(cut,[{type:'duration',value:10}],policy);
  assert.deepEqual(storyObjectState(extended,extended.objects[0],8).position,storyObjectState(cut,cut.objects[0],4).position);
});

test('片场助手在真实 WebGL 中续写、局部替换和重排，支持放弃、撤销与保存重开',{timeout:100000},async t=>{
  const base=openingScene(),calls=[];
  base.objects.push(object('floor',[0,0,0],{width:12,depth:10}));
  const code=`const walk=scene.appendAction('actor-a',${JSON.stringify(walk)});scene.appendAction('actor-a',${JSON.stringify(rest)});scene.shot(${JSON.stringify(deskShot)});scene.expect({type:'position',id:'actor-a',value:[3,0,-1],time:walk.end});`;
  const replies=[{tool:'read',arguments:{ids:['actor-a','front-door','desk','desk-chair'],at:'end'}},
    {tool:'program',arguments:{code:`scene.update('actor-a',{position:[3,0,-1],motion:{path:[],pose:'sit'}});`}},
    {tool:'program',arguments:{code}},{tool:'finish',arguments:{summary:'A 在进屋后走到书桌，坐下休息，等待应用。'}},
    {tool:'read',arguments:{ids:['actor-a'],fields:['actionClips']}},
    {tool:'program',arguments:{code:"scene.planSofaRest('actor-a',{start:6,end:11});"}},
    {tool:'finish',arguments:{summary:'保留进门段，替换为去沙发躺下休息。'}},
    ...Array.from({length:2},()=>[
      {tool:'read',arguments:{section:'settings'}},
      {tool:'program',arguments:{code:`scene.editTimeline({type:'remove-action-range',id:'actor-a',rangeIndex:0});
        scene.editTimeline({type:'remove-action',id:'actor-a',index:1});
        scene.editTimeline({type:'edit-action',id:'actor-a',index:0,changes:{start:3,duration:2,pose:'run'}});
        scene.editTimeline({type:'remove-shot',id:'desk-shot'});
        scene.editTimeline({type:'duration',value:5});
        scene.environment({weather:'rain',hour:19});
        scene.project.settings={resolution:'720x1280',burnSubtitles:true,pathsVisible:false,monitorCollapsed:true,assistantChoice:{provider:'fixture',model:'fixture-next'}};`}},
      {tool:'finish',arguments:{summary:'动作与镜头已重新编排，雨天竖屏方案等待应用。'}}
    ]).flat()];
  const types={'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8','.wasm':'application/wasm','.json':'application/json'};
  const server=createServer(async(req,res)=>{try{
    const path=new URL(req.url,'http://localhost').pathname;
    if(path==='/api/canvas-llm'){
      let body='';for await(const chunk of req)body+=chunk;
      calls.push(JSON.parse(body));res.setHeader('Content-Type','application/json');res.end(JSON.stringify({text:JSON.stringify(replies[calls.length-1])}));return;
    }
    if(path.startsWith('/api/')){
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify(path.includes('providers')?{providers:[{id:'fixture',name:'测试助手',enabled:true,chat_models:['fixture-model','fixture-next']}]}:{}));return;
    }
    const file=resolve(web,decodeURIComponent(path.replace(/^\/static\//,'')));
    assert.ok(path.startsWith('/static/')&&file.startsWith(web+sep));
    res.setHeader('Content-Type',types[extname(file)]||'application/octet-stream');res.end(await readFile(file));
  }catch(error){res.writeHead(500);res.end(error.message);}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();server.close();});
  const browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1600,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(project=>{if(!localStorage.getItem('shiyin.ai-set.standalone.v1'))localStorage.setItem('shiyin.ai-set.standalone.v1',JSON.stringify(project));},base);
  await page.goto(`http://127.0.0.1:${server.address().port}/static/ai-set/index.html`);
  await page.waitForFunction(()=>window.AISet?.programExecutor&&document.querySelector('#provider').value==='fixture');
  const rendered=async times=>page.evaluate(times=>times.map(time=>{
    const v=AISet.viewport;v.render(time);const a=v.meshes.get('actor-a'),door=v.meshes.get('front-door');
    return {position:a.position.toArray(),leg:a.userData.joints.leftLeg.rotation.x,door:door.rotation.y,camera:v.cameraSample(time).shot.id};
  }),times);
  const earlier=[0,2,4,5.9],before=await rendered(earlier);
  if(await page.locator('#ai-assistant-launcher').isVisible())await page.locator('#ai-assistant-launcher').click();
  await page.locator('#instruction').fill(request);
  await page.locator('[data-action="run-ai"]').click();
  await page.waitForFunction(()=>AISet.hasDraft&&!AISet.busy);
  assert.match(JSON.parse(calls[2].message).toolResult.error,/保留.*原动线/);
  assert.equal(await page.locator('#timeline').getAttribute('max'),'12');
  assert.equal(await page.locator('[data-action-clip]').count(),2);
  assert.deepEqual(await rendered(earlier),before);
  const [start,walked,arrived,sat]=await rendered([6,7.5,9,10]);
  assert.ok(Math.abs(start.position[2]+1)<1e-6);
  assert.deepEqual(walked.position,[1.5,0,-1]);
  assert.ok(arrived.position[1]>sat.position[1]);
  assert.deepEqual(sat.position,[3,-.35,-1]);
  assert.equal(sat.leg,-Math.PI/2);
  assert.equal(sat.camera,'desk-shot');
  await page.locator('[data-action="apply-draft"]').click();
  await page.waitForFunction(()=>document.querySelector('#saved').textContent==='已保存到本机');
  await page.reload();
  await page.waitForFunction(()=>window.AISet?.project.duration===12);
  assert.deepEqual(await rendered(earlier),before);
  assert.deepEqual((await rendered([10]))[0],sat);
  if(await page.locator('#ai-assistant-launcher').isVisible())await page.locator('#ai-assistant-launcher').click();
  await page.locator('#instruction').fill(replacement);
  await page.locator('[data-action="run-ai"]').click();
  await page.waitForFunction(()=>AISet.hasDraft&&!AISet.busy);
  assert.equal(JSON.parse(calls[4].message).story.mode,'range');
  assert.ok(await page.locator('[data-action-edit]').count()>=2);
  assert.deepEqual(await rendered(earlier),before);
  await page.locator('[data-action="apply-draft"]').click();
  await page.waitForFunction(()=>document.querySelector('#saved').textContent==='已保存到本机');
  await page.reload();
  await page.waitForFunction(()=>window.AISet?.project.objects[0].actionEdits?.length===1);
  const end=await page.evaluate(()=>{const v=AISet.viewport;v.render(AISet.project.duration);return {sofas:AISet.project.objects.filter(o=>o.kind==='sofa').length,roll:v.meshes.get('actor-a').rotation.z};});
  assert.deepEqual(end,{sofas:1,roll:Math.PI/2});
  const instruction='删掉书桌休息镜头，撤掉沙发替换和坐下，把走路改为第3秒开始跑2秒，片长缩成5秒，改成19点雨天，9:16带对白字幕，隐藏动线和监视器，助手模型换成fixture-next';
  async function requestEditing(){
    if(await page.locator('#ai-assistant-launcher').isVisible())await page.locator('#ai-assistant-launcher').click();
    await page.locator('#instruction').fill(instruction);
    await page.locator('[data-action="run-ai"]').click();
    await page.waitForFunction(()=>AISet.hasDraft&&!AISet.busy);
    assert.equal(await page.locator('#timeline').getAttribute('max'),'5');
    assert.deepEqual(await page.locator('#camera-shot option').evaluateAll(options=>options.map(o=>o.value)),['entry-shot']);
    assert.equal(await page.locator('#resolution').inputValue(),'1280x720');
    assert.equal(await page.locator('#model').inputValue(),'fixture-model');
  }
  await requestEditing();
  assert.equal(JSON.parse(calls[7].message).story.mode,'edit');
  assert.equal(JSON.parse(calls[8].message).toolResult.resolution,'1280x720');
  await page.locator('[data-action="discard-draft"]').click();
  assert.equal(await page.locator('#timeline').getAttribute('max'),'12');
  assert.equal(await page.locator('#camera-shot option').count(),2);
  await requestEditing();
  await page.locator('[data-action="apply-draft"]').click();
  const readApplied=()=>page.evaluate(()=>({
    duration:AISet.project.duration,
    actions:AISet.project.objects[0].actionClips.map(({start,end,pose})=>[start,end,pose]),
    shots:AISet.project.shots.map(({id,duration})=>[id,duration]),
    weather:AISet.project.environment.weather,
    resolution:document.querySelector('#resolution').value,
    subtitles:document.querySelector('#burn-subtitles').checked,
    paths:AISet.viewport.motionPaths.visible,
    monitor:document.querySelector('#ai-set-camera-monitor').hidden,
    model:document.querySelector('#model').value
  }));
  const edited={duration:5,actions:[[3,5,'run']],shots:[['entry-shot',5]],weather:'rain',resolution:'720x1280',subtitles:true,paths:false,monitor:true,model:'fixture-next'};
  assert.deepEqual(await readApplied(),edited);
  await page.locator('[data-action="undo"]').click();
  assert.equal(await page.locator('#timeline').getAttribute('max'),'12');
  assert.equal(await page.locator('#resolution').inputValue(),'1280x720');
  assert.equal(await page.locator('#model').inputValue(),'fixture-model');
  assert.equal(await page.locator('#ai-set-camera-monitor').isVisible(),true);
  await page.locator('[data-action="redo"]').click();
  await page.waitForFunction(()=>document.querySelector('#saved').textContent==='已保存到本机');
  await page.reload();
  await page.waitForFunction(()=>window.AISet?.project.duration===5&&document.querySelector('#model').value==='fixture-next');
  assert.deepEqual(await readApplied(),edited);
  assert.deepEqual(errors,[]);
});
