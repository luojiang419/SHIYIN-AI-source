const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {compile}=require('../static/prototypes/media-mention/reference-core.js');
const root=path.resolve(__dirname,'..');
const out=path.join(root,'.codex-artifacts/media-mention');
fs.mkdirSync(out,{recursive:true});
const results=[];
async function main(){
  const browser=await chromium.launch({headless:true});
  const page=await browser.newPage({viewport:{width:1560,height:1000}});
  const errors=[],api=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>{if(request.url().includes('/api/'))api.push(request.url());});
  const state=()=>page.evaluate(()=>window.MediaMentionDemo.getState());
  const check=async(name,run)=>{await run();results.push(name);console.log('PASS',name);};
  const end=async()=>{await page.locator('#editor').focus();await page.keyboard.press('Control+End');};
  const clear=async()=>{await page.locator('#clear').click();};
  const enterMention=async(name)=>{await page.keyboard.insertText('@'+name);await page.locator('#picker').waitFor({state:'visible'});await page.keyboard.press('Enter');};
  try{
    await page.goto(process.env.MEDIA_MENTION_DEMO_URL||'http://127.0.0.1:8964');
    await check('六类节点实际编辑、草稿隔离和提交',async()=>{
      for(const id of ['classic-image','smart-image','film-storyboard','classic-video','smart-video','film-video']){
        await page.locator(`[data-node="${id}"]`).click();await end();await page.keyboard.insertText(' 独立草稿-'+id);
        await page.locator('#submit').click();const s=await state();assert.equal(s.active,id);assert.ok(s.result.prompt.includes('独立草稿-'+id));
        if(id.includes('video')){assert.equal(s.result.videos.length,1);assert.ok(s.result.body.includes('视频1'));}else assert.equal(s.result.images.length,2);
      }
      await page.locator('[data-node="classic-image"]').click();assert.ok((await state()).parts.at(-1).text.includes('独立草稿-classic-image'));
      await page.locator('#reset').click();
    });
    await check('@ 中文搜索、鼠标选择、方向键和 Esc',async()=>{
      await clear();await page.keyboard.insertText('参照');await enterMention('黑白');
      assert.equal((await state()).parts.find(p=>p.type==='ref').assetId,'style');
      await page.keyboard.insertText('拍摄');await page.keyboard.insertText('@不存在');
      assert.match(await page.locator('#picker').innerText(),/没有匹配/);await page.keyboard.press('Escape');assert.equal(await page.locator('#picker').isVisible(),false);
      await page.keyboard.press('Control+z');await end();await page.keyboard.insertText('@');await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');
      assert.equal((await state()).parts.filter(p=>p.type==='ref').at(-1).assetId,'scene');
      await end();await page.keyboard.insertText('@丹宁');await page.locator('[data-pick="0"]').click();assert.equal((await state()).parts.filter(p=>p.type==='ref').at(-1).assetId,'outfit');
    });
    await check('光标中间插入、删除和撤销重做',async()=>{
      await clear();await page.keyboard.insertText('前文后文');await page.keyboard.press('ArrowLeft');await page.keyboard.press('ArrowLeft');await enterMention('时尚');
      let s=await state();assert.equal(s.parts[0].text,'前文');assert.equal(s.parts[1].assetId,'fashion');assert.equal(s.parts[2].text,' 后文');
      await page.keyboard.press('Control+z');assert.deepEqual((await state()).parts,[{type:'text',text:'前文@时尚后文'}]);
      await page.keyboard.press('Control+Shift+z');assert.equal((await state()).parts[1].assetId,'fashion');
      await page.keyboard.press('Backspace');await page.keyboard.press('Backspace');assert.equal((await state()).parts.filter(p=>p.type==='ref').length,0);
      await page.keyboard.press('Control+z');assert.equal((await state()).parts.filter(p=>p.type==='ref').length,1);
    });
    await check('重复引用只附带一次，三种视频模型转换一致',async()=>{
      await page.locator('[data-node="classic-video"]').click();await end();await enterMention('白衣');
      for(const [model,img,vid] of [['seedance','图片1','视频1'],['h3','<Picture 1>','<Video 1>'],['kling','<<<image_1>>>','<<<video_1>>>']]){
        await page.locator('#model').selectOption(model);await page.locator('#submit').click();const s=await state();
        assert.equal(s.result.mentionCount,4);assert.equal(s.result.images.length,2);assert.equal(s.result.videos.length,1);assert.ok(s.result.body.includes(vid));assert.equal(s.result.body.split(img).length-1,2);
        assert.ok(!s.result.body.includes('ref-token'));assert.ok(!s.result.body.includes('@白衣'));
        assert.equal(s.result.references.filter(r=>r.kind==='image')[0].url,s.result.images[0]);
      }
      await page.screenshot({path:path.join(out,'compiled-kling.png'),fullPage:true});
    });
    await check('图片/视频浮层是真实素材且留在视口内',async()=>{
      await page.locator('#editor .ref-token').first().hover();await page.locator('#hoverPreview').waitFor({state:'visible'});
      assert.ok(await page.locator('#hoverPreview img').evaluate(img=>img.naturalWidth>0));
      await page.screenshot({path:path.join(out,'hover-image.png'),fullPage:true});
      await page.locator('#editor .ref-token[data-kind="video"]').hover();await page.locator('#hoverPreview video').waitFor({state:'visible'});
      await page.waitForFunction(()=>document.querySelector('#hoverPreview video')?.readyState>=2);
      assert.equal(await page.locator('#hoverPreview video').evaluate(v=>v.muted),true);
      await page.waitForFunction(()=>document.querySelector('#hoverPreview video')?.currentTime>0);
      const rect=await page.locator('#hoverPreview').boundingBox();assert.ok(rect.x>=0&&rect.y>=0&&rect.x+rect.width<=1560&&rect.y+rect.height<=1000);
      await page.screenshot({path:path.join(out,'hover-video.png'),fullPage:true});
      await page.mouse.move(20,70);assert.equal(await page.locator('#hoverPreview').isVisible(),false);
    });
    await check('真实鼠标拖动缩略图到文字开头，重排附件和编号',async()=>{
      await page.locator('#reset').click();
      const token=page.locator('#editor .ref-token[data-asset-id="scene"]');
      const a=await token.boundingBox();
      const target=await page.locator('#editor').evaluate(el=>{const r=document.createRange();r.setStart(el.firstChild,0);r.setEnd(el.firstChild,1);const b=r.getBoundingClientRect();return {x:b.x+1,y:b.y+b.height/2};});
      await page.mouse.move(a.x+a.width/2,a.y+a.height/2);await page.mouse.down();await page.mouse.move(a.x+60,a.y+45,{steps:8});await page.mouse.move(target.x,target.y,{steps:15});await page.mouse.up();
      let s=await state();assert.equal(s.parts[0].type,'ref');assert.equal(s.parts[0].assetId,'scene');assert.equal(s.parts.filter(p=>p.type==='ref').length,2);
      await page.locator('#submit').click();s=await state();assert.equal(s.result.references[0].id,'scene');assert.equal(s.result.references[1].id,'model');assert.ok(s.result.body.startsWith('图1'));
      await page.screenshot({path:path.join(out,'drag-reordered.png'),fullPage:true});
      await page.locator('#undo').click();assert.equal((await state()).parts[0].text,'让 ');
    });
    await check('从素材库真实拖入提示词',async()=>{
      const source=await page.locator('[data-library-id="style"]').boundingBox();const target=await page.locator('#editor').boundingBox();
      await page.mouse.move(source.x+30,source.y+30);await page.mouse.down();await page.mouse.move(source.x+70,source.y+50,{steps:8});await page.mouse.move(target.x+target.width-15,target.y+target.height-15,{steps:18});await page.mouse.up();
      assert.ok((await state()).parts.some(p=>p.assetId==='style'));
    });
    await check('不支持的视频引用明确阻止图片模型提交',async()=>{
      await end();await enterMention('镜头');await page.locator('#submit').click();assert.equal((await state()).result,null);assert.match(await page.locator('#compileError').innerText(),/不接受视频/);
    });
    await check('本机图片、视频导入并能被 @ 检索引用',async()=>{
      await page.locator('#fileInput').setInputFiles([{name:'测试人物.webp',mimeType:'image/webp',buffer:fs.readFileSync(path.join(root,'static/img/lookbook-covers/standard-advertising.webp'))},{name:'motion.mp4',mimeType:'video/mp4',buffer:fs.readFileSync(path.join(root,'static/prototypes/media-mention/motion.mp4'))}]);
      await end();await enterMention('测试人物');assert.equal((await state()).assets.filter(a=>a.origin==='本机导入').length,2);await page.waitForFunction(()=>document.querySelector('#editor .ref-token:last-of-type img')?.naturalWidth>0);
      await page.locator('[data-node="smart-video"]').click();await end();await page.keyboard.insertText('@motion');await page.keyboard.press('Enter');await page.locator('#submit').click();assert.equal((await state()).result.videos.length,2);
    });
    await check('中文组合输入不误提交，完成后才显示候选',async()=>{
      await page.locator('[data-node="film-storyboard"]').click();await clear();
      await page.locator('#editor').evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true,data:''})));
      await page.keyboard.insertText('@白衣');assert.equal(await page.locator('#picker').isVisible(),false);
      await page.locator('#editor').evaluate(el=>el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'白衣'})));
      await page.locator('#picker').waitFor({state:'visible'});await page.keyboard.press('Enter');assert.equal((await state()).parts[0].assetId,'model');
    });
    await check('纯文本粘贴不注入 HTML，换行和选区替换保留语义',async()=>{
      await clear();await page.locator('#editor').evaluate(el=>{const data=new DataTransfer();data.setData('text/plain','前一行\n后一行 <script>bad()</script>');data.setData('text/html','<img src=x onerror="bad()">');el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));});
      assert.equal(await page.locator('#editor script,#editor img').count(),0);assert.ok((await state()).parts[0].text.includes('\n后一行'));
      await page.keyboard.press('Control+a');await page.keyboard.insertText('替换全部');assert.deepEqual((await state()).parts,[{type:'text',text:'替换全部'}]);await page.keyboard.press('Enter');await enterMention('白衣');assert.ok((await state()).parts[0].text.includes('\n'));
    });
    await check('引用数据可实际下载，内容与提交结果一致',async()=>{
      await page.locator('#submit').click();const pending=page.waitForEvent('download');await page.locator('#download').click();const download=await pending;
      const data=JSON.parse(fs.readFileSync(await download.path(),'utf8'));assert.equal(data.node,'film-storyboard');assert.deepEqual(data.images,(await state()).result.images);assert.equal(data.prompt,(await state()).result.prompt);
    });
    await check('窄屏与桌面无溢出，候选和浮层可达',async()=>{
      for(const width of [1560,1050,650,390,320]){
        await page.setViewportSize({width,height:1000});await page.locator('#reset').click();
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        await end();await page.keyboard.insertText('@');await page.locator('#picker').waitFor({state:'visible'});
        const b=await page.locator('#picker').boundingBox();assert.ok(b.x>=0&&b.x+b.width<=width&&b.y>=0&&b.y+b.height<=1000);
        await page.keyboard.press('Escape');
        await page.screenshot({path:path.join(out,`viewport-${width}.png`),fullPage:true});
      }
    });
    await page.setViewportSize({width:1560,height:1000});await page.locator('#reset').click();await end();await page.keyboard.insertText('@');
    await page.screenshot({path:path.join(out,'picker-desktop.png'),fullPage:true});
    await check('编译边界：失效素材、超限、同 URL 去重、独立分类编号',async()=>{
      const assets=[{id:'i',kind:'image',url:'img',name:'图'},{id:'v',kind:'video',url:'vid',name:'视频'},{id:'i2',kind:'image',url:'img',name:'别名'}];
      const result=compile([{type:'ref',assetId:'v'},{type:'text',text:'接着'},{type:'ref',assetId:'i'},{type:'ref',assetId:'i2'}],assets,'h3');
      assert.equal(result.body,'<Video 1>接着<Picture 1><Picture 1>');assert.equal(result.images.length,1);assert.equal(result.videos.length,1);
      assert.throws(()=>compile([{type:'ref',assetId:'lost'}],assets,'h3'),/失效/);
      assert.throws(()=>compile([{type:'ref',assetId:'v'}],assets,'image'),/不接受视频/);
      const many=Array.from({length:10},(_,i)=>({id:String(i),kind:'image',url:String(i),name:'图片'}));assert.throws(()=>compile(many.map(a=>({type:'ref',assetId:a.id})),many,'h3'),/上限 9/);
      assert.equal(compile([{type:'text',text:'普通图2文字'}],assets,'image').body,'普通图2文字');
    });
    assert.deepEqual(errors,[]);assert.deepEqual(api,[]);
    fs.writeFileSync(path.join(out,'result.json'),JSON.stringify({passed:results.length,checks:results,pageErrors:errors,modelRequests:api},null,2));
  }finally{await browser.close();}
}
main().catch(error=>{console.error(error);fs.writeFileSync(path.join(out,'failure.json'),JSON.stringify({passed:results,error:error.stack},null,2));process.exitCode=1;});
