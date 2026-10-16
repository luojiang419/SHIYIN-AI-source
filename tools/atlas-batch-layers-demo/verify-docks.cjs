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
    assert.deepEqual(errors,[]);console.log(JSON.stringify({status:'passed',docks:cases.map(c=>c.name),hover:true,clickHold:true,focusAndPanelClicksPreserved:true,blankDismiss:true,pinPreserved:true,bothOpen:true,pageErrors:errors}));
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
