const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {chromium} = require('playwright');
const root = process.cwd(), output = path.join(root,'.codex-tmp/minimax-workbench-ui');
fs.mkdirSync(output,{recursive:true});
const imageModel = 'qwen_image_2.1_bf16.safetensors';
let provider = {id:'local-compute',name:'本地 MiniMax 算力',protocol:'openai',base_url:'http://127.0.0.1:7860/v1',has_key:true,key_preview:'••••fixture',image_models:[imageModel],video_models:[],chat_models:[]};
let fetched = false;
const server = http.createServer((req,res)=>{
 const url = new URL(req.url,'http://localhost');
 if(url.pathname.startsWith('/api/')){
  let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
   res.setHeader('Content-Type','application/json');let value={};
   if(url.pathname==='/api/providers')value={providers:[provider],removed_provider_ids:['linkfox']};
   else if(url.pathname==='/api/account/me')value={account:{is_admin:true,role:'admin'}};
   else if(url.pathname==='/api/linkfox-config')value={configured:false,installed:false};
   else if(url.pathname==='/api/providers/fetch-models'){
    const input=JSON.parse(body);assert.equal(input.base_url,'http://127.0.0.1:7860/v1');
    assert.equal(input.api_key,'Bearer sk-shiying-fixture-only');fetched=true;
    value={total:2,all:[imageModel,'minimax-h3'],image_models:[imageModel],video_models:['minimax-h3'],chat_models:[]};
   }else if(url.pathname.startsWith('/api/providers/cards/')){
    provider={...provider,...JSON.parse(body)};delete provider.api_key;value={provider};
   }
   res.end(JSON.stringify(value));
  });return;
 }
 const file=path.resolve(root,'.'+url.pathname);
 if(!file.startsWith(path.join(root,'static')+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.statusCode=404;return res.end();}
 res.setHeader('Content-Type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml'})[path.extname(file)]||'application/octet-stream');
 fs.createReadStream(file).pipe(res);
});
(async()=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const browser=await chromium.launch({headless:true,channel:'msedge'});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
  page.setDefaultTimeout(10000);
  page.on('pageerror',error=>errors.push(error.message));page.on('dialog',dialog=>dialog.accept());
  await page.addInitScript(()=>localStorage.setItem('studio_theme','dark'));
  await page.goto(`http://127.0.0.1:${server.address().port}/static/api-settings.html`);
  await page.locator('[data-config-id="local-compute"]').waitFor();
  await page.locator('[data-api-category="all"]').click();
  await page.locator('[data-config-id="local-compute"]').hover();
  await page.locator('[data-card-action="edit"]').click();
  await page.evaluate(()=>{keyInput.value='Bearer sk-shiying-fixture-only';});
  await page.locator('#fetchModelsBtn').click();
  await page.locator('.picker-row').filter({hasText:imageModel}).waitFor();
  assert(fetched);
  await page.locator('.picker-cat-tab[data-cat="video"]').click();
  assert.equal(await page.locator('.picker-row').count(),1);
  await page.locator('.picker-row').filter({hasText:'minimax-h3'}).click();
  await page.screenshot({path:path.join(output,'video-model-discovery.png')});
  await page.locator('.picker-cat-tab[data-cat="chat"]').click();
  assert.equal(await page.locator('.picker-row').count(),0);
  await page.getByRole('button',{name:'应用到模型列表',exact:true}).click();
  await page.getByRole('button',{name:'保存并关闭',exact:true}).click();
  await page.waitForFunction(()=>!document.body.classList.contains('api-editor-open'));
  assert.deepEqual(provider.image_models,[imageModel]);assert.deepEqual(provider.video_models,['minimax-h3']);assert.deepEqual(provider.chat_models,[]);
  assert.deepEqual(errors,[]);
  fs.writeFileSync(path.join(output,'report.json'),JSON.stringify({passed:true,sharedKeyInput:true,imageModel,videoModel:'minimax-h3',chatModels:0,errors},null,2));
  console.log(JSON.stringify({passed:true,output}));
 }finally{await browser.close();server.close();}
})().catch(error=>{console.error(error);server.close();process.exitCode=1;});
