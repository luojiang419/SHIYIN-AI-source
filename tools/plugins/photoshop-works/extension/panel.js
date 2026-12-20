'use strict';
const nodeRequire=window.cep_node?window.cep_node.require:require;
const fs=nodeRequire('fs'),path=nodeRequire('path'),os=nodeRequire('os'),http=nodeRequire('http');
const Bytes=nodeRequire('buffer').Buffer;
const $=s=>document.querySelector(s),statusText=t=>$('#status').textContent=t;
const connectionFile=path.join(nodeRequire('process').env.LOCALAPPDATA,'SHIYING','PhotoshopWorks','connection.json');
let connection=null,checking=false,cursor='',selected=null,working=false,epoch=0;

function request(route,body,binary,link=connection){
  return new Promise((resolve,reject)=>{
    if(!/^\/(?!\/)/.test(route))return reject(Error('无效本机路径'));
    if(!link)return reject(Error('画布尚未连接'));
    const {port,key,session}=link;
    const headers={'X-Shiying-PS':key};
    if(session)headers['X-Shiying-Session']=session;
    const payload=body?JSON.stringify(body):null;
    if(payload){headers['Content-Type']='application/json';headers['Content-Length']=Bytes.byteLength(payload);}
    const req=http.request({hostname:'127.0.0.1',port,path:route,method:body?'POST':'GET',headers},res=>{
      const chunks=[];
      res.on('data',chunk=>chunks.push(chunk));
      res.on('aborted',()=>reject(Error('连接已中断')));
      res.on('end',()=>{
        if(session&&link!==connection)return reject(Error('画布账号已切换'));
        if(res.statusCode===401||res.statusCode===409){
          if(session)connect();
          return reject(Error('请在 SHIYING 中登录账号'));
        }
        if(res.statusCode!==200)return reject(Error('画布请求失败 HTTP '+res.statusCode+'，请核对模型、余额及画布版本'));
        const data=Bytes.concat(chunks);
        try{resolve(binary?data:JSON.parse(data.toString('utf8')));}
        catch(e){reject(Error('画布响应无效'));}
      });
    });
    const timeout=!session?4000:route.startsWith('/api/works/indexed-page?')?5000:binary&&route.startsWith('/api/media-preview?')?20000:360000;
    req.setTimeout(timeout,()=>req.destroy());
    req.on('error',()=>reject(Error('无法连接画布，请检查本机端口及运行状态')));
    req.end(payload);
  });
}
function ps(fn,...args){
  return new Promise((resolve,reject)=>{
    const code=fn+'('+args.map(v=>JSON.stringify(v)).join(',')+')';
    window.__adobe_cep__.evalScript(code,r=>r&&r.indexOf('OK:')===0?resolve(r.slice(3)):reject(Error(r&&r.indexOf('ERR:')===0?r.slice(4):'Photoshop 未能执行，请关闭对话框后重试')));
  });
}
function action(fn){
  return async e=>{
    if(e)e.preventDefault();
    if(working)return;
    working=true;
    document.querySelectorAll('button,select,input').forEach(el=>el.disabled=true);
    try{await fn();}catch(err){statusText(err.message);}
    finally{working=false;document.querySelectorAll('button,select,input').forEach(el=>el.disabled=false);}
  };
}
const grid=$('#grid');
let pending=[],running=0,items=[],shown=0,query='',sync=null,loadingMore=false;
const cards=new Map();
function previewRoute(w){
  if((w.preview_url||'').startsWith('/api/media-preview?'))return w.preview_url;
  return '/api/media-preview?w=256&url='+encodeURIComponent(w.preview_source||w.url);
}
function pump(){
  while(running<3&&pending.length){
    const thumb=pending.shift();
    if(!thumb.isConnected||!thumb.near||thumb.loadingPreview||thumb.src)continue;
    thumb.loadingPreview=true;running++;
    request(thumb.route,null,true).then(bytes=>{
      if(!thumb.isConnected)return;
      thumb.objectUrl=URL.createObjectURL(new Blob([bytes]));
      thumb.src=thumb.objectUrl;
    }).catch(()=>{thumb.alt='预览不可用';}).finally(()=>{
      running--;thumb.loadingPreview=false;pump();
    });
  }
}
const observer=new IntersectionObserver(entries=>{
  for(const e of entries){
    e.target.near=e.isIntersecting;
    if(e.isIntersecting)pending.push(e.target);
  }
  pump();
},{root:grid,rootMargin:'0px 0px 130px'});
function removeCard(card){
  const thumb=card.firstChild;
  observer.unobserve(thumb);
  if(thumb.objectUrl)URL.revokeObjectURL(thumb.objectUrl);
  card.remove();
}
function clear(){
  epoch++;pending=[];sync=null;items=[];shown=0;loadingMore=false;
  cards.forEach(removeCard);cards.clear();selected=null;cursor='';
  $('#more').hidden=true;
}
function switchAccount(next,message){
  const same=connection&&next&&connection.session===next.session&&connection.key===next.key&&connection.port===next.port;
  if(same)return;
  if(connection||next){
    clear();query='';$('#query').value='';
    connection=next;
    $('#identity').textContent=next?'● '+next.account:'';
    $('#waiting').hidden=!!next;
    for(const s of ['#library','footer','#identity'])$(s).hidden=!next;
  }
  if(next)list(false);
  else{
    $('#waiting h3').textContent=message;
    statusText('等待画布 · 将自动重连');
  }
}
async function connect(){
  if(checking)return;
  checking=true;
  try{
    const cfg=JSON.parse(fs.readFileSync(connectionFile,'utf8'));
    if(!Number.isInteger(cfg.port)||cfg.port<1||cfg.port>65535||!(/^[a-f0-9]{64}$/).test(cfg.key))throw Error('连接信息不可用');
    const account=await request('/api/photoshop/session',null,false,{key:cfg.key,port:cfg.port});
    if(!account.session||!account.account)throw Error('无效账号');
    switchAccount({key:cfg.key,port:cfg.port,session:account.session,account:account.account});
  }catch(e){
    switchAccount(null,e.message==='请在 SHIYING 中登录账号'?e.message:'请启动或重启 SHIYING');
  }finally{checking=false;}
}
function render(){
  const keep=new Set(),scroll=grid.scrollTop;
  let pos=0;
  for(const w of items.slice(0,shown)){
    if(!w.url||['missing','invalid'].includes(w.resource_status))continue;
    const id=w.id||w.url,route=previewRoute(w);
    if(keep.has(id))continue;
    keep.add(id);
    let card=cards.get(id);
    if(card&&card.firstChild.route!==route){removeCard(card);card=null;}
    if(!card){
      card=document.createElement('button');
      const thumb=new Image();thumb.route=route;thumb.decoding='async';
      card.append(thumb,document.createElement('span'));
      cards.set(id,card);observer.observe(thumb);
      card.onclick=()=>{
        if(working)return;
        grid.querySelectorAll('.selected').forEach(el=>el.classList.remove('selected'));
        selected=card.work;card.classList.add('selected');statusText('已选择 '+card.title);
      };
      card.ondblclick=()=>$('#place').click();
    }
    card.work=w;card.title=w.name||w.filename||'未命名作品';
    card.lastChild.textContent=card.title;
    const active=!!selected&&(selected.id||selected.url)===id;
    if(active)selected=w;
    card.classList.toggle('selected',active);
    if(grid.children[pos]!==card)grid.insertBefore(card,grid.children[pos]||null);
    pos++;
  }
  for(const [id,card] of cards)if(!keep.has(id)){removeCard(card);cards.delete(id);}
  if(selected&&!keep.has(selected.id||selected.url))selected=null;
  grid.scrollTop=scroll;
  $('#more').hidden=shown>=items.length&&!cursor;
  if(!working&&!selected)statusText(pos?'单击选择，双击置入':'没有匹配的图片作品');
}
async function list(more){
  if(more&&loadingMore)return;
  if(!more){
    const next=$('#query').value.trim();
    if(next!==query){clear();query=next;}
    epoch++;loadingMore=false;shown=24;grid.scrollTop=0;
  }else if(shown<items.length){
    shown+=24;render();return;
  }
  const token=epoch;
  const params='media_type=image&limit=96&search='+encodeURIComponent(query);
  try{
    if(more){
      loadingMore=true;
      const page=await request('/api/works?'+params+'&cursor='+encodeURIComponent(cursor));
      if(token!==epoch)return;
      items=items.concat(page.works);cursor=page.next_cursor||'';shown+=24;render();return;
    }
    statusText(items.length?'正在更新作品…':'正在读取作品…');
    // 先读已提交的账号索引。全量文件核对在后台完成，避免阻塞选图。
    const fast=await request('/api/works/indexed-page?'+params).catch(()=>null);
    if(token!==epoch)return;
    const accept=page=>{
      items=page.works;cursor=page.next_cursor||'';render();
    };
    if(fast&&fast.works.length)accept(fast);
    if(!sync){
      const task=request('/api/works?'+params);
      sync=task;
      const done=()=>{if(sync===task)sync=null;};
      task.then(done,done);
    }
    const fresh=await sync;
    if(token===epoch&&!loadingMore&&shown<=96)accept(fresh);
  }catch(err){
    if(token===epoch&&!working)statusText(items.length?'同步失败，保留已有作品。'+err.message:err.message);
  }finally{if(token===epoch)loadingMore=false;}
}
$('#retry').onclick=connect;
window.addEventListener('focus',connect);
setInterval(connect,2500);
connect();
$('#refresh').onclick=()=>list(false);$('#more').onclick=()=>list(true);
$('#query').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)$('#refresh').click();};
function surface(w,h){return Object.assign(document.createElement('canvas'),{width:w,height:h});}
async function decode(bytes){
  const url=URL.createObjectURL(new Blob([bytes]));
  try{
    const img=new Image();
    await new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=()=>reject(Error('图片解码失败'));img.src=url;});
    const w=img.naturalWidth,h=img.naturalHeight;
    const scale=Math.min(1,4096/Math.max(w,h),Math.sqrt(8388608/(w*h)));
    const c=surface(Math.max(1,Math.floor(w*scale)),Math.max(1,Math.floor(h*scale)));
    c.originalWidth=w;c.originalHeight=h;
    const ctx=c.getContext('2d');
    ctx.imageSmoothingQuality='high';
    ctx.drawImage(img,0,0,c.width,c.height);
    return c;
  }finally{URL.revokeObjectURL(url);}
}
async function image(url){
  const route=/^\/(assets\/output|output)\//.test(url)?url:'/api/download-output?inline=1&name=work.png&url='+encodeURIComponent(url);
  return decode(await request(route,null,true));
}
function png(file,c){fs.writeFileSync(file,Bytes.from(c.toDataURL().split(',')[1],'base64'));}
async function processImage(fromLayer,split){
  const owner=connection;
  const ensureOwner=()=>{if(!owner||connection!==owner)throw Error('画布账号已变化，操作已取消');};
  ensureOwner();
  if(!fromLayer&&!selected)throw Error('请先选择一张作品');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shiying-ps-')),file=path.join(dir,'source.png');
  try{
    statusText('正在读取图像…');
    let source='',base;
    if(fromLayer){source=await ps('syExport',file);base=await decode(fs.readFileSync(file));}
    else base=await image(selected.url);
    ensureOwner();
    const original=source?source.split(',').slice(2).map(Number):[base.originalWidth,base.originalHeight];
    const scaled=original[0]!==base.width||original[1]!==base.height;
    if(scaled)statusText('已自动适配 '+base.width+' × '+base.height+'，保留原画布尺寸');
    if(!split){png(file,base);await ps('syPlace',file,original[0],original[1]);statusText('作品已置入');return;}
    const id=$('#provider').value,model=id==='grsai'?'nano-banana-3':'gemini-nano-banana-3-c';
    const cfg=(await request('/api/runtime/providers')).providers.find(p=>p.id===id);
    if(!cfg||cfg.id!==id||!cfg.image_generation_ready||!cfg.image_models.includes(model))throw Error('未启用 '+model+'，请重启新版画布并检查 API 设置');
    const w=base.width,h=base.height;
    const ratios=['1:1','2:3','3:2','3:4','4:3','4:5','5:4','9:16','16:9','21:9'];
    const ratio=s=>{const a=s.split(':');return a[0]/a[1];};
    const size=ratios.sort((a,b)=>Math.abs(Math.log(ratio(a)*h/w))-Math.abs(Math.log(ratio(b)*h/w)))[0];
    const rw=Math.ceil(Math.max(w,h*ratio(size))),rh=Math.ceil(Math.max(h,w/ratio(size)));
    const factor=Math.min(1,1536/Math.max(rw,rh)),ref=surface(Math.max(1,Math.round(rw*factor)),Math.max(1,Math.round(rh*factor)));
    const x=(rw-w)/2,y=(rh-h)/2;
    ref.getContext('2d').drawImage(base,x*factor,y*factor,w*factor,h*factor);
    statusText('香蕉 3 正在拆分，请保持当前文档及图层不变…');
    ensureOwner();
    const prompt='拆分当前图片';
    const res=await request('/api/photoshop/split',{provider_id:id,model,size,n:1,prompt,auto_optimize_prompt:false,reference_images:[{kind:'image',mime:'image/png',url:ref.toDataURL()}]});
    if(res.model!==model||res.provider_id!==id||!res.images||res.images.length!==1)throw Error('返回模型或图片数量异常，原图已保留');
    const result=await image(res.images[0]);
    if(Math.abs(result.width/result.height/ratio(size)-1)>.06)throw Error('返回比例不符，未修改原图');
    const fg=surface(w,h);
    fg.getContext('2d').drawImage(result,-x,-y,rw,rh);
    const alpha=base.getContext('2d').getImageData(0,0,w,h).data;
    let clear=0;
    for(let i=3;i<alpha.length;i+=4)if(alpha[i]<8)clear++;
    const transparent=clear>w*h*.01;
    const layers=separate(base,fg,transparent);
    const out=surface(w,h);
    layers.forEach((l,i)=>{
      out.getContext('2d').clearRect(0,0,w,h);
      out.getContext('2d').drawImage(l.img,l.x-l.img.width/2,l.y-l.img.height/2);
      png(path.join(dir,i+'.png'),out);
    });
    ensureOwner();
    const count=await ps('syImport',dir,layers.length,source,transparent,original[0],original[1]);
    statusText('已生成 '+count+' 个 PS 原生图层'+(scaled?' · 已还原至 '+original.join(' × '):''));
  }finally{
    for(const f of fs.readdirSync(dir))if(/^(source|\d+)\.png$/i.test(f))fs.unlinkSync(path.join(dir,f));
    fs.rmdirSync(dir);
  }
}
$('#place').onclick=action(()=>processImage(false,false));
$('#workSplit').onclick=action(()=>processImage(false,true));
$('#layerSplit').onclick=action(()=>processImage(true,true));
