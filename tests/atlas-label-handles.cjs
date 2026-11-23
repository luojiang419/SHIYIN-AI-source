// 正式页面：标定编号避开四角控制点，缩放后仍能命中并拖动控制点。
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs/promises');
const {chromium}=require('playwright');
(async()=>{
  const browser=await chromium.launch({headless:true});
  try{
    const page=await browser.newPage({viewport:{width:1560,height:1050},reducedMotion:'reduce'}),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(process.env.ATLAS_TEST_URL||'http://127.0.0.1:8957/');
    await page.waitForFunction(()=>window.atlasLocalHost?.getDocument());
    await page.locator('#templateInput').setInputFiles(path.resolve('atlas-reconstruct-vision/atlas-architecture-package/reference.jpg'));
    await page.waitForFunction(()=>slots.length===0&&!document.querySelector('#templateInput').disabled);
    await page.evaluate(()=>{
      slots.push({id:'04',key:'label-check',name:'编号避让',meta:'scene',x:200,y:180,w:220,h:410,z:1,anchor:'中心锚点',ai:{protected_boxes:[]}});
      state.selected=0;build();select(0,false);
    });
    const results=[];
    for(const zoom of [0.6,1,2]){
      await page.evaluate(zoom=>{state.zoom=zoom;state.panX=0;state.panY=0;applyView();},zoom);
      const geometry=await page.locator('.hotspot.active').evaluate(hot=>{
        const badge=hot.querySelector('.badge').getBoundingClientRect();
        return [...hot.querySelectorAll('.resize-handle')].map(handle=>{
          const r=handle.getBoundingClientRect();
          return {corner:handle.dataset.corner,overlap:Math.min(badge.right,r.right)>Math.max(badge.left,r.left)&&Math.min(badge.bottom,r.bottom)>Math.max(badge.top,r.top),hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===handle};
        });
      });
      for(const item of geometry){assert.equal(item.overlap,false,JSON.stringify({zoom,...item}));assert.equal(item.hit,true,JSON.stringify({zoom,...item}));}
      results.push({zoom,geometry});
    }
    // 小标定框与缩小视图中，编号应移至框外，而非反过来盖住控制点。
    const small=await page.evaluate(()=>{
      slots[0].w=30;slots[0].h=35;build();
      const hot=document.querySelector('.hotspot.active'),badge=hot.querySelector('.badge').getBoundingClientRect();
      const disjoint=[...hot.querySelectorAll('.resize-handle')].every(el=>{const r=el.getBoundingClientRect();return Math.min(badge.right,r.right)<=Math.max(badge.left,r.left)||Math.min(badge.bottom,r.bottom)<=Math.max(badge.top,r.top);});
      slots[0].w=220;slots[0].h=410;build();return disjoint;
    });
    assert.equal(small,true);
    await page.evaluate(()=>resetView());
    const before=await page.evaluate(()=>({x:slots[0].x,y:slots[0].y,w:slots[0].w,h:slots[0].h}));
    const box=await page.locator('.hotspot.active .resize-handle.nw').boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();
    await page.mouse.move(box.x+box.width/2+12,box.y+box.height/2+12,{steps:5});await page.mouse.up();
    const after=await page.evaluate(()=>({x:slots[0].x,y:slots[0].y,w:slots[0].w,h:slots[0].h}));
    assert.ok(after.x>before.x&&after.y>before.y&&after.w<before.w&&after.h<before.h);
    assert.equal(await page.locator('.hotspot.active .badge').textContent(),'04');
    await fs.mkdir('.codex-tmp/atlas-label-handles',{recursive:true});
    await page.screenshot({path:'.codex-tmp/atlas-label-handles/desktop.png'});
    assert.deepEqual(errors,[]);console.log(JSON.stringify({passed:true,results,before,after,errors}));
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
