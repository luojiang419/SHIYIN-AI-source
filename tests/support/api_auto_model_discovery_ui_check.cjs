const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {chromium}=require('playwright');
const root=process.cwd(), output=path.join(root,'.codex-tmp/api-auto-model-discovery');
fs.mkdirSync(output,{recursive:true});
let providers=[{id:'mixed',name:'已有混合配置',base_url:'http://127.0.0.1:7860/v1',protocol:'openai',has_key:true,image_models:['image-one'],video_models:['existing-video'],chat_models:['existing-chat']}];
let writes=0,failNext=false,held=null;
const reads=[];
const catalog={all:['image-one','image-two','minimax-h3','assistant-model'],image_models:['image-one','image-two'],video_models:['minimax-h3'],chat_models:['assistant-model'],total:4,ok:true,model_count:4};
const keylessCatalog=process.env.KEYLESS_MODEL_REPORT?JSON.parse(fs.readFileSync(process.env.KEYLESS_MODEL_REPORT,'utf8')).catalog:catalog;
const server=http.createServer((req,res)=>{
 const url=new URL(req.url,'http://localhost');
 if(url.pathname.startsWith('/api/')){
  let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
   res.setHeader('Content-Type','application/json');let data={};
   if(url.pathname==='/api/providers')data={providers,removed_provider_ids:['linkfox']};
   else if(url.pathname==='/api/account/me')data={account:{is_admin:true,role:'admin'}};
   else if(url.pathname==='/api/linkfox-config')data={configured:false,installed:false};
   else if(['/api/providers/fetch-models','/api/providers/test-connection'].includes(url.pathname)){
    const input=JSON.parse(body);reads.push({endpoint:url.pathname,scope:input.model_type,base:input.base_url,hasKey:Boolean(input.api_key)});
    if(failNext){failNext=false;res.statusCode=401;return res.end(JSON.stringify({detail:'API Key 无效，请检查后重试'}));}
    if(input.base_url.includes('slow.example')){held=res;return;}
    // 故意返回全部类型，验证前端在旧后端环境下也不显示其他用途。
    data=input.base_url.includes('empty.example')?{all:[],image_models:[],video_models:[],chat_models:[]}:catalog;
    if(input.base_url.includes('detected.example'))data={...catalog,protocol:'responses'};
    if(input.base_url.includes('115.231.35.105:7866'))data={...keylessCatalog,ok:true};
   }else if(url.pathname.startsWith('/api/providers/cards/')){
    writes++;const input=JSON.parse(body),id=decodeURIComponent(url.pathname.split('/').pop());
    const index=providers.findIndex(item=>item.id===id);
    data={provider:{...(providers[index]||{}),...input,has_key:Boolean(input.api_key||providers[index]?.has_key)}};
    delete data.provider.api_key;if(index<0)providers.push(data.provider);else providers[index]=data.provider;
   }
   res.end(JSON.stringify(data));
  });return;
 }
 const file=path.resolve(root,'.'+url.pathname);
 if(!file.startsWith(path.join(root,'static')+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.statusCode=404;return res.end();}
 res.setHeader('Content-Type',({'.html':'text/html','.css':'text/css','.js':'text/javascript','.svg':'image/svg+xml'})[path.extname(file)]||'application/octet-stream');fs.createReadStream(file).pipe(res);
});
(async()=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const browser=await chromium.launch({headless:true,channel:'msedge'});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:1000}}),errors=[];
  page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
  await page.addInitScript(()=>localStorage.setItem('studio_theme','dark'));
  await page.goto(`http://127.0.0.1:${server.address().port}/static/api-settings.html`);
  await page.locator('[data-config-id="mixed"]').waitFor();
  const add=async(kind,name,base='127.0.0.1:7860/v1',blur=true)=>{
   await page.locator(`[data-api-category="${kind}"]`).click();await page.locator('.api-add-card').click();
   await page.locator('#nameInput').fill(name);await page.locator('#baseInput').fill(base);
   await page.locator('#keyInput').fill('sk-shiying-fixture-only');if(blur)await page.locator('#nameInput').focus();
  };
  const close=()=>page.getByRole('button',{name:'关闭配置详情'}).click();
  const save=()=>page.getByRole('button',{name:'保存并关闭',exact:true}).click();
  await add('image','自动图片配置','127.0.0.1:7860/v1',false);
  await page.locator('[data-api-discovery-kind="image"]').first().waitFor();
  assert.equal(reads.length,1);assert.equal(reads[0].scope,'image');assert.equal(writes,0,'自动读取不能提前保存新增配置');
  assert.equal(await page.locator('[data-api-discovery-kind="image"]').count(),2);
  assert.equal(await page.locator('[data-api-discovery-kind="video"],[data-api-discovery-kind="chat"]').count(),0);
  assert.equal(await page.locator('#modelPickerOverlay').isVisible(),false);
  await page.locator('[data-api-discovery-kind="image"][value="image-one"]').check();
  assert.equal(writes,0);await page.locator('[data-api-discovery-kind="image"]').last().scrollIntoViewIfNeeded();await page.screenshot({path:path.join(output,'image-inline-dark.png')});
  await save();await page.waitForFunction(()=>!apiEditorOpen);
  const imageConfig=providers.find(item=>item.name==='自动图片配置');assert.deepEqual(imageConfig.image_models,['image-one']);assert.deepEqual(imageConfig.video_models,[]);
  // 地址验证直接列出当前用途模型，不额外调用模型拉取接口。
  await page.locator('[data-config-id="mixed"]').dblclick();
  const beforeVerify=reads.length;await page.locator('#testUrlBtn').click();
  await page.locator('[data-api-discovery-kind="image"]').first().waitFor();
  assert.equal(reads.length,beforeVerify+1);assert.equal(reads.at(-1).endpoint,'/api/providers/test-connection');assert.equal(reads.at(-1).scope,'image');
  await page.locator('[data-api-discovery-kind="image"][value="image-two"]').check();await save();await page.waitForFunction(()=>!apiEditorOpen);
  assert.deepEqual(providers[0].video_models,['existing-video']);assert.deepEqual(providers[0].chat_models,['existing-chat']);
  await page.locator('[data-config-id="mixed"]').dblclick();
  await page.evaluate(()=>{baseInput.value='https://detected.example/v1';protocolInput.value='openai';provider().protocol='openai';});
  await page.locator('#testUrlBtn').click();await page.locator('[data-api-discovery-kind="image"]').first().waitFor();
  assert.equal(await page.locator('#protocolInput').inputValue(),'responses');await close();
  const beforeDetected=reads.length;
  await add('image','自动协议识别配置','detected.example/v1');await page.locator('[data-api-discovery-kind="image"]').first().waitFor();
  assert.equal(await page.locator('#protocolInput').inputValue(),'responses');assert.equal(reads.length,beforeDetected+1);await close();
  await add('video','自动视频配置');await page.locator('[data-api-discovery-kind="video"]').waitFor();
  assert.equal(reads.at(-1).scope,'video');assert.equal(await page.locator('[data-api-discovery-kind="image"],[data-api-discovery-kind="chat"]').count(),0);
  const beforeChoiceSave=writes;await save();assert.equal(await page.locator('#settingsContent').isVisible(),true);assert.equal(writes,beforeChoiceSave);
  await page.locator('[data-api-discovery-kind="video"]').check();await save();await page.waitForFunction(()=>!apiEditorOpen);
  await add('chat','自动助手配置');await page.locator('[data-api-discovery-kind="chat"]').waitFor();
  assert.equal(reads.at(-1).scope,'chat');assert.equal(await page.locator('[data-api-discovery-kind="image"],[data-api-discovery-kind="video"]').count(),0);await close();
  failNext=true;await add('image','失败重试配置');await page.getByText('API Key 无效，请检查后重试',{exact:true}).waitFor();
  await page.locator('[data-api-discovery-retry]').click();await page.locator('[data-api-discovery-kind="image"]').first().waitFor();
  await page.locator('#baseInput').fill('empty.example/v1');await page.locator('#nameInput').focus();
  await page.getByText('该地址没有返回图片模型，可在下方手动添加。',{exact:true}).waitFor();await close();
  await add('image','慢响应配置','slow.example/v1');await page.waitForFunction(()=>apiModelDiscovery.status==='loading');
  while(!held)await new Promise(resolve=>setTimeout(resolve,10));
  await close();await add('chat','当前助手配置');await page.locator('[data-api-discovery-kind="chat"]').waitFor();
  const staleDone=page.waitForResponse(response=>response.url().endsWith('/api/providers/fetch-models')&&response.request().postDataJSON()?.base_url.includes('slow.example'));
  held.end(JSON.stringify(catalog));held=null;await staleDone;
  await page.evaluate(()=>Promise.resolve());
  assert.equal(await page.locator('[data-api-discovery-kind="chat"]').count(),1);
  assert.equal(await page.locator('[data-api-discovery-kind="image"],[data-api-discovery-kind="video"]').count(),0);
   await close();
   // 只填模糊地址，API Key 留空，自动读取并按用途列出；新增配置仍只在明确保存时写入。
   for(const kind of ['image','video']){
    await page.locator(`[data-api-category="${kind}"]`).click();await page.locator('.api-add-card').click();
    await page.locator('#nameInput').fill(`免 Key ${kind==='image'?'图片':'视频'}算力`);
    const beforeRead=reads.length,beforeWrite=writes;
    await page.locator('#baseInput').fill('115.231.35.105:7866');await page.locator('#nameInput').focus();
    await page.locator(`[data-api-discovery-kind="${kind}"]`).first().waitFor();
    assert.equal(reads.length,beforeRead+1);assert.equal(reads.at(-1).hasKey,false);
    assert.equal(reads.at(-1).base,'http://115.231.35.105:7866');assert.equal(reads.at(-1).scope,kind);
    assert.equal(await page.locator('#keyInput').inputValue(),'');assert.match(await page.locator('#keyHint').textContent(),/免 Key/);
    assert.equal(writes,beforeWrite);assert.equal(await page.locator(`[data-api-discovery-kind="${kind==='image'?'video':'image'}"]`).count(),0);
    const selected=keylessCatalog[`${kind}_models`][0];
    await page.locator(`[data-api-discovery-kind="${kind}"]`).first().check();
    await page.locator('#keyInput').scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(output,`keyless-${kind}-dark.png`)});
    await save();await page.waitForFunction(()=>!apiEditorOpen);
    const item=providers.find(item=>item.name===`免 Key ${kind==='image'?'图片':'视频'}算力`);
    assert.equal(item.has_key,false);assert.deepEqual(item[`${kind}_models`],[selected]);
    assert.match(await page.locator(`[data-config-id="${item.id}"] .api-card-status`).textContent(),/已配置/);
   }
   assert.deepEqual(errors,[]);
   fs.writeFileSync(path.join(output,'report.json'),JSON.stringify({passed:true,reads:reads.map(({scope,endpoint,hasKey})=>({scope,endpoint,hasKey})),writes,keylessImageAndVideo:true,staleResponseIgnored:true,preservedOtherTypes:true,errors},null,2));
  console.log(JSON.stringify({passed:true,reads:reads.length,writes,output}));
 }finally{if(held)held.end('{}');await browser.close();server.close();}
})().catch(error=>{console.error(error);server.close();process.exitCode=1;});
