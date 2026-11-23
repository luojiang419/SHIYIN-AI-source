// 正式HTTP接口 + 实际WebGL/2D渲染：慢保存、连续拖动、像素保护和最终落盘一致。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
(async()=>{
  const fallback=!!process.env.ATLAS_PREVIEW_NO_WEBGL;
  const browser=await chromium.launch({headless:true,args:fallback?['--disable-webgl']:[]});
  try{
    const page=await browser.newPage({viewport:{width:1560,height:1050}}),errors=[],failures=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('response',response=>{if(response.url().includes('/api/atlas/')&&response.status()>=400)failures.push([response.status(),response.url()]);});
    await page.goto(process.env.ATLAS_TEST_URL||'http://127.0.0.1:8950/');
    await page.waitForFunction(()=>AtlasLayers?.snapshot().configs.length===9);
    const source=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=160;c.height=120;const ctx=c.getContext('2d');ctx.fillStyle='#203040';ctx.fillRect(0,0,160,120);return c.toDataURL().split(',')[1];});
    await page.locator('#templateInput').setInputFiles({name:'preview.png',mimeType:'image/png',buffer:Buffer.from(source,'base64')});
    await page.waitForFunction(()=>atlasLocalHost.getSlots().length===0&&!document.querySelector('#templateInput').disabled);
    await page.evaluate(async()=>{
      slots.push({id:'01',name:'前景',meta:'scene',x:10,y:10,w:90,h:90,z:1,ai:{protected_boxes:[[55,35,3,3]]}},
        {id:'02',name:'叠加',meta:'scene',x:50,y:30,w:90,h:70,z:2,ai:{protected_boxes:[]}});
      state.selected=0;build();select(0,false);const doc=await atlasLocalHost.saveDocument();
      const api=async(path,method,body)=>{const response=await fetch('/api/atlas/documents/'+doc.document_id+'/local'+path,{method,body:body instanceof FormData?body:JSON.stringify(body),headers:body instanceof FormData?{}:{'Content-Type':'application/json'}});if(!response.ok)throw Error(await response.text());return response.json();};
      const ids=[];
      for(const s of slots){const c=document.createElement('canvas');c.width=s.w;c.height=s.h;const ctx=c.getContext('2d');ctx.fillStyle=s.id==='01'?'#f02040':'#2040f0';ctx.fillRect(0,0,c.width,c.height);const form=new FormData();form.append('image',await new Promise(resolve=>c.toBlob(resolve)),'patch.png');form.append('expected_revision',0);ids.push((await api('/layers/SLOT_'+s.id+'/import','POST',form)).id);}
      let value=await api('/layers/apply','POST',{expected_revision:0,candidate_ids:ids});
      const mask=document.createElement('canvas');mask.width=90;mask.height=90;const ctx=mask.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,90,90);ctx.fillStyle='black';ctx.fillRect(12,12,5,5);ctx.fillStyle='rgb(128,128,128)';ctx.fillRect(25,25,8,8);
      const form=new FormData();form.append('image',await new Promise(resolve=>mask.toBlob(resolve)),'mask.png');form.append('expected_revision',value.revision);
      value=await api('/layers/SLOT_01/mask','POST',form);atlasLocalEditor.acceptState(doc.document_id,value);
    });
    await page.waitForFunction(()=>AtlasLayers.snapshot().preview?.ready);
    assert.equal(await page.evaluate(()=>AtlasLayers.snapshot().preview.mode),fallback?'canvas2d':'webgl');
    await page.locator('#atlasLayersHandle').click();await page.waitForFunction(()=>document.querySelector('#atlasSharedSidebar').dataset.moving!=='true');
    const slider=page.locator('[data-id="SLOT_01"] input[type=range]');
    let writes=0,delayed=true;
    await page.route('**/local/layers',async route=>{if(route.request().method()==='PUT'){writes++;if(delayed)await new Promise(resolve=>setTimeout(resolve,1100));}await route.continue();});
    const changed=await slider.evaluate(async el=>{
      el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
      const times=[],read=()=>{const c=document.createElement('canvas'),src=document.querySelector('#atlasLayerPreview');c.width=src.width;c.height=src.height;const ctx=c.getContext('2d');ctx.drawImage(src,0,0);return [...ctx.getImageData(30,20,1,1).data];};
      const before=read();let last=performance.now();
      for(let i=0;i<24;i++){el.value=String(90-i*3);el.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(requestAnimationFrame);times.push(performance.now()-last);last=performance.now();}
      el.value='20';el.dispatchEvent(new Event('input',{bubbles:true}));await new Promise(requestAnimationFrame);
      return {before,after:read(),frames:times,draws:AtlasLayers.snapshot().preview.draws};
    });
    assert.notDeepEqual(changed.before,changed.after);assert.equal(writes,0);
    await slider.dispatchEvent('change');await page.waitForFunction(()=>AtlasLayers.snapshot().pending===1);
    await slider.evaluate(el=>{el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));el.value='65';el.dispatchEvent(new Event('input',{bubbles:true}));});
    await page.waitForFunction(()=>atlasLocalEditor.getState().layers.SLOT_01.opacity===20);
    assert.equal(await slider.inputValue(),'65');assert.equal(await page.evaluate(()=>AtlasLayers.snapshot().configs.find(c=>c.slot_id==='SLOT_01').opacity),65);
    await slider.dispatchEvent('pointercancel');await page.waitForFunction(()=>AtlasLayers.snapshot().pending===0&&atlasLocalEditor.getState().layers.SLOT_01.opacity===65);
    assert.equal(writes,2);delayed=false;
    const parity=await page.evaluate(async()=>{
      await new Promise(requestAnimationFrame);const preview=document.querySelector('#atlasLayerPreview'),img=new Image();img.src=atlasLocalEditor.getState().output_url;await img.decode();
      const a=document.createElement('canvas'),b=document.createElement('canvas');a.width=b.width=160;a.height=b.height=120;
      a.getContext('2d').drawImage(preview,0,0);b.getContext('2d').drawImage(img,0,0);const x=a.getContext('2d').getImageData(0,0,160,120).data,y=b.getContext('2d').getImageData(0,0,160,120).data;
      let maximum=0;for(let i=0;i<x.length;i++)maximum=Math.max(maximum,Math.abs(x[i]-y[i]));
      const pixel=(px,py)=>[...a.getContext('2d').getImageData(px,py,1,1).data];return {maximum,protected:pixel(55,35),hole:pixel(23,23),outside:pixel(0,0),overlap:pixel(70,50)};
    });
    assert.ok(parity.maximum<=2,JSON.stringify(parity));for(const key of ['protected','hole','outside'])assert.deepEqual(parity[key],[32,48,64,255]);assert.deepEqual(parity.overlap,[32,64,240,255]);
    await page.locator('[data-id="SLOT_01"] [data-action=up]').click();await page.waitForFunction(()=>AtlasLayers.snapshot().pending===0);
    const reordered=await page.evaluate(async()=>{
      await new Promise(requestAnimationFrame);const c=document.createElement('canvas');c.width=160;c.height=120;const ctx=c.getContext('2d');ctx.drawImage(document.querySelector('#atlasLayerPreview'),0,0);return [...ctx.getImageData(70,50,1,1).data];
    });assert.notDeepEqual(reordered,parity.overlap);
    await page.reload();await page.waitForFunction(()=>AtlasLayers.snapshot().preview?.ready&&atlasLocalEditor.getState().layers.SLOT_01.opacity===65);
    assert.deepEqual(errors,[]);assert.deepEqual(failures,[]);
    let large=null;
    if(!fallback){
      large=await page.evaluate(async()=>{
        const art=document.createElement('div');art.style.cssText='position:fixed;left:0;top:0;width:960px;height:540px';document.body.append(art);
        const preview=createAtlasLayerPreview(art),source=document.createElement('canvas');source.width=3840;source.height=2160;source.getContext('2d').fillRect(0,0,3840,2160);
        const patches={},configs=[];
        for(let i=0;i<24;i++){const c=document.createElement('canvas');c.width=c.height=600;const ctx=c.getContext('2d'),gradient=ctx.createLinearGradient(0,0,600,600);gradient.addColorStop(0,`hsl(${i*15} 80% 60%)`);gradient.addColorStop(1,'#345678');ctx.fillStyle=gradient;ctx.fillRect(0,0,600,600);const sid='SLOT_'+String(i+1).padStart(2,'0');patches[sid]={url:c.toDataURL(),context:[i%6*600,Math.floor(i/6)*500,600,600]};configs.push({slot_id:sid,opacity:100,visible:true});}
        await preview.update({document_id:'performance',base_url:source.toDataURL(),width:3840,height:2160},{layer_previews:patches},configs);
        const times=[];let last=performance.now();for(let i=0;i<30;i++){configs[10].opacity=i*3;preview.paint(configs);await new Promise(requestAnimationFrame);times.push(performance.now()-last);last=performance.now();}
        const gl=art.querySelector('canvas').getContext('webgl'),extension=gl.getExtension('WEBGL_debug_renderer_info');times.sort((a,b)=>a-b);
        const result={size:[3840,2160],layers:24,frames:30,frameP95Ms:times[Math.floor(times.length*.95)],renderer:extension?gl.getParameter(extension.UNMASKED_RENDERER_WEBGL):'WebGL',ready:preview.snapshot().ready};preview.reset();art.remove();return result;
      });assert.equal(large.ready,true);
    }
    const sorted=[...changed.frames].sort((a,b)=>a-b);
    console.log(JSON.stringify({status:'passed',renderer:fallback?'canvas2d':'webgl',dragFrames:24,frameP95Ms:sorted[Math.floor(sorted.length*.95)],large,writesDuringDrag:0,totalOpacityWrites:2,newDragSurvivesOldResponse:true,maximumPixelDifference:parity.maximum,maskHoleAndProtection:true,overlapAndOrder:true,persistedAfterReload:true,pageErrors:errors,apiFailures:failures}));
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
