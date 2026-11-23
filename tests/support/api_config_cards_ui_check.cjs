const assert=require('assert/strict');
const fs=require('fs');
const path=require('path');
const http=require('http');
const {chromium}=require('playwright');
const root=process.cwd(),output=path.join(root,'.codex-tmp','api-cards-ui');
fs.mkdirSync(output,{recursive:true});
let providers=[
 {id:'legacy-custom',name:'旧版自定义配置',base_url:'https://api.example.invalid/v1',protocol:'openai',has_key:true,key_preview:'••••1234',image_models:['image-model'],video_models:['video-model'],chat_models:['chat-model'],unknown_field:42},
 {id:'empty-old',name:'尚未选模型的旧配置',base_url:'https://empty.example.invalid',protocol:'openai',image_models:[],video_models:[],chat_models:[]},
 {id:'runninghub',name:'RunningHub',protocol:'runninghub',base_url:'https://www.runninghub.cn',image_models:[],video_models:[],chat_models:[],rh_apps:[],rh_workflows:[]},
 {id:'modelscope',name:'ModelScope',protocol:'openai',image_models:['test-image'],video_models:[],chat_models:[],ms_loras:[]},
 {id:'grsai',name:'GRSAI API',protocol:'openai',image_models:['grsai-image'],video_models:[],chat_models:[]}
];
let removedIds=[];
let writes=0;
let defaultIds={},defaultWrites=0,failDefault=false;
const server=http.createServer((req,res)=>{
 const url=new URL(req.url,'http://localhost');
 if(url.pathname.startsWith('/api/')){
 let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
 res.setHeader('Content-Type','application/json');
 let value={};
 if(url.pathname==='/api/providers')value={providers,default_provider_ids:defaultIds,removed_provider_ids:removedIds};
 else if(url.pathname==='/api/providers/defaults'){
 const entry=JSON.parse(body);defaultWrites++;
 if(failDefault){failDefault=false;res.statusCode=500;return res.end(JSON.stringify({detail:'模拟保存失败'}));}
 for(const kind of entry.categories)defaultIds[kind]=entry.provider_id;
 value={default_provider_ids:defaultIds};
 }
 else if(url.pathname==='/api/linkfox-config')value={configured:false,installed:false,tool_gateway:'https://tool-gateway.linkfox.com'};
 else if(url.pathname==='/api/account/me')value={account:{is_admin:true,role:'admin'}};
 else if(url.pathname.startsWith('/api/providers/cards/')){
 const id=decodeURIComponent(url.pathname.split('/').pop());writes++;
 if(req.method==='DELETE'){removedIds.push(id);providers=providers.filter(p=>p.id!==id);defaultIds=Object.fromEntries(Object.entries(defaultIds).filter(([,target])=>target!==id));value={default_provider_ids:defaultIds};}
 else{const entry=JSON.parse(body),index=providers.findIndex(p=>p.id===id);if(index<0)providers.push(entry);else providers[index]={...providers[index],...entry};value={provider:providers.find(p=>p.id===id)};}
 }else if(url.pathname==='/api/providers/backup/preview')value={total:4,added:1,updated:3,retained:1,has_secrets:true,model_counts:{image:2,video:1,chat:1}};
 else if(url.pathname==='/api/providers/backup/import')value={total:4,rollback_backup:'before-import-test.backup',providers,default_provider_ids:defaultIds};
 else if(url.pathname==='/api/providers/backup'){res.setHeader('Content-Disposition','attachment; filename="test.backup"');return res.end('encrypted-test');}
 res.end(JSON.stringify(value));});return;
 }
 const webRoot=path.resolve(process.env.API_TEST_WEB_ROOT||path.join(root,'static'));
 const file=path.resolve(webRoot,'.'+url.pathname.replace(/^\/static/,''));
 if(!file.startsWith(webRoot+path.sep)||!fs.existsSync(file)){res.statusCode=404;return res.end();}
 const types={'.html':'text/html','.css':'text/css','.js':'application/javascript','.svg':'image/svg+xml'};
 res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');fs.createReadStream(file).pipe(res);
});
(async()=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const browser=await chromium.launch({headless:true});
 try{
 const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('dialog',dialog=>dialog.accept());
 await page.addInitScript(()=>localStorage.setItem('studio_theme','dark'));
 await page.goto(`http://127.0.0.1:${server.address().port}/static/api-settings.html`);
 await page.locator('[data-config-id="legacy-custom"]').waitFor();
 await page.locator('[data-api-category="all"]').click();
 assert.equal(await page.locator('[data-config-id]').count(),6);
 assert.equal(await page.locator('[data-card-action="delete"]').count(),6,'内置和虚拟卡片也必须有删除入口');
 assert.equal(writes,0,'首次加载不能重写旧配置');
 assert.equal(await page.locator('#settingsContent').isVisible(),false);
 await page.screenshot({path:path.join(output,'cards-dark.png'),fullPage:true});
 await page.locator('[data-api-category="video"]').click();
 assert(await page.locator('[data-config-id="legacy-custom"]').isVisible());
 assert.equal(await page.locator('[data-config-id="empty-old"]').count(),0);
 await page.locator('[data-config-id="legacy-custom"]').click();
 await page.waitForFunction(()=>document.querySelector('[data-config-id="legacy-custom"]')?.getAttribute('aria-pressed')==='true');
 assert.deepEqual(defaultIds,{video:'legacy-custom'});
 assert.equal(await page.locator('#settingsContent').isVisible(),false,'单击只设置默认');
 await page.locator('[data-api-category="image"]').click();
 await page.locator('[data-config-id="modelscope"]').click();
 await page.waitForFunction(()=>document.querySelector('[data-config-id="modelscope"]')?.getAttribute('aria-pressed')==='true');
 assert.deepEqual(defaultIds,{video:'legacy-custom',image:'modelscope'});
 await page.locator('[data-config-id="legacy-custom"]').focus();
 await page.keyboard.press('Space');
 await page.waitForFunction(()=>document.querySelector('[data-config-id="legacy-custom"]')?.getAttribute('aria-pressed')==='true');
 // 同一轮快速切换，最后一次点击必须胜出。
 await page.evaluate(()=>{
 document.querySelector('[data-config-id="modelscope"]').click();
 document.querySelector('[data-config-id="legacy-custom"]').click();
 });
 await page.waitForFunction(()=>apiDefaultSaveChain.then(()=>true));
 assert.equal(defaultIds.image,'legacy-custom');
 failDefault=true;
 await page.locator('[data-config-id="modelscope"]').click();
 await page.getByText('设置默认失败：模拟保存失败',{exact:true}).waitFor();
 assert.equal(defaultIds.image,'legacy-custom');
 assert.equal(await page.locator('[data-config-id="legacy-custom"]').getAttribute('aria-pressed'),'true');
 await page.locator('[data-api-category="chat"]').click();
 await page.locator('[data-config-id="legacy-custom"]').click();
 await page.waitForFunction(()=>apiDefaultProviderIds.chat==='legacy-custom');
 assert.equal(defaultIds.chat,'legacy-custom');
 await page.reload();
 await page.locator('[data-config-id="legacy-custom"].is-default').waitFor();
 assert.equal(await page.locator('[data-config-id="legacy-custom"]').getAttribute('draggable'),null);
 await page.screenshot({path:path.join(output,'default-image-dark.png'),fullPage:true});
 await page.locator('[data-api-category="all"]').click();
 const beforeEdit=defaultWrites;
 await page.locator('[data-config-id="legacy-custom"]').dblclick();
 await page.locator('#settingsContent').waitFor({state:'visible'});
 assert.equal(defaultWrites,beforeEdit,'双击编辑不能触发默认切换');
 await page.getByRole('button',{name:'关闭配置详情'}).click();
 await page.locator('[data-config-id="legacy-custom"]').hover();
 await page.locator('[data-config-id="legacy-custom"] [data-card-action="edit"]').click();
 assert.equal(defaultWrites,beforeEdit,'编辑按钮不能切换默认');
 await page.locator('#nameInput').fill('已修改的旧配置');
 // 无协议地址在失焦、连接验证、协议验证、拉取模型及保存时均补齐。
 const normalizedRequests=[];
 await page.route('**/api/providers/{test-connection,probe-async,fetch-models}',async route=>{
 normalizedRequests.push(route.request().postDataJSON());
 await route.fulfill({json:{ok:true,status:200,status_code:200,protocol:'openai',total:1,model_count:1,all:['image-model'],image_models:['image-model'],chat_models:[],video_models:[]}});
 });
 for(const [raw,expected] of [
 ['192.168.1.10：8080/v1','http://192.168.1.10:8080/v1'],
 ['api.example.invalid:8080/v1','http://api.example.invalid:8080/v1'],
 ['api.example.invalid/v1','https://api.example.invalid/v1'],
 ['https//api.example.invalid/custom','https://api.example.invalid/custom'],
 ['https://127.0.0.1:8443/custom','https://127.0.0.1:8443/custom']
 ]){
 await page.locator('#baseInput').fill(raw);
 await page.locator('#nameInput').focus();
 assert.equal(await page.locator('#baseInput').inputValue(),expected);
 const count=normalizedRequests.length;
 // 调用入口前重新填原始值，确保不是仅靠失焦事件补齐。
 await page.evaluate(async raw=>{baseInput.value=raw;await testConnection();baseInput.value=raw;await probeAsync();baseInput.value=raw;await fetchModels();closeModelPicker();},raw);
 assert.equal(normalizedRequests.length,count+3);
 for(const request of normalizedRequests.slice(count))assert.equal(request.base_url,expected);
 }
 const requestsBeforeInvalid=normalizedRequests.length;
 await page.evaluate(async()=>{baseInput.value='localhost:70000';await testConnection();await probeAsync();await fetchModels();});
 assert.equal(normalizedRequests.length,requestsBeforeInvalid,'非法端口不能发送验证或模型请求');
 await page.locator('#baseInput').fill('192.168.1.10:8080/custom');
 await page.locator('#nameInput').focus();
 await page.screenshot({path:path.join(output,'base-url-normalized-dark.png')});
 await page.getByRole('button',{name:'保存并关闭',exact:true}).click();
 await page.waitForFunction(()=>!document.body.classList.contains('api-editor-open'));
 assert.equal(providers[0].base_url,'http://192.168.1.10:8080/custom');
 await page.unroute('**/api/providers/{test-connection,probe-async,fetch-models}');
 assert.equal(providers[0].unknown_field,42);assert.deepEqual(providers[0].video_models,['video-model']);
 // 按类别添加时只呈现相应用途，取消不会落库。
 for(const kind of ['image','video','chat']){
 await page.locator(`[data-api-category="${kind}"]`).click();
 await page.locator('.api-add-card').click();
 for(const other of ['image','video','chat'])assert.equal(await page.locator(`.api-${other}-model-block`).isVisible(),other===kind);
 if(kind!=='image')assert.equal(await page.locator('.image-request-mode-wrap').isVisible(),false);
 await page.screenshot({path:path.join(output,`add-${kind}-dark.png`)});
 await page.getByRole('button',{name:'关闭配置详情'}).click();
 }
 // 图片分类中编辑混合配置，不应丢失隐藏的聊天和视频模型。
 await page.locator('[data-api-category="image"]').click();
 await page.locator('[data-config-id="legacy-custom"]').dblclick();
 await page.evaluate(()=>{lastFetchedAll=['image-model','alternate-image','chat-model','video-model'];lastFetchedSuggestion={image:new Set(['alternate-image'])};openModelPicker();});
 assert.equal(await page.locator('.picker-row').count(),2);
 assert.equal(await page.locator('.picker-cat-tab[data-cat="chat"]').isVisible(),false);
 await page.locator('.picker-row').filter({hasText:'image-model'}).click();
 await page.locator('.picker-row').filter({hasText:'alternate-image'}).click();
 await page.getByRole('button',{name:'应用到模型列表',exact:true}).click();
 await page.getByRole('button',{name:'保存并关闭',exact:true}).click();
 await page.waitForFunction(()=>!document.body.classList.contains('api-editor-open'));
 assert.deepEqual(providers[0].video_models,['video-model']);assert.deepEqual(providers[0].chat_models,['chat-model']);
 assert.deepEqual(providers[0].image_models,['alternate-image']);
 await page.locator('[data-api-category="all"]').click();
 await page.locator('.api-add-card').click();
 await page.locator('#nameInput').fill('新增图片配置');
 await page.locator('#baseInput').fill('https://new.example.invalid/v1');
 await page.locator('.api-image-model-block button').click();
 await page.locator('#imageModelList input').last().fill('new-image');
 await page.getByRole('button',{name:'保存并关闭',exact:true}).click();
 await page.waitForFunction(()=>!document.body.classList.contains('api-editor-open'));
 assert(providers.some(p=>p.name==='新增图片配置'&&p.image_models.includes('new-image')),JSON.stringify(providers.map(p=>({id:p.id,name:p.name,image_models:p.image_models}))));
 await page.locator('[data-config-id="legacy-custom"]').hover();
 await page.locator('[data-config-id="legacy-custom"] [data-card-action="edit"]').click();
 await page.screenshot({path:path.join(output,'editor-dark.png')});
 await page.getByRole('button',{name:'关闭配置详情'}).click();
 await page.locator('[data-config-id="empty-old"]').hover();
 await page.locator('[data-config-id="empty-old"] [data-card-action="delete"]').click();
 await page.waitForFunction(()=>!document.querySelector('[data-config-id="empty-old"]'));
 await page.getByRole('button',{name:'导出配置',exact:true}).click();
 await page.locator('#apiBackupPassword').fill('test-password');
 const download=page.waitForEvent('download');await page.locator('#apiBackupConfirmBtn').click();await download;
 await page.locator('[data-api-backup-tab="import"]').click();
 await page.locator('#apiBackupFile').setInputFiles({name:'test.backup',mimeType:'application/octet-stream',buffer:Buffer.from('test')});
 await page.locator('#apiBackupPreviewBtn').click();
 await page.waitForFunction(()=>!document.getElementById('apiBackupConfirmBtn').disabled);
 await page.screenshot({path:path.join(output,'backup-dark.png')});
 await page.locator('#apiBackupConfirmBtn').click();
 await page.getByText(/已恢复 4 项配置/).waitFor();
 await page.getByRole('button',{name:'关闭',exact:true}).click();
 for(const theme of ['light','pure-white']){
 await page.evaluate(value=>{localStorage.setItem('studio_theme',value);location.reload();},theme);
 await page.locator('[data-config-id="legacy-custom"]').waitFor();
 await page.screenshot({path:path.join(output,`cards-${theme}.png`),fullPage:true});
 }
 await page.setViewportSize({width:800,height:800});
 assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await page.locator('[data-api-category="all"]').click();
 for(const id of ['grsai','modelscope','runninghub','linkfox']){
 await page.locator(`[data-config-id="${id}"] [data-card-action="delete"]`).click();
 await page.waitForFunction(id=>!document.querySelector(`[data-config-id="${id}"]`),id);
 }
 await page.reload();await page.locator('.api-add-card').waitFor();
 for(const id of ['grsai','modelscope','runninghub','linkfox'])assert.equal(await page.locator(`[data-config-id="${id}"]`).count(),0);
 assert.deepEqual(errors,[]);
 fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({passed:true,writes,defaultWrites,defaultIds,errors},null,2));
 console.log(JSON.stringify({passed:true,writes,output}));
 }finally{await browser.close();server.close();}
})().catch(error=>{console.error(error);server.close();process.exitCode=1;});
