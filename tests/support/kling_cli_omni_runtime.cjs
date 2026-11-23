const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const root = path.resolve(__dirname, '../..');
const source = fs.readFileSync(path.join(root,'static/js/canvas.js'),'utf8');
const section = (from,to) => source.slice(source.indexOf(from),source.indexOf(to,source.indexOf(from)));
const imageSlots = count => Array.from({length:count},(_,i)=>({name:`image_${i+1}`}));
const flash = 'kling-video-v4_0_flash';
const capabilities = process.argv[2] ? JSON.parse(fs.readFileSync(process.argv[2],'utf8')) : {
  text_to_video:[{model:flash,arguments:[],inputs:[]}],
  image_to_video:[{model:flash,arguments:[],inputs:[{name:'first_image',required:true}]},{model:'kling-video-v3_0_omni',arguments:[],inputs:imageSlots(7)}],
  omni_ref_video:[{model:flash,arguments:[{name:'duration',default:'10',allowed_values:Array.from({length:18},(_,i)=>String(i+3))},{name:'enable_audio',default:'true',allowed_values:['true','false']},{name:'resolution',default:'720p',allowed_values:['720p']}],inputs:[...imageSlots(10),...Array.from({length:5},(_,i)=>({name:`video_${i+1}`}))],combined_item_cap:{max_items:15}}]
};
(async()=>{
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage({viewport:{width:720,height:1280}});
    await page.setContent('<html class="theme-dark"><body><div id="settings" style="width:620px;margin:24px"></div></body></html>');
    await page.addStyleTag({content:fs.readFileSync(path.join(root,'static/vendor/css/tailwind.generated.css'),'utf8')});
    await page.addStyleTag({content:fs.readFileSync(path.join(root,'static/css/canvas.css'),'utf8').replace(/^@import[^;]+;/,'')});
    await page.addStyleTag({content:fs.readFileSync(path.join(root,'static/css/canvas-film-nodes.css'),'utf8')});
    await page.evaluate(capabilities=>{
      window.klingCliState={authenticated:true,capabilities};
      window.klingLoginState={busy:false};
      window.generatorSources=node=>[{refs:node.refs||[]}];
      window.orderedSources=(_node,sources)=>sources;
      window.classicFilmAssets=node=>(node.refs||[]).map(ref=>({ref}));
      window.mediaKindForRef=ref=>ref.kind||'image';
      window.videoRefsOnly=refs=>refs.filter(ref=>ref.kind==='video');
      window.ensureKlingCapabilities=()=>{};
      window.klingConnectionPanelHtml=()=>'<div class="muted-note">可灵 CLI · 已授权</div>';
      window.escapeHtml=window.escapeAttr=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
      window.videoParameterLabel=name=>({duration:'时长',resolution:'分辨率',enable_audio:'音画同步',aspect_ratio:'画幅'}[name]||name);
      window.scheduleSave=()=>{};
      window.tr=value=>value;
      window.errors=[];
      window.showErrorModal=message=>errors.push(message);
      window.node={type:'video',apiProvider:'kling-cli',model:'kling-video-v4_0_flash',duration:15,resolution:'720p',aspectRatio:'16:9',generateAudio:false,refs:Array.from({length:9},(_,i)=>({url:`https://example.test/${i}.png`,kind:'image'}))};
    },capabilities);
    await page.addScriptTag({content:section('function isKlingVideoNode(','function updateKlingProviderModels(')});
    await page.addScriptTag({content:section('function klingCliVideoSettingsHtml(','function klingVideoSettingsHtml(')});
    await page.addScriptTag({content:section('function videoParameterLabel(','function videoModelOptionsForNode(')});
    await page.addScriptTag({content:section('function bindKlingParameterFields(','function legacyVideoSettingsHtml(')});
    const results=await page.evaluate(()=>{
      const check=()=>({mode:klingCapabilityModeForNode(node),model:klingModelSpec(node).model,slots:klingReferenceSlots(klingModelSpec(node)).length,allowed:ensureKlingReferencesAvailable(node,node.refs),bridge:shouldUseKlingWebBridge(node)});
      const nine=check();
      node.refs.push({url:'https://example.test/motion.mp4',kind:'video'});
      const mixed=check();
      node.refs=Array.from({length:11},(_,i)=>({url:`https://example.test/${i}.png`,kind:'image'}));
      const over=check();
      node.refs=node.refs.slice(0,1);node.useFrameRoles=true;
      const frame=check();
      node.refs.push({url:'https://example.test/last.png',kind:'image'});
      const extraFrame=check();
      node.useFrameRoles=false;node.model='kling-video-v3_0_omni';node.refs=[{url:'https://example.test/motion.mp4',kind:'video'}];
      const legacyBridge=shouldUseKlingWebBridge(node);
      node.model='kling-video-v4_0_flash';node.refs=Array.from({length:9},(_,i)=>({url:`https://example.test/${i}.png`,kind:'image'}));
      document.getElementById('settings').innerHTML=klingCliVideoSettingsHtml(node);
      bindKlingParameterFields(document.getElementById('settings'),node);
      return {nine,mixed,over,frame,extraFrame,legacyBridge,errors,refs:node.refs.length,audio:node.generateAudio,duration:node.duration};
    });
    assert.equal(results.nine.mode,'omni_ref_video');assert.equal(results.nine.slots,10);assert.equal(results.nine.allowed,true);
    assert.equal(results.mixed.bridge,false);assert.equal(results.mixed.allowed,true);
    assert.equal(results.over.allowed,false);assert.equal(results.frame.mode,'image_to_video');assert.equal(results.frame.allowed,true);
    assert.equal(results.extraFrame.allowed,false);assert.equal(results.legacyBridge,true);
    assert.equal(results.refs,9);assert.equal(results.audio,false);assert.equal(results.duration,15);
    assert(await page.getByText(/全能参考：最多 10 张图片、5 段视频/).count());
    assert.equal(await page.locator('[data-kling-parameter="duration"]').inputValue(),'15');
    assert.equal(await page.locator('[data-kling-parameter="enable_audio"]').inputValue(),'false');
    await page.addScriptTag({content:section('async function loadKlingCapabilities(','async function loadMiniMaxH3Status(')});
    await page.addScriptTag({content:section('function refreshNodes(','function refreshRunNodes(')});
    await page.evaluate(capabilities=>{
      node.id='omni-fixture';window.nodes=[node];window.nodesEl=document.getElementById('settings');
      window.invalidations=[];window.CanvasEngine={invalidate:ids=>invalidations.push(...ids)};
      window.updateKlingProviderModels=()=>{};window.sanitizeVideoNodeProviderModel=()=>{};
      window.render=()=>{nodesEl.innerHTML=klingCliVideoSettingsHtml(node);bindKlingParameterFields(nodesEl,node)};
      window.klingAccountSequence=0;window.renderKlingAccountDialog=()=>{};
      window.fetch=async()=>({ok:true,json:async()=>({authenticated:true,installed:true,generation_enabled:true,version:'0.2.1',can_manage:false,capabilities})});
      klingCliState={loading:false,authenticated:false,capabilities:{}};
      render();
    },capabilities);
    assert.equal(await page.locator('.kling-mode-note').count(),0);
    await page.evaluate(()=>loadKlingCapabilities());
    assert(await page.getByText(/全能参考：最多 10 张图片、5 段视频/).count());
    assert((await page.evaluate(()=>invalidations)).includes('omni-fixture'));
    assert.equal(await page.locator('[data-kling-parameter="enable_audio"]').inputValue(),'false');
    await page.locator('[data-kling-parameter="duration"]').selectOption('20');
    assert.equal(await page.evaluate(()=>node.duration),20);
    await page.locator('[data-kling-parameter="enable_audio"]').selectOption('false');
    assert.equal(await page.evaluate(()=>node.modelParameters.enable_audio),'false');
    await page.addScriptTag({content:fs.readFileSync(path.join(root,'static/js/canvas-film-nodes.js'),'utf8')});
    await page.evaluate(()=>{
      node.type='film-video';node.prompt='演员A（图片9）按照分镜图1至8运动';
      document.getElementById('settings').innerHTML=CanvasFilmNodes.bodyHtml(node,{providerOptions:()=>'<option>可灵 CLI</option>',modelOptions:()=>'<option>可灵4.0 Flash</option>',klingSettingsHtml:klingCliVideoSettingsHtml,assets:()=>[]});
      bindKlingParameterFields(document.getElementById('settings'),node);
    });
    assert.equal(await page.locator('[data-film-field="resolution"]').count(),0);
    assert.equal(await page.locator('[data-kling-parameter="resolution"] option').allTextContents().then(v=>v.join(',')),'720p');
    assert.equal(await page.locator('[data-kling-parameter="duration"]').inputValue(),'20');
    assert.equal(await page.locator('[data-kling-parameter="enable_audio"]').inputValue(),'false');
    fs.mkdirSync(path.join(root,'.codex-tmp/kling-021'),{recursive:true});
    await page.screenshot({path:path.join(root,'.codex-tmp/kling-021/settings-dark.png'),fullPage:true});
    await page.evaluate(()=>document.documentElement.classList.remove('theme-dark'));
    await page.screenshot({path:path.join(root,'.codex-tmp/kling-021/settings-light.png'),fullPage:true});
    console.log('PASS: 9图与图/视频混排全能路由，11图拦截，显式首帧/旧模型桥接，普通及影视节点参数绑定、15–20秒与关闭音频保留。');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
