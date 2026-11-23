const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
(async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  const context=await browser.newContext({storageState:process.env.API_NETWORK_TEST_STATE,viewport:{width:1440,height:1000}});
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  const base=process.env.API_NETWORK_TEST_URL||'http://127.0.0.1:8985';
  await page.goto(base+'/static/api-settings.html');
  await page.waitForFunction(()=>typeof providers!=='undefined'&&providers.some(p=>p.id==='network-test'));
  await page.evaluate(()=>selectProvider('network-test'));
  const select=page.locator('#connectionModeInput');await select.waitFor({state:'visible'});
  assert.equal(await select.inputValue(),'auto');
  assert.deepEqual(await select.locator('option').evaluateAll(ns=>ns.map(n=>n.value)),['auto','direct','proxy']);
  for(const mode of ['direct','proxy','auto']){
   const saved=page.waitForResponse(r=>r.url().endsWith('/api/providers/cards/network-test')&&r.request().method()==='PUT');
   await select.selectOption(mode);const response=await saved;assert.equal(response.status(),200);assert.equal((await response.json()).provider.connection_mode,mode);
   await page.reload();await page.waitForFunction(()=>typeof providers!=='undefined'&&providers.some(p=>p.id==='network-test'));await page.evaluate(()=>selectProvider('network-test'));await select.waitFor({state:'visible'});assert.equal(await select.inputValue(),mode);
  }
  await page.screenshot({path:path.join(process.env.API_NETWORK_TEST_OUTPUT,'settings.png')});
  assert.deepEqual(errors,[]);console.log(JSON.stringify({browserPassed:true,saveAndReload:['direct','proxy','auto'],pageErrors:errors}));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
