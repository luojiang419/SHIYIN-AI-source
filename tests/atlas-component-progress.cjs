// 正式前端组件流程：下载进度、正常操作不弹窗、自动恢复和失败重试，无外部模型调用。
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('playwright');
(async()=>{
 const browser=await chromium.launch({headless:true});
 const out=path.resolve('.codex-artifacts/atlas-mask-auto-components');
 await fs.mkdir(out,{recursive:true});
 try{
  for(const width of [1200,390]){
   const page=await browser.newPage({viewport:{width,height:900}}),errors=[];
   page.on('pageerror',e=>errors.push(e.message));
   let draft,stage='downloading',maskCalls=0,mask;
   const state=()=>({source_id:'source-a',revision:0,active:{},candidates:[],drafts:draft?{SLOT_01:draft}:{},masks:{},output_url:'/pixel.svg'});
   await page.route('http://atlas.test/**',async route=>{
    const req=route.request(),url=new URL(req.url()),json=v=>route.fulfill({json:v});
    if(['/local-edit.js','/local-edit.css'].includes(url.pathname))return route.fulfill({path:path.resolve(process.env.ATLAS_COMPONENT_WEB||'static/atlas',url.pathname.slice(1))});
    if(url.pathname==='/pixel.svg')return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><path fill="white" d="M0 0h32v32H0z"/></svg>'});
    if(url.pathname.endsWith('/drafts/SLOT_01')){draft={...req.postDataJSON(),revision:(draft?.revision||0)+1};return json(draft);}
    if(url.pathname.endsWith('/masks')&&req.method()==='POST'){
     mask={id:String(++maskCalls),slot_id:'SLOT_01',source_id:'source-a',bbox:[0,0,32,32],protected_boxes:[],draft_revision:draft.revision,target:draft.target,edge_policy:'auto-coverage-v3',mask_url:'/pixel.svg'};
     return json({...mask,status:'queued'});
    }
    if(/\/masks\/\d+$/.test(url.pathname))return json({...mask,status:stage==='done'?'succeeded':['failed','busy'].includes(stage)?'failed':'running',phase:stage==='loading'?'loading_model':stage==='legacy'?'testing_component':['done','busy'].includes(stage)?'locating':'preparing_component',error:stage==='failed'?'磁盘空间不足；尚未提交生图':stage==='busy'?'视觉定位服务当前繁忙（HTTP 429）；尚未提交生图':undefined,error_code:stage==='busy'?'analysis_busy':undefined,component:{state:'downloading',ready:['loading','ready','legacy'].includes(stage),message:'正在从魔搭下载组件',progress:.42,total_bytes:100*1024*1024,downloaded_bytes:42*1024*1024,source_label:'魔搭'}});
    if(url.pathname.includes('/api/atlas/documents/'))return json(state());
    if(url.pathname.startsWith('/api/'))return json([]);
    return route.fulfill({contentType:'text/html',body:`<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/local-edit.css"><style>body{background:#151713;color:white}#canvasArea{position:relative;width:100%;height:600px}#artboard{position:relative;width:32px;height:32px}.hotspot{display:none}</style><div id="canvasArea"><div id="artboard"><img src="/pixel.svg"></div></div><aside class="inspector"><div class="inspect-body"></div></aside><script>window.atlasLocalHost={getDocument:()=>({document_id:'aabbcc112233',source_image_id:'source-a',base_url:'/pixel.svg'}),getSlots:()=>[{id:'01',name:'裤装',x:0,y:0,w:32,h:32,ai:{protected_boxes:[]}}],selectedSlotId:()=>'SLOT_01',saveDocument:async()=>{},notify:()=>{},generationSettings:async()=>({providerId:'test',model:'test-model',resolution:'2K'}),generationOptions:()=>[{id:'test',name:'测试',models:['test-model']}]};</script><script src="/local-edit.js"></script>`});
   });
   await page.goto('http://atlas.test/');
   await page.waitForFunction(()=>window.atlasLocalEditor?.getState()).catch(e=>{throw Error(JSON.stringify(errors)+e.message);});
   await page.evaluate(()=>atlasLocalEditor.open('SLOT_01',100,80));
   await page.locator('#atlasLocalParams').click();
   await page.locator('#atlasLocalTarget').selectOption('pants');
   await page.locator('#atlasLocalPreviewMask').click();
   const dialog=page.locator('#atlasComponentDialog');await dialog.waitFor({state:'visible'});
   await page.waitForFunction(()=>document.querySelector('#atlasComponentDialog progress').value===.42);
   assert.match(await dialog.innerText(),/42%.*42.0 MB.*100.0 MB/);
   const box=await dialog.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=width);
   await page.screenshot({path:path.join(out,`download-${width}.png`)});
   stage='loading';await dialog.waitFor({state:'hidden'});
   assert.doesNotMatch(await dialog.innerText(),/测试.*推理|正在测试自动蒙版/);
   await page.screenshot({path:path.join(out,`loading-silent-${width}.png`)});
   stage='done';await dialog.waitFor({state:'hidden'});
   await page.locator('#atlasLocalMask').waitFor();assert.equal(maskCalls,1);
   // 已有组件的准备阶段，以及旧后端测试阶段，均不能再次弹出测试窗口。
   for(const readyStage of ['ready','legacy']){await page.locator('#atlasLocalPrompt').fill('仅修改裤子 '+readyStage);stage=readyStage;await page.locator('#atlasLocalPreviewMask').click();await page.waitForTimeout(1400);assert.equal(await dialog.isVisible(),false);stage='done';await page.locator('#atlasLocalMask').waitFor();}
   // 使草稿失效，重放失败并点击重试；重试成功后原预览操作自动完成。
   await page.locator('#atlasLocalPrompt').fill('裤子改为白色');stage='failed';
   await page.locator('#atlasLocalPreviewMask').click();
   await page.getByText('自动蒙版组件准备未完成',{exact:true}).waitFor();
   assert.match(await dialog.innerText(),/磁盘空间不足/);
   stage='loading';await page.locator('[data-component-retry]').click();
   await dialog.waitFor({state:'hidden'});
   stage='done';await dialog.waitFor({state:'hidden'});await page.locator('#atlasLocalMask').waitFor();
   assert.equal(maskCalls,5);
   await page.locator('#atlasLocalPrompt').fill('裤子改成蓝色');stage='busy';
   await page.locator('#atlasLocalPreviewMask').click();
   await page.locator('#atlasLocalManualMask').waitFor({state:'visible'});
   assert.match(await page.locator('#atlasLocalNotice').innerText(),/HTTP 429/);
   stage='done';await page.locator('#atlasAssistantDialog [data-assistant-manual]').click();
   await page.locator('#atlasLocalMask').waitFor();assert.equal(draft.target,'region');
   assert.equal(maskCalls,7);assert.deepEqual(errors,[]);
   await page.close();
  }
  console.log(JSON.stringify({passed:true,widths:[1200,390],downloadProgress:true,readyAndLegacyStagesStaySilent:true,autoCloseAndResume:true,failureRetryAndResume:true,http429ManualRecovery:true,pageErrors:0}));
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
