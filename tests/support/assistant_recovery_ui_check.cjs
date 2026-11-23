const {chromium}=require('playwright');
const fs=require('fs'),path=require('path'),http=require('http'),assert=require('assert');
const root=path.resolve(__dirname,'../..');
const webRoot=process.env.ASSISTANT_WEB_ROOT || path.join(root,'static');
const evidence=path.join(root,'.codex-tmp/assistant-failover');fs.mkdirSync(evidence,{recursive:true});
const source=fs.readFileSync(path.join(webRoot,'js/assistant-recovery.js'),'utf8');
const failure={detail:{code:'assistant_unavailable',message:'选定的 AI助手和备用配置均不可用，请更新 API Key 或添加配置。',attempts:[{provider_id:'primary',model:'primary-model',reason:'API Key 无效或已过期'}]}};
const saved=[];
const server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost');
  if(url.pathname==='/api/canvas-llm')return json(res,failure,503);
  if(url.pathname==='/api/canvas-prompt-tasks/task1')return json(res,{id:'task1',error_detail:failure.detail,status:'failed'});
  if(url.pathname==='/api/providers/cards/primary'){
    let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{saved.push(JSON.parse(body));json(res,{provider:{id:'primary'}});});return;
  }
  if(url.pathname==='/api/providers')return json(res,{providers:[{id:'primary',name:'首选配置',enabled:true,chat_models:['primary-model'],protocol:'openai',base_url:'https://example.test'}]});
  if(url.pathname==='/api/account/me')return json(res,{account:{role:'admin'},is_admin:true});
  if(url.pathname.startsWith('/api/'))return json(res,{});
  if(url.pathname.startsWith('/static/')){
    const file=path.resolve(webRoot,url.pathname.slice('/static/'.length));
    if(!file.startsWith(webRoot+path.sep)||!fs.existsSync(file)){res.writeHead(404);res.end();return;}
    const ext=path.extname(file);res.setHeader('Content-Type',({'.js':'text/javascript','.css':'text/css','.html':'text/html','.svg':'image/svg+xml','.png':'image/png'})[ext]||'application/octet-stream');res.end(fs.readFileSync(file));return;
  }
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end(`<!doctype html><html><head><meta charset="utf-8"></head><body style="background:#eae6df;font-family:Arial"><h1>AI助手测试画布</h1><button id="run">运行助手</button><script>${source}</script><script>document.getElementById('run').onclick=async()=>{const r=await fetch('/api/canvas-llm',{method:'POST'});window.originalResponse=await r.json();};</script></body></html>`);
});
function json(res,data,status=200){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));}
(async()=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1280,height:900}});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  try{
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.click('#run');await page.getByRole('dialog').waitFor();
    await page.getByPlaceholder('输入新的 API Key').fill('new-test-key');
    await page.screenshot({path:path.join(evidence,'recovery-dialog.png')});
    assert.equal(await page.locator('input').getAttribute('type'),'password');
    await page.getByRole('button',{name:'保存 API Key',exact:true}).click();
    await page.getByText('API Key 已保存，请关闭弹窗后重新运行原节点。').waitFor();
    assert.deepEqual(saved,[{id:'primary',api_key:'new-test-key'}]);
    assert.equal(await page.evaluate(()=>window.originalResponse.detail.code),'assistant_unavailable');
    await page.getByRole('button',{name:'关闭',exact:true}).click();
    assert.equal(await page.locator('dialog').count(),0);
    assert.equal(await page.evaluate(()=>document.activeElement.id),'run');
    await page.click('#run');await page.getByRole('dialog').waitFor();
    await page.getByRole('button',{name:'添加 API 配置',exact:true}).click();
    const frame=page.frameLocator('iframe');
    await frame.locator('body.api-editor-open').waitFor();
    assert.equal(await frame.locator('[data-api-category="chat"]').getAttribute('aria-selected'),'true');
    await page.screenshot({path:path.join(evidence,'add-api-config.png')});
    await page.getByRole('button',{name:'完成并关闭'}).click();
    await page.evaluate(()=>Promise.all([fetch('/api/canvas-prompt-tasks/task1'),fetch('/api/canvas-prompt-tasks/task1')]));
    assert.equal(await page.locator('dialog').count(),1);
    await page.keyboard.press('Escape');
    await page.evaluate(()=>fetch('/api/canvas-prompt-tasks/task1'));
    assert.equal(await page.locator('dialog').count(),0);
    assert.deepEqual(errors,[]);
    const report={passed:true,checks:['全部不可用自动弹窗','原始响应可继续读取','密码输入','仅更新目标密钥','成功保存提示','关闭焦点恢复','新增配置直达助手分类编辑器','并发与轮询去重','Escape关闭'],pageErrors:errors};
    fs.writeFileSync(path.join(evidence,'browser.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
  }finally{await browser.close();server.close();}
})().catch(error=>{console.error(error);process.exitCode=1;server.close();});
