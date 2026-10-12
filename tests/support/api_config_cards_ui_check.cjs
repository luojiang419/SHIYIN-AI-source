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
 {id:'modelscope',name:'ModelScope',protocol:'openai',image_models:['test-image'],video_models:[],chat_models:[],ms_loras:[]}
];
let writes=0;
const server=http.createServer((req,res)=>{
 const url=new URL(req.url,'http://localhost');
 if(url.pathname.startsWith('/api/')){
 let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
 res.setHeader('Content-Type','application/json');
 let value={};
 if(url.pathname==='/api/providers')value={providers};
 else if(url.pathname==='/api/linkfox-config')value={configured:false,installed:false,tool_gateway:'https://tool-gateway.linkfox.com'};
 else if(url.pathname==='/api/account/me')value={account:{is_admin:true,role:'admin'}};
 else if(url.pathname.startsWith('/api/providers/cards/')){
 const id=decodeURIComponent(url.pathname.split('/').pop());writes++;
 if(req.method==='DELETE')providers=providers.filter(p=>p.id!==id);
 else{const entry=JSON.parse(body),index=providers.findIndex(p=>p.id===id);if(index<0)providers.push(entry);else providers[index]={...providers[index],...entry};value={provider:providers.find(p=>p.id===id)};}
 }else if(url.pathname==='/api/providers/backup/preview')value={total:4,added:1,updated:3,retained:1,has_secrets:true,model_counts:{image:2,video:1,chat:1}};
 else if(url.pathname==='/api/providers/backup/import')value={total:4,rollback_backup:'before-import-test.backup',providers};
 else if(url.pathname==='/api/providers/backup'){res.setHeader('Content-Disposition','attachment; filename="test.backup"');return res.end('encrypted-test');}
 res.end(JSON.stringify(value));});return;
 }
 const file=path.resolve(root,'.'+url.pathname);
 if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){res.statusCode=404;return res.end();}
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
 assert.equal(await page.locator('[data-config-id]').count(),5);
 assert.equal(writes,0,'首次加载不能重写旧配置');
 assert.equal(await page.locator('#settingsContent').isVisible(),false);
 await page.screenshot({path:path.join(output,'cards-dark.png'),fullPage:true});
 await page.locator('[data-api-category="video"]').click();
 assert(await page.locator('[data-config-id="legacy-custom"]').isVisible());
 assert.equal(await page.locator('[data-config-id="empty-old"]').count(),0);
 await page.locator('[data-api-category="all"]').click();
 await page.locator('[data-config-id="legacy-custom"]').dblclick();
 await page.locator('#nameInput').fill('已修改的旧配置');
 await page.getByRole('button',{name:'保存并关闭',exact:true}).click();
 await page.waitForFunction(()=>!document.body.classList.contains('api-editor-open'));
 assert.equal(providers[0].unknown_field,42);assert.deepEqual(providers[0].video_models,['video-model']);
 await page.locator('.api-add-card').click();
 await page.locator('#nameInput').fill('新增图片配置');
 await page.locator('#baseInput').fill('https://new.example.invalid/v1');
 await page.locator('.api-image-model-block button').click();
 await page.locator('#imageModelList input').last().fill('new-image');
 await page.getByRole('button',{name:'保存并关闭',exact:true}).click();
 await page.waitForFunction(()=>!document.body.classList.contains('api-editor-open'));
 assert(providers.some(p=>p.name==='新增图片配置'&&p.image_models.includes('new-image')));
 await page.locator('[data-config-id="legacy-custom"]').dblclick();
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
 assert.deepEqual(errors,[]);
 fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({passed:true,writes,errors},null,2));
 console.log(JSON.stringify({passed:true,writes,output}));
 }finally{await browser.close();server.close();}
})().catch(error=>{console.error(error);server.close();process.exitCode=1;});
