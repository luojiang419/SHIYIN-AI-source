const assert = require('node:assert/strict');
const {plan,schedule,compose,outsideChanged}=require('./core.js');

(async()=>{
  for(const [n,expected] of [[0,0],[1,1],[6,1],[7,2],[12,2],[13,3],[24,4]]) {
    const regions=Array.from({length:n},(_,i)=>({id:i+1,references:['ref']}));
    const groups=plan(regions);assert.equal(groups.length,expected);
    assert.deepEqual(groups.flatMap(g=>g.regions.map(r=>r.id)),regions.map(r=>r.id));
    for(const g of groups){assert.ok(g.references<=6);assert.ok(g.regions.length<=6);}
  }
  assert.deepEqual(plan([4,3,2,1].map((n,i)=>({id:i,references:Array(n)}))).map(g=>g.references),[4,6]);
  assert.throws(()=>plan([{id:1,references:Array(7)}]),/超过/);
  let active=0,peak=0;const done=[];
  await schedule([0,1,2,3],2,async n=>{active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,n===0?25:3));done.push(n);active--;});
  assert.equal(peak,2);assert.notDeepEqual(done,[0,1,2,3]);assert.equal(active,0);
  const controller=new AbortController(),started=[];
  await schedule([1,2,3,4],2,async n=>{started.push(n);controller.abort();},controller.signal);
  assert.deepEqual(started,[1]);
  const base=Uint8ClampedArray.from([20,40,60,255,30,50,70,255,40,60,80,255,50,70,90,255]);
  const make=(pixels,mask,opacity=100)=>({box:{x:0,y:0,w:2,h:2},pixels:Uint8ClampedArray.from(pixels),mask:Uint8ClampedArray.from(mask),opacity,visible:true,applied:true});
  const red=make([200,0,0,255,200,0,0,255,200,0,0,255,200,0,0,255],[255,0,128,0]);
  const blue=make([0,0,200,255,0,0,200,255,0,0,200,255,0,0,200,255],[255,0,0,0]);
  const merged=compose(base,2,2,[red,blue]);assert.deepEqual([...merged.slice(0,4)],[0,0,200,255]);
  assert.deepEqual([...compose(base,2,2,[blue,red]).slice(0,4)],[200,0,0,255]);
  assert.deepEqual([...merged.slice(4,8)],[30,50,70,255]);assert.equal(outsideChanged(base,merged,2,2,[red,blue]),0);
  const half=compose(base,2,2,[{...red,opacity:50}]);assert.deepEqual([...half.slice(0,4)],[110,20,30,255]);
  assert.deepEqual(compose(base,2,2,[{...red,visible:false}]),base);
  assert.deepEqual(compose(base,2,2,[{...red,applied:false}]),base);
  assert.deepEqual(compose(base,2,2,[{...red,opacity:0}]),base);
  for(let i=0;i<30;i++)assert.deepEqual(compose(base,2,2,[red,blue]),merged);
  assert.deepEqual([...base.slice(0,4)],[20,40,60,255]);
  assert.throws(()=>compose(base,2,2,[{...red,box:{x:1,y:1,w:2,h:2}}]),/不匹配/);
  const transparent=new Uint8ClampedArray(4);
  const alpha=compose(transparent,1,1,[{...red,box:{x:0,y:0,w:1,h:1},pixels:Uint8ClampedArray.from([200,100,50,128]),mask:Uint8ClampedArray.from([255])}]);
  assert.deepEqual([...alpha],[200,100,50,128]);
  console.log(JSON.stringify({status:'passed',groupBoundaries:7,multiReference:true,concurrencyPeak:peak,cancellation:true,maskHoles:true,opacity:true,orderIndependentOfCompletion:true,repeatCompose:30,transparentSource:true}));
})().catch(error=>{console.error(error);process.exitCode=1;});
