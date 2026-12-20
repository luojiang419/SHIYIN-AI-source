/* 生成只提交当前标定裁片。确认后复用原生候选、保护区和版本历史。 */
window.installAtlasTransparency = ({host,currentMask,apply,fail})=>{
  const entry=document.createElement('button');
  entry.id='atlasTransparent';
  entry.textContent='透明分层';
  document.querySelector('#atlasHideAll').after(entry);
  const panel=document.createElement('dialog');
  panel.id='atlasAlpha';
  panel.innerHTML=`
    <style>
      #atlasAlpha{width:min(490px,88vw);padding:20px;border:1px solid #475061;border-radius:16px;background:#191d26;color:#eef2ff;font:14px/1.6 system-ui}
      #atlasAlpha::backdrop{background:#080a10ad}
      #atlasAlpha section{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
      #atlasAlpha strong{flex:1;font-size:16px}
      #atlasAlpha canvas{display:block;max-width:100%;max-height:39vh;margin:14px auto;background:repeating-conic-gradient(#ccd0d6 0 25%,white 0 50%) 0/20px 20px}
      #atlasAlpha input,#atlasAlpha button,#atlasAlpha select{color:inherit;background:#303747;border:1px solid #485165;padding:8px;border-radius:7px}
      #atlasAlpha input{flex:1;min-width:120px}
      #atlasAlpha button{cursor:pointer}
      #atlasAlpha button:disabled{opacity:.45;cursor:default}
      #atlasAlpha [data-gen]{background:#4957bb}
      #atlasAlpha p{font-size:12px;color:#bcc6dc;margin:10px 0}
    </style>
    <section><strong>透明分层</strong><button data-close>关闭</button></section>
    <canvas></canvas>
    <section><select aria-label="模式"><option>提取主体</option><option>生成新元素</option></select>
    <input aria-label="图层描述" maxlength="500" placeholder="例如 只保留橙色圆形"></section>
    <p>Grsai · nano-banana-3 · 每次发送当前原图选区，生成一层，按次计费。不同元素请分别标定。</p>
    <section><button data-gen>生成透明层</button><button data-save>单层 PNG</button><button data-apply>应用到选区</button></section>
    <p role="status"></p>`;
  document.body.append(panel);
  const q=s=>panel.querySelector(s),canvas=q('canvas'),ctx=canvas.getContext('2d',{willReadFrequently:true});
  const gen=q('[data-gen]'),save=q('[data-save]'),commit=q('[data-apply]'),close=q('[data-close]');
  const status=t=>q('[role=status]').textContent=t;
  let target,revision,source,busy=false;
  function lock(value){
    busy=value;
    for(const el of panel.querySelectorAll('button,input,select'))el.disabled=value;
  }
  panel.oncancel=e=>{if(busy)e.preventDefault();};
  panel.onkeydown=e=>e.stopPropagation();
  close.onclick=()=>panel.close();
  async function load(url){
    const image=new Image();
    image.src=url;
    await image.decode();
    return image;
  }
  entry.onclick=async()=>{
    try{
      await window.AtlasLayers.flush();
      target=currentMask();
      if(!target)throw Error('请先标定并选中一个图层');
      const {id,doc,sid,slot,config}=target;
      const state=window.atlasLocalEditor.getState(id);
      revision=state.revision;
      const {x,y,w,h}=slot;
      canvas.width=w;canvas.height=h;
      ctx.globalAlpha=1;
      ctx.drawImage(await load(doc.base_url),x,y,w,h,0,0,w,h);
      source=canvas.toDataURL();
      const patch=state.layer_previews?.[sid];
      if(patch){
        const [px,py,pw,ph]=patch.context;
        ctx.clearRect(0,0,w,h);
        ctx.globalAlpha=config.opacity/100;
        ctx.drawImage(await load(patch.url),px-x,py-y,pw,ph);
        ctx.globalAlpha=1;
      }
      q('strong').textContent='透明分层 · '+sid+' · '+w+' × '+h;
      q('input').value='';
      status(patch?'当前图层预览，单层导出包含蒙版与不透明度。':'原图选区预览，生成后可检查透明区域。');
      lock(false);commit.disabled=true;save.disabled=!patch;
      panel.showModal();
    }catch(e){fail(e);}
  };
  async function json(url,options){
    const response=await fetch(url,{signal:AbortSignal.timeout(360000),...options});
    if(!response.ok)throw Error('接口请求失败 HTTP '+response.status+'，请检查 Grsai 配置及余额');
    return response.json();
  }
  async function generate(source,prompt,status){
      const model='nano-banana-3';
      status('检查 Grsai 配置…');
      const {provider}=await json('/api/runtime/image-models/grsai',{cache:'no-store'});
      if(provider?.id!=='grsai'||!provider.image_generation_ready||!provider.image_models?.includes(model))
        throw Error('请启用 Grsai 并添加 nano-banana-3，未提交任务');
      status('正在生成，请勿重复提交…');
      const data=await json('/api/online-image',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({provider_id:'grsai',model,prompt,size:'auto',n:1,auto_optimize_prompt:false,reference_images:[{url:source,kind:'image',mime:'image/png'}]})});
      if(data.provider_id!=='grsai'||data.model!==model||data.images?.length!==1)throw Error('模型或返回图片数量异常，未应用');
      return data.images[0];
  }
  window.installAtlasSplit({host,generate,load});
  gen.onclick=async()=>{
    const description=q('input').value.trim(),create=q('select').selectedIndex===1;
    if(create&&!description)return status('请描述要生成的新元素');
    const previous=[save.disabled,commit.disabled];
    lock(true);
    try{
      const prompt=(create?'参考原图构图和光线，仅生成新的独立元素：':'分图层提取，保持目标原位置、大小和细节，仅保留：')+
        (description||'主要前景主体')+'。保持画幅，输出一张独立透明图层 PNG，背景完全透明，保留真实 Alpha 和边缘半透明，禁止绘制棋盘格、底色或文字说明。';
      const url=await generate(source,prompt,status);
      const image=await load(url),w=canvas.width,h=canvas.height;
      if(Math.abs(image.width*h/(image.height*w)-1)>.06)throw Error('返回画幅与选区不符，未应用');
      const tmp=document.createElement('canvas');
      tmp.width=w;tmp.height=h;
      const g=tmp.getContext('2d');
      g.drawImage(image,0,0,w,h);
      const pixels=g.getImageData(0,0,w,h).data;
      let clear=0,visible=0;
      for(let i=3;i<pixels.length;i+=4){
        if(pixels[i]<8)clear++;
        if(pixels[i]>32)visible++;
      }
      if(Math.min(clear,visible)<w*h*.001)throw Error('未检测到有效透明背景或可见主体，已保留原图');
      ctx.clearRect(0,0,w,h);ctx.drawImage(tmp,0,0);
      status('透明区域 '+(clear*100/w/h).toFixed(1)+'% · 请检查边缘和位置，应用后可撤销。');
      lock(false);
    }catch(e){
      lock(false);[save.disabled,commit.disabled]=previous;
      status(e.message+'。未更改项目。');
    }
  };
  save.onclick=()=>{
    const a=document.createElement('a');
    a.href=canvas.toDataURL();a.download=target.sid+'-alpha.png';a.click();
  };
  commit.onclick=async()=>{
    lock(true);
    try{
      const blob=await new Promise(resolve=>canvas.toBlob(resolve));
      if(!blob)throw Error('无法编码 PNG');
      await apply(target.id,target.sid,blob,revision);
      panel.close();
    }catch(e){status(e.message);}
    finally{lock(false);}
  };
};
