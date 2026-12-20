/* 拆分图层保留原项目。位图与变换分开保存，拖动时只改坐标。 */
window.installAtlasSplit=({host,generate,load})=>{
  const open=document.createElement('button');
  open.id='atlasSplit';open.className='icon-btn';open.textContent='一键拆分图层';
  open.setAttribute('aria-label','一键拆分图层');open.title='透明图片本地拆分，普通图片自动调用一次 Grsai nano-banana-3（计费）';
  document.querySelector('#cleanBtn').before(open);
  const el=id=>document.getElementById(id);
  const stack=el('atlasLayers'),dock=el('atlasLayersDock'),art=el('artboard');
  const canvas=document.createElement('canvas'),g=canvas.getContext('2d');
  canvas.id='atlasSplitSurface';canvas.tabIndex=0;canvas.hidden=true;art.append(canvas);
  const ui=document.createElement('div');
  ui.id='atlasObjectTools';ui.hidden=true;
  ui.innerHTML=`<div role="status"></div>
    <section><button data-do="up">上移</button><button data-do="down">下移</button><button data-do="copy">复制</button><button data-do="remove">删除</button></section>
    <input aria-label="图层名称" maxlength="60">
    <label>不透明度 <output></output><input type="range" min="0" max="100" data-key="opacity"></label>
    <label>缩放 <output></output><input type="range" min="5" max="400" data-key="scale"></label>
    <label>旋转 <output></output><input type="range" min="-180" max="180" data-key="angle"></label>
    <section><button data-do="cut">框选拆层</button><button data-do="single">单层 PNG</button></section>
    <section><button data-do="project">另存为项目</button><button data-do="close">返回标定图层</button></section>`;
  stack.before(ui);
  const q=s=>ui.querySelector(s);
  const entry=document.createElement('button');
  entry.textContent='一键拆分图层';entry.title=open.title;entry.id='atlasPanelSplit';
  el('atlasHideAll').after(entry);
  const reveal=()=>{
    if(el('atlasLayersHandle').getAttribute('aria-expanded')!=='true')el('atlasLayersHandle').click();
  };
  entry.onclick=()=>open.click();
  const commands={atlasLayerUndo:'undo',atlasLayerRedo:'redo',atlasExport:'export',atlasHideAll:'visibility'};
  for(const [id,action] of Object.entries(commands)){
    el(id).addEventListener('click',e=>{
      if(ui.hidden)return;
      e.preventDefault();e.stopImmediatePropagation();run(action);
    },true);
  }
  function detach(){
    if(ui.hidden)return;
    ui.hidden=canvas.hidden=true;drag=null;cut=false;
    dock.classList.remove('has-objects');art.classList.remove('has-objects');
    layers=[];undo=[];redo=[];stack.replaceChildren();canvas.width=1;
    window.AtlasLayers.refresh();window.atlasHistory?.updateButtons();
  }
  window.AtlasSplit={
    get active(){return !ui.hidden;},
    get undoCount(){return undo.length;},
    get redoCount(){return redo.length;},
    run
  };
  const status=text=>q('[role=status]').textContent=text;
  const surface=(w,h)=>Object.assign(document.createElement('canvas'),{width:w,height:h});
  const name=q('input'),sliders=[...ui.querySelectorAll('[data-key]')];
  let layers=[],index=0,undo=[],redo=[],drag,cut=false,key,db,busy=false,dirty=false;
  const current=()=>layers[index];
  const layer=(img,title,x=img.width/2,y=img.height/2)=>({img,title,x,y,opacity:100,angle:0,scale:100,visible:true});
  const snapshot=()=>({layers:layers.map(l=>({...l})),index});
  function remember(){
    undo.push(snapshot());if(undo.length>30)undo.shift();redo=[];
  }
  async function database(){
    if(db)return db;
    db=await new Promise((resolve,reject)=>{
      const r=indexedDB.open('atlas-free-layers-v1',1);
      r.onupgradeneeded=()=>r.result.createObjectStore('projects');
      r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
    });
    return db;
  }
  window.atlasKeepSplitSource=async(doc,file)=>{
    if(!/png|webp/i.test(file.type)||doc.width*doc.height>16777216)return;
    // 只缓存含透明像素的原件，普通图片沿用项目资源。
    try{
      const bitmap=await createImageBitmap(file);
      const sample=surface(bitmap.width,bitmap.height),ctx=sample.getContext('2d');
      ctx.drawImage(bitmap,0,0);bitmap.close();
      const pixels=ctx.getImageData(0,0,sample.width,sample.height).data;
      let transparent=false;
      for(let i=3;i<pixels.length;i+=4)if(pixels[i]<8){transparent=true;break;}
      sample.width=1;
      if(!transparent)return;
      await database();
      await storage(file,'source:'+doc.document_id);
    }catch{host.notify('无法缓存透明原图，请检查本机存储空间');}
  };
  function storage(value,id=key){
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('projects',value?'readwrite':'readonly'),store=tx.objectStore('projects');
      const req=value?store.put(value,id):store.get(id);
      tx.oncomplete=()=>resolve(req.result);tx.onabort=()=>reject(tx.error);
    });
  }
  const encoded=new WeakMap();
  function encode(img){
    if(!encoded.has(img))encoded.set(img,new Promise((resolve,reject)=>img.toBlob(b=>b?resolve(b):reject(Error('编码失败')))));
    return encoded.get(img);
  }
  let saving=Promise.resolve(),version=0;
  function save(){
    dirty=true;const token=++version,s=snapshot(),id=key;status('保存中…');
    saving=saving.then(async()=>{
      if(token!==version&&id===key)return;
      const items=await Promise.all(s.layers.map(async l=>({...l,img:await encode(l.img)})));
      await storage({items,index:s.index},id);
      if(token===version&&id===key){dirty=false;status('已保存 · '+layers.length+' 层');}
    }).catch(()=>status('本机保存失败，请先导出 PNG'));
  }
  // 用连通域保留真实透明边缘。小碎片合并到最近主体，限制独立对象数量。
  function separate(base,fg,transparent){
    const w=base.width,h=base.height,n=w*h,ctx=fg.getContext('2d');
    const pixels=ctx.getImageData(0,0,w,h),a=pixels.data;
    const ids=new Int32Array(n),queue=new Int32Array(n),parts=[];
    let visible=0,clear=0;
    for(let i=0;i<n;i++){
      if(a[i*4+3]<8)clear++;
      if(a[i*4+3]>32)visible++;
    }
    if(Math.min(visible,clear)<n*.0001)throw Error('没有有效的透明前景，原图已保留');
    for(let i=0;i<n;i++){
      if(ids[i]||a[i*4+3]<8)continue;
      const id=parts.length+1;
      if(id>50000)throw Error('图像碎片太多，请先裁切');
      let x=w,y=h,r=0,b=0,end=1;
      queue[0]=i;ids[i]=id;
      for(let j=0;j<end;j++){
        const k=queue[j],u=k%w,v=Math.floor(k/w);
        x=Math.min(x,u);r=Math.max(r,u);y=Math.min(y,v);b=Math.max(b,v);
        for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
          const t=k+dy*w+dx;
          if(u+dx>=0&&u+dx<w&&t>=0&&t<n&&!ids[t]&&a[4*t+3]>=8){ids[t]=id;queue[end++]=t;}
        }
      }
      parts.push({id,x,y,r,b,count:end});
    }
    parts.sort((a,b)=>b.count-a.count);
    const groups=parts.filter((p,i)=>!i||p.count>=Math.max(12,n*.0002)).slice(0,32);
    const mapping=new Int32Array(parts.length+1);
    for(const p of parts){
      let best=groups.indexOf(p);
      if(best<0){
        let distance=Infinity;
        groups.forEach((o,i)=>{
          const d=Math.max(0,o.x-p.r,p.x-o.r)**2+Math.max(0,o.y-p.b,p.y-o.b)**2;
          if(d<distance){best=i;distance=d;}
        });
        const o=groups[best];
        o.x=Math.min(o.x,p.x);o.r=Math.max(o.r,p.r);o.y=Math.min(o.y,p.y);o.b=Math.max(o.b,p.b);
      }
      mapping[p.id]=best;
    }
    const result=[];
    if(!transparent){
      // 由边界向内扩散背景颜色，避免移动后留下原主体副本。
      const bg=base.getContext('2d'),data=bg.getImageData(0,0,w,h),d=data.data;
      let end=0;
      for(let i=0;i<n;i++)if(!ids[i])queue[end++]=i;
      for(let j=0;j<end;j++){
        const k=queue[j];
        for(const t of [k-w,k+w,k%w?k-1:-1,k%w<w-1?k+1:-1]){
          if(ids[t]>0){
            ids[t]*=-1;queue[end++]=t;
            for(let c=0;c<3;c++)d[t*4+c]=d[k*4+c];
          }
        }
      }
      bg.putImageData(data,0,0);
      result.push(layer(base,'背景 · 边缘填充'));
    }
    const patches=groups.map(({x,y,r,b})=>new ImageData(r-x+1,b-y+1));
    for(let i=0;i<n;i++)if(ids[i]){
      const j=mapping[Math.abs(ids[i])],p=patches[j],o=groups[j];
      const t=((Math.floor(i/w)-o.y)*p.width+i%w-o.x)*4;
      for(let c=0;c<4;c++)p.data[t+c]=a[4*i+c];
    }
    patches.forEach((p,i)=>{
      const img=surface(p.width,p.height);img.getContext('2d').putImageData(p,0,0);
      result.push(layer(img,'对象 '+(i+1),groups[i].x+p.width/2,groups[i].y+p.height/2));
    });
    return result;
  }
  function draw(ctx,l,outline=false){
    if(!l.visible)return;
    ctx.save();ctx.translate(l.x,l.y);ctx.rotate(l.angle*Math.PI/180);ctx.scale(l.scale/100,l.scale/100);
    const {width:w,height:h}=l.img;
    if(outline){
      ctx.strokeStyle='#698aff';ctx.lineWidth=2*canvas.width/Math.max(1,canvas.clientWidth)*100/l.scale;
      ctx.strokeRect(-w/2,-h/2,w,h);
    }else{
      ctx.globalAlpha=l.opacity/100;ctx.drawImage(l.img,-w/2,-h/2);
    }
    ctx.restore();
  }
  function render(){
    g.clearRect(0,0,canvas.width,canvas.height);
    layers.forEach(l=>draw(g,l));
    if(current())draw(g,current(),true);
  }
  function controls(){
    const l=current();name.value=l?.title||'';
    for(const s of sliders){
      s.value=l?.[s.dataset.key]??0;
      s.previousElementSibling.value=s.value+(s.dataset.key==='angle'?'°':'%');
    }
  }
  function refresh(){
    render();controls();stack.replaceChildren();
    layers.forEach((l,i)=>{
      const row=document.createElement('article');
      row.className='atlas-edit-layer object-row'+(index===i?' selected':'');
      row.dataset.object=i;row.tabIndex=0;
      row.innerHTML='<div class="layer-row"><button class="eye"></button><button class="layer-thumb"></button><div class="layer-copy"><b></b><small></small></div><button class="layer-delete" title="删除图层">×</button></div>';
      const eye=row.querySelector('.eye'),thumb=surface(40,40),ctx=thumb.getContext('2d');
      const k=38/Math.max(l.img.width,l.img.height),w=l.img.width*k,h=l.img.height*k;
      ctx.drawImage(l.img,(40-w)/2,(40-h)/2,w,h);
      row.querySelector('.layer-thumb').append(thumb);
      row.querySelector('b').textContent=l.title;
      row.querySelector('small').textContent=l.opacity+'% · '+l.scale+'% · '+l.angle+'°';
      eye.textContent=l.visible?'◉':'○';eye.title=l.visible?'隐藏图层':'显示图层';
      row.onclick=e=>{
        e.stopPropagation();index=i;
        if(e.target.closest('.layer-delete'))return run('remove');
        if(e.target===eye){remember();l.visible=!l.visible;save();}
        refresh();
      };
      stack.prepend(row);
    });
    window.atlasHistory?.updateButtons();
    el('atlasLayerCount').textContent=layers.length;
    el('atlasLayerUndo').disabled=!undo.length;el('atlasLayerRedo').disabled=!redo.length;
    el('atlasHideAll').textContent=layers.some(l=>l.visible)?'全部隐藏':'全部显示';
    q('[data-do=cut]').classList.toggle('chosen',cut);
    canvas.style.cursor=cut?'crosshair':'move';
  }
  function position(e){
    const r=canvas.getBoundingClientRect();
    return {x:(e.clientX-r.left)*canvas.width/r.width,y:(e.clientY-r.top)*canvas.height/r.height};
  }
  function hit(l,p){
    if(!l.visible||!l.opacity)return false;
    const a=l.angle*Math.PI/180,x=(p.x-l.x)*100/l.scale,y=(p.y-l.y)*100/l.scale;
    const u=Math.floor(x*Math.cos(a)+y*Math.sin(a)+l.img.width/2),v=Math.floor(y*Math.cos(a)-x*Math.sin(a)+l.img.height/2);
    return u>=0&&v>=0&&u<l.img.width&&v<l.img.height&&l.img.getContext('2d').getImageData(u,v,1,1).data[3]>8;
  }
  canvas.onpointerdown=e=>{
    if(e.button||drag||busy)return;
    e.stopPropagation();canvas.focus({preventScroll:true});
    const p=position(e);
    if(!cut){
      const picked=layers.findLastIndex(l=>hit(l,p));
      if(picked<0)return;
      index=picked;
    }
    drag={...p,startX:current().x,startY:current().y,id:e.pointerId};
    canvas.setPointerCapture(e.pointerId);refresh();
    stack.querySelector(".selected")?.scrollIntoView({block:"nearest"});
  };
  canvas.onpointermove=e=>{
    if(drag?.id!==e.pointerId)return;
    const p=position(e),dx=p.x-drag.x,dy=p.y-drag.y;
    if(cut){
      render();g.lineWidth=2*canvas.width/canvas.clientWidth;g.strokeStyle='#36e6dd';g.strokeRect(drag.x,drag.y,dx,dy);return;
    }
    if(!drag.moved){remember();drag.moved=true;}
    current().x=Math.round(drag.startX+dx);current().y=Math.round(drag.startY+dy);render();
  };
  canvas.onpointerup=canvas.onpointercancel=e=>{
    if(drag?.id!==e.pointerId)return;
    if(cut&&e.type==='pointerup'){
      const p=position(e),x=Math.floor(Math.min(drag.x,p.x)),y=Math.floor(Math.min(drag.y,p.y));
      const w=Math.round(Math.abs(p.x-drag.x)),h=Math.round(Math.abs(p.y-drag.y));
      if(w>1&&h>1&&current().visible){
        const rest=surface(canvas.width,canvas.height),ctx=rest.getContext('2d');
        draw(ctx,{...current(),opacity:100});
        const piece=ctx.getImageData(x,y,w,h);
        if(piece.data.some((v,i)=>i%4===3&&v)){
          remember();
          const img=surface(w,h);img.getContext('2d').putImageData(piece,0,0);ctx.clearRect(x,y,w,h);
          const l=current();
          layers[index]={...layer(rest,l.title),opacity:l.opacity};
          layers.splice(++index,0,{...layer(img,'选区',x+w/2,y+h/2),opacity:l.opacity});
          drag.moved=true;
        }else status('框内没有当前图层的像素');
      }
      cut=false;
    }
    if(drag.moved)save();drag=null;refresh();
  };
  for(const s of sliders){
    s.oninput=()=>{
      if(!s.editing){remember();s.editing=true;}
      current()[s.dataset.key]=Number(s.value);controls();render();
    };
    s.onchange=()=>{s.editing=false;refresh();save();};
  }
  name.onchange=()=>{remember();current().title=name.value.trim()||'未命名';refresh();save();};
  canvas.onkeydown=ui.onkeydown=e=>{
    e.stopPropagation();
    if(e.target.tagName==='INPUT'||busy)return;
    const d={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
    if(d){e.preventDefault();remember();current().x+=d[0];current().y+=d[1];refresh();save();}
  };
  ui.onclick=e=>run(e.target.dataset.do);
  async function run(action){
    if(!action||busy||ui.hidden)return;
    if(action==='visibility'){
      remember();const show=!layers.some(l=>l.visible);
      layers.forEach(l=>l.visible=show);refresh();save();return;
    }
    if(action==='close'){
      await saving;
      if(dirty&&!confirm('保存失败，仍要返回标定图层吗？'))return;
      detach();return;
    }
    if(['single','export','project'].includes(action)){
      const out=surface(canvas.width,canvas.height),ctx=out.getContext('2d');
      (action==='single'?[{...current(),visible:true}]:layers).forEach(l=>draw(ctx,l));
      if(action==='project'){
        await saving;
        if(dirty)return status('分层保存失败，请先导出 PNG');
        const transfer=new DataTransfer();
        transfer.items.add(new File([await encode(out)],'图层合成.png',{type:'image/png'}));
        const input=document.querySelector('#templateInput');
        if(input.disabled)return status('请等待当前项目操作完成');
        input.files=transfer.files;
        detach();
        input.dispatchEvent(new Event('change',{bubbles:true}));
        return;
      }
      const a=document.createElement('a');a.download=(action==='single'?current().title:'atlas-layers')+'.png';
      a.href=URL.createObjectURL(await encode(out));a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);return;
    }
    if(action==='cut'){cut=!cut;refresh();return;}
    if(action==='undo'||action==='redo'){
      const from=action==='undo'?undo:redo,to=from===undo?redo:undo;
      if(!from.length)return;
      to.push(snapshot());({layers,index}=from.pop());
    }else{
      if(action==='remove'&&layers.length===1)return status('至少保留一个图层');
      remember();
      if(action==='copy'){
        layers.splice(index+1,0,{...current(),title:current().title+' 副本',x:current().x+12,y:current().y+12});
        index++;
      }
      if(action==='remove'){layers.splice(index,1);index=Math.max(0,index-1);}
      if(action==='up'||action==='down'){
        const next=Math.min(layers.length-1,Math.max(0,index+(action==='up'?1:-1)));
        [layers[index],layers[next]]=[layers[next],layers[index]];index=next;
      }
    }
    refresh();save();
  };
  open.onclick=()=>activate(false);
  let observed='';
  function restore(){
    const id=host.getDocument()?.document_id||'';
    if(id===observed)return;
    observed=id;
    detach();
    if(id&&!busy)activate(true);
  }
  document.addEventListener('atlas-document-changed',restore);
  queueMicrotask(restore);
  async function activate(automatic){
    const doc=host.getDocument();
    if(!doc)return host.notify('请先打开设计图');
    if(!ui.hidden){reveal();return;}
    if(busy)return;
    busy=true;open.disabled=true;open.textContent='正在拆分…';
    try{
      await saving;
      if(!automatic)await window.AtlasLayers.flush();
      if(host.getDocument()?.document_id!==doc.document_id)return;
      key=doc.document_id;cut=false;undo=[];redo=[];dirty=false;
      const w=doc.width,h=doc.height;
      if(automatic&&w*h>16777216)return;
      if(w*h>16777216)throw Error('图层拆分支持最多 1600 万像素，请先缩小图片');
      await database();
      const saved=await storage();
      if(automatic&&!saved)return;
      canvas.width=w;canvas.height=h;
      if(saved){
        layers=await Promise.all(saved.items.map(async item=>{
          const bitmap=await createImageBitmap(item.img),img=surface(bitmap.width,bitmap.height);
          img.getContext('2d').drawImage(bitmap,0,0);bitmap.close();encoded.set(img,item.img);return {...item,img};
        }));
        index=saved.index;status('已恢复 · '+layers.length+' 层');
      }else{
        const base=surface(w,h),ctx=base.getContext('2d');
        const state=window.atlasLocalEditor.getState(key);
        const composite=Object.keys(state?.active||{}).length&&state.output_url;
        const file=!composite&&await storage(null,'source:'+key);
        const image=file?await createImageBitmap(file):await load(composite||doc.base_url);
        ctx.drawImage(image,0,0,w,h);image.close?.();
        const pixels=ctx.getImageData(0,0,w,h).data;
        let clear=0;
        for(let i=3;i<pixels.length;i+=4)if(pixels[i]<8)clear++;
        const transparent=clear>=w*h*.0001;
        let fg=base;
        if(!transparent){
          const url=await generate(base.toDataURL(),'整图分图层。抠出所有独立前景主体与装饰元素，保持每个物体在原画布的位置、比例、色彩和细节，移除背景，物体之间完全透明。返回单张原构图 RGBA PNG，真实 Alpha，不要棋盘格、阴影底板、标注或拼贴。',msg=>host.notify(msg));
          const image=await load(url);
          if(Math.abs(image.width*h/(image.height*w)-1)>.06)throw Error('返回画幅不符，原图已保留');
          fg=surface(w,h);fg.getContext('2d').drawImage(image,0,0,w,h);
        }
        layers=separate(base,fg,transparent);index=layers.length-1;save();
      }
      if(host.getDocument()?.document_id!==key)return host.notify('拆分已完成，请在原项目查看图层');
      if(!automatic)window.AtlasWorkspace.showComposite();
      dock.classList.add('has-objects');art.classList.add('has-objects');
      ui.hidden=canvas.hidden=false;reveal();refresh();
    }catch(e){host.notify('拆分失败：'+e.message);}
    finally{
      busy=false;open.disabled=false;open.textContent='一键拆分图层';
      if(observed&&observed!==doc.document_id)activate(true);
    }
  };
};
