// 真实 Atlas 页面：高分辨率适配、DPI、容器变化和选区聚焦回归；不调用模型。
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const output=path.resolve(process.env.ATLAS_TEST_OUTPUT||'.codex-artifacts/atlas-responsive-fit');fs.mkdirSync(output,{recursive:true});
(async()=>{
  const browser=await chromium.launch({headless:true}),errors=[],checks=[];
  try{
    for(const deviceScaleFactor of [1,1.5,2]){
      const context=await browser.newContext({viewport:{width:1920,height:1080},deviceScaleFactor});
      const page=await context.newPage();page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));
      await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
      await page.goto(process.env.ATLAS_TEST_URL||'http://127.0.0.1:8971/');
      await page.waitForFunction(()=>window.AtlasWorkspace&&window.atlasLocalEditor&&!document.querySelector('#templateInput').disabled);
      async function upload(width,height){
        const data=await page.evaluate(({width,height})=>{
          const c=document.createElement('canvas');c.width=width;c.height=height;const x=c.getContext('2d');
          ['#71999a','#c0a58a','#849481'].forEach((color,i)=>{x.fillStyle=color;x.fillRect(i*width/3,0,width/3,height);});
          x.strokeStyle='#fff';x.lineWidth=8;x.strokeRect(4,4,width-8,height-8);
          x.fillStyle='#fff';x.font=`bold ${Math.max(16,width/24)}px sans-serif`;x.textAlign='center';
          x.fillText(`${width} × ${height}`,width/2,height/2);return c.toDataURL('image/png').split(',')[1];
        },{width,height});
        await page.locator('#templateInput').setInputFiles({name:`fit-${width}x${height}.png`,mimeType:'image/png',buffer:Buffer.from(data,'base64')});
        await page.waitForFunction(({width,height})=>{const d=atlasLocalHost.getDocument();return d?.width===width&&d?.height===height&&!document.querySelector('#templateInput').disabled;},{width,height});
        await settle();
      }
      async function settle(){
        await page.waitForTimeout(180);
        await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true'&&document.querySelector('#canvasArea').dataset.atlasViewMoving!=='true');
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      }
      async function fitCheck(label){
        const m=await page.evaluate(()=>{
          const rect=s=>document.querySelector(s).getBoundingClientRect().toJSON();
          return {area:rect('#canvasArea'),board:rect('#artboard'),annotation:rect('#annotationLayer'),zoom:document.querySelector('#zoomResetBtn').textContent,width:canvas.width,height:canvas.height};
        });
        const {area:a,board:b,annotation:n}=m;
        assert.ok(b.left>=a.left+19&&b.right<=a.right-19,label+' 左右完整可见');
        assert.ok(b.top>=a.top+55&&b.bottom<=a.bottom-55,label+' 提示/缩放条留白');
        assert.ok(Math.max(b.width/a.width,b.height/a.height)>.78||Math.abs(b.width-m.width*8)<1,label+' 充分利用可视空间或达到800%上限');
        assert.ok(Math.abs(b.left+b.width/2-a.left-a.width/2)<1&&Math.abs(b.top+b.height/2-a.top-a.height/2)<1,label+' 居中');
        assert.ok(Math.abs(b.width/b.height-m.width/m.height)<.002,label+' 保持原图比例');
        assert.ok(Math.abs(n.width-b.width)<1&&Math.abs(n.left-b.left)<1&&Math.abs(n.top-b.top)<1,label+' 标定层对齐');
        assert.equal(parseInt(m.zoom),Math.round(b.width/m.width*100));
        checks.push({label,dpi:deviceScaleFactor,boardWidth:Math.round(b.width),zoom:m.zoom});return m;
      }
      await upload(2752,1536);
      for(const viewport of [{width:1920,height:1080},{width:2560,height:1440},{width:3840,height:2160},{width:5120,height:2880},{width:1050,height:820},{width:600,height:820}]){
        if(deviceScaleFactor!==1&&viewport.width!==1920)continue;
        await page.setViewportSize(viewport);await settle();await page.locator('#fitViewBtn').click();await settle();
        await fitCheck(`${viewport.width}x${viewport.height}`);
        if(deviceScaleFactor===1&&viewport.width===3840)await page.screenshot({path:path.join(output,'fit-4k.png')});
      }
      if(deviceScaleFactor!==1){await context.close();continue;}
      await page.setViewportSize({width:3840,height:2160});await settle();
      const expanded=await fitCheck('侧栏展开');await page.locator('#atlasSidebarClose').click();await settle();
      const collapsed=await fitCheck('侧栏收起');assert.ok(collapsed.board.width>expanded.board.width);
      await page.locator('#atlasLayersHandle').click();await settle();await fitCheck('侧栏重新展开');
      // 模拟嵌入布局变化：没有 window.resize，ResizeObserver 仍应更新适配。
      await page.locator('.app').evaluate(el=>el.style.width='75%');await settle();await fitCheck('父容器缩窄');
      await page.locator('.app').evaluate(el=>el.style.width='');await settle();await fitCheck('父容器恢复');
      for(const [width,height] of [[1600,3000],[6000,900],[320,180]]){await upload(width,height);await fitCheck(`${width}x${height}原图`);}
      await page.locator('#nativeViewBtn').click();assert.equal(await page.locator('#zoomResetBtn').textContent(),'100%');
      assert.ok(Math.abs((await page.locator('#artboard').boundingBox()).width-320)<1);
      await page.locator('#fitViewBtn').click();await fitCheck('小图放大适配');
      await upload(2752,1536);await page.setViewportSize({width:1920,height:1080});await settle();
      await page.evaluate(async()=>{slots.push({id:'01',name:'聚焦测试',meta:'manual selection',x:1100,y:500,w:420,h:480,z:1,ai:{protected_boxes:[]}});build();select(0,false);await atlasLocalHost.saveDocument();await atlasLocalEditor.reload();});
      await page.locator('#atlasSlotsHandle').click();await settle();await page.locator('.slot-copy').first().click();await settle();
      assert.equal(await page.locator('#atlasLocalPanel').isVisible(),true);
      await page.setViewportSize({width:2560,height:1440});await settle();
      assert.equal(await page.locator('#canvasArea').evaluate(el=>el.classList.contains('atlas-focus-active')),true);
      const focus=await page.evaluate(()=>({slot:document.querySelector('.hotspot.active').getBoundingClientRect().toJSON(),editor:document.querySelector('#atlasLocalPanel').getBoundingClientRect().toJSON(),area:document.querySelector('#canvasArea').getBoundingClientRect().toJSON()}));
      assert.ok(focus.editor.top>=focus.slot.bottom+12&&focus.editor.bottom<=focus.area.bottom-55);
      await page.locator('#fitViewBtn').click();await settle();await fitCheck('退出聚焦');
      assert.equal(await page.locator('#atlasLocalPanel').isVisible(),false);
      const before=(await page.locator('#artboard').boundingBox()).width;
      await page.locator('#zoomInBtn').click();assert.ok((await page.locator('#artboard').boundingBox()).width>before);
      const area=await page.locator('#canvasArea').boundingBox();await page.mouse.move(area.x+area.width/2,area.y+area.height/2);
      await page.mouse.down({button:'middle'});await page.mouse.move(area.x+area.width/2+60,area.y+area.height/2+40);await page.mouse.up({button:'middle'});
      assert.ok(await page.evaluate(()=>state.panX!==0&&state.panY!==0));
      await page.locator('#zoomResetBtn').click();await fitCheck('缩放平移后复位');
      await page.setViewportSize({width:1920,height:1080});await settle();await page.screenshot({path:path.join(output,'fit-1080p.png')});
      await context.close();
    }
    assert.deepEqual(errors,[]);fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({status:'passed',checks,pageErrors:errors},null,2));
    console.log(JSON.stringify({status:'passed',checks,pageErrors:errors}));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
