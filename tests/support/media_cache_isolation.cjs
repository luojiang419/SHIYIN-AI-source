const vm=require('node:vm');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const stores=new Map();
let scope='account-a', mediaRequests=0, authRequests=0, unauthorized=false, now=1_000_000;
const tasks=[];
// 鉴权结果在 SW 内短时复用，用可控时钟验证 TTL；其余 Date 行为保持原生。
class FakeDate extends Date { static now(){ return now; } }
const context={URL, Request, Response, Headers, Map, Date:FakeDate, console, setTimeout, clearTimeout,
  self:{location:{origin:'http://fixture'},addEventListener(){}},
  caches:{async open(name){
    if(!stores.has(name))stores.set(name,new Map());const store=stores.get(name);
    return {async match(key){return store.get(typeof key==='string'?key:key.url)?.clone()},
      async put(key,value){const url=typeof key==='string'?key:key.url;store.delete(url);store.set(url,value.clone())},
      async keys(){return [...store.keys()].map(url=>new Request(url))},async delete(key){return store.delete(key.url)}};
  }},
  async fetch(request){
    const url=typeof request==='string'?request:request.url;
    await new Promise(resolve=>setTimeout(resolve,3));
    if(url.includes('/api/account/login')){scope=JSON.parse(await request.text()).account;return new Response('{}')}
    if(url.includes('/api/account/logout')){unauthorized=true;return new Response('{}')}
    if(url.includes('/api/auth/status')){authRequests++;return new Response('{}',{status:unauthorized?401:200,headers:{'X-Media-Account':scope}})}
    mediaRequests++;
    return new Response(unauthorized?'denied':scope,{status:unauthorized?401:200,headers:{'X-Media-Account':scope,'content-type':'image/png','content-length':'9'}});
  }
};
vm.createContext(context);
vm.runInContext(fs.readFileSync('static/media-cache-sw.js','utf8'),context);
const event={waitUntil(task){tasks.push(task)}};
async function get(name='a.png'){const r=await context.handleImageRequest(new Request(`http://fixture/api/media-preview?url=${name}&rev=1`),event);await Promise.all(tasks.splice(0));return r;}
async function login(account){
  // 登录经 SW 的账号变更通道，复用的鉴权结果必须立即作废。
  await context.handleAccountMutation(new Request('http://fixture/api/account/login',{method:'POST',body:JSON.stringify({account})}));
}
(async()=>{
  let result=await get();assert.equal(await result.text(),'account-a');assert.equal(mediaRequests,1);assert.equal(authRequests,1);
  result=await get();assert.equal(await result.text(),'account-a');assert.equal(mediaRequests,1);
  assert.equal(authRequests,1,'30 秒内第二批媒体复用鉴权结果');
  await login('account-b');result=await get();assert.equal(await result.text(),'account-b');assert.equal(mediaRequests,2);assert.equal(authRequests,2);
  await login('account-a');result=await get();assert.equal(await result.text(),'account-a');assert.equal(mediaRequests,2);assert.equal(authRequests,3);
  // Cookie 在 SW 之外被改写：网络响应的账号标识与复用结果不符时重新鉴权一次，返回新账号数据。
  scope='account-c';result=await get('c.png');assert.equal(await result.text(),'account-c');
  assert.equal(authRequests,4);assert.equal(mediaRequests,4);
  // 复用期满后即使只有缓存命中也要重新鉴权，不再读旧账号分区。
  scope='account-a';now+=31_000;result=await get();assert.equal(await result.text(),'account-a');assert.equal(authRequests,5);assert.equal(mediaRequests,4);
  // 服务端撤销会话：媒体请求收到 401 后作废复用结果，下一批重新鉴权并拿到未登录。
  unauthorized=true;result=await get('new.png');assert.equal(result.status,401);assert.equal(await result.text(),'denied');
  result=await get();assert.equal(result.status,401);assert.equal(authRequests,6);
  // 经 SW 登出同样立即作废。
  unauthorized=false;await login('account-d');result=await get();assert.equal(await result.text(),'account-d');assert.equal(authRequests,7);
  await context.handleAccountMutation(new Request('http://fixture/api/account/logout',{method:'POST'}));
  result=await get();assert.equal(result.status,401);assert.equal(authRequests,8);
  unauthorized=false;scope='account-e';now+=31_000;
  const pair=await Promise.all([get(),get()]);
  assert.deepEqual(await Promise.all(pair.map(r=>r.text())),['account-e','account-e']);
  assert.equal(authRequests,9,'并发一批共享一次鉴权');
  console.log('media cache: account switch, out-of-band cookie change, auth reuse TTL, logout and shared response isolation passed');
})().catch(error=>{console.error(error);process.exitCode=1});
