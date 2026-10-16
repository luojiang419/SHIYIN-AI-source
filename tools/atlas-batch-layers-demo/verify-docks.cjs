/* 实际页面的悬停、点击持续展开、空白收起和图钉交互。 */
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1560,height:1050}}),errors=[];
    page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(e.message));
    await page.goto('http://127.0.0.1:8948/');await page.waitForFunction(()=>window.AtlasBatchDemo?.snapshot().layers.length===9);
    const empty=async()=>page.locator('#canvasArea').click({position:{x:12,y:100}});
    const move=async()=>{await page.mouse.move(300,115);await page.waitForTimeout(300);};
    const cases=[{name:'layers',handle:'#demoLayersHandle',panel:'.atlas-layers-panel',pin:'#demoPin'},
      {name:'queue',handle:'.atlas-queue-handle',panel:'.atlas-queue-panel',pin:'.atlas-queue-pin'}];
    for(const item of cases){
      await page.locator(item.handle).hover();await page.locator(item.panel).waitFor({state:'visible'});
      await move();await page.locator(item.panel).waitFor({state:'hidden'});
      await page.locator(item.handle).click();await move();assert.equal(await page.locator(item.panel).isVisible(),true);
      assert.equal(await page.locator(item.handle).getAttribute('aria-expanded'),'true');
      // 面板内部空位、其他控件的焦点与点击均不冒充页面空白。
      await page.locator(item.panel).locator('b').first().click();await move();assert.equal(await page.locator(item.panel).isVisible(),true);
      await page.locator('#themeSelect').focus();await move();assert.equal(await page.locator(item.panel).isVisible(),true);
      await empty();await page.locator(item.panel).waitFor({state:'hidden'});assert.equal(await page.locator(item.handle).getAttribute('aria-expanded'),'false');
      await page.locator(item.handle).click();await page.locator(item.pin).click();await empty();await move();assert.equal(await page.locator(item.panel).isVisible(),true);
      assert.equal(await page.locator(item.pin).getAttribute('aria-pressed'),'true');
      await page.locator(item.pin).click();await empty();await page.locator(item.panel).waitFor({state:'hidden'});
    }
    // 两个按钮分别点击后均可持续展开，点击空白统一收起。
    await page.locator('#demoLayersHandle').click();await page.locator('.atlas-queue-handle').click();await move();
    assert.equal(await page.locator('.atlas-layers-panel').isVisible(),true);assert.equal(await page.locator('.atlas-queue-panel').isVisible(),true);
    await empty();await page.locator('.atlas-layers-panel').waitFor({state:'hidden'});await page.locator('.atlas-queue-panel').waitFor({state:'hidden'});
    // 用真实坐标立即移动/点击，避免locator自动重试到队列关闭后掩盖透明遮挡。
    const center=async selector=>{const b=await page.locator(selector).boundingBox();return{x:b.x+b.width/2,y:b.y+b.height/2};};
    const hitAndGlow=async selector=>{const p=await center(selector);await page.mouse.move(p.x,p.y);const result=await page.locator(selector).evaluate((el,p)=>{const s=getComputedStyle(el),target=document.elementFromPoint(p.x,p.y);return{hit:el.contains(target),target:target?.id||target?.className,hover:el.matches(':hover'),outline:[s.outlineWidth,s.outlineStyle,s.outlineColor,s.outlineOffset]};},p);assert.equal(result.hit,true,selector+'被其他元素遮挡 '+JSON.stringify(result)+' '+JSON.stringify(railChecks));assert.equal(result.hover,true);assert.equal(result.outline[0],'2px');assert.equal(result.outline[1],'solid');assert.equal(result.outline[3],'2px');return result.outline;};
    const railChecks=[];
    for(const size of [{width:1560,height:1050},{width:1050,height:820}]){
      await page.setViewportSize(size);
      for(const layout of ['left','bottom']){
        await page.locator(layout==='left'?'#layoutLeftBtn':'#layoutBottomBtn').click();await page.waitForTimeout(200);
        for(const expanded of [false,true]){
          if(await page.locator('#demoInspector').isVisible()!==expanded)await page.locator('#demoInspectorToggle').click();
          await page.locator('.atlas-queue-handle').click();
          const queueGlow=await hitAndGlow('.atlas-queue-handle');
          assert.deepEqual(await hitAndGlow('#demoInspectorToggle'),queueGlow);
          const p=await center('#demoInspectorToggle');await page.mouse.click(p.x,p.y);assert.equal(await page.locator('#demoInspector').isVisible(),!expanded);
          await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
          const geometry=await page.evaluate(()=>{const a=document.querySelector('#canvasArea').getBoundingClientRect(),i=document.querySelector('#demoInspectorToggle').getBoundingClientRect(),l=document.querySelector('#demoLayersHandle').getBoundingClientRect(),v=document.querySelector('#viewControls').getBoundingClientRect();return{top:i.top,min:a.top+10,bottom:l.bottom,max:v.top-6};});assert.ok(geometry.top>=geometry.min,JSON.stringify(geometry));assert.ok(geometry.bottom<=geometry.max,JSON.stringify(geometry));
          // 属性栏切换后队列仍展开，不能挡住图层入口。
          assert.equal(await page.locator('.atlas-queue-handle').getAttribute('aria-expanded'),'true');
          assert.deepEqual(await hitAndGlow('#demoLayersHandle'),queueGlow);const l=await center('#demoLayersHandle');await page.mouse.click(l.x,l.y);
          assert.equal(await page.locator('#demoLayersHandle').getAttribute('aria-expanded'),'true');
          await page.locator('.atlas-queue-handle').click();await page.locator('.atlas-queue-pin').click();
          assert.deepEqual(await hitAndGlow('#demoInspectorToggle'),queueGlow);assert.deepEqual(await hitAndGlow('#demoLayersHandle'),queueGlow);
          await hitAndGlow('.atlas-queue-handle');await page.locator('.atlas-queue-pin').click();await empty();await move();
          railChecks.push({size,layout,inspectorInitiallyExpanded:expanded});
        }
      }
    }
    assert.deepEqual(errors,[]);console.log(JSON.stringify({status:'passed',docks:cases.map(c=>c.name),hover:true,clickHold:true,focusAndPanelClicksPreserved:true,blankDismiss:true,pinPreserved:true,bothOpen:true,queueCannotBlockRail:true,railChecks,pageErrors:errors}));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
