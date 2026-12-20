'use strict';
const nodeRequire=window.cep_node?window.cep_node.require:require;
const fs=nodeRequire('fs'),path=nodeRequire('path'),os=nodeRequire('os'),http=nodeRequire('http');
const Bytes=nodeRequire('buffer').Buffer;
const $=s=>document.querySelector(s),statusText=t=>$('#status').textContent=t;
let cookie='',port=7777,cursor='',selected=null,working=false,epoch=0;
const urls=[];
function request(route,body,binary){
  return new Promise((resolve,reject)=>{
    if(!/^\/(?!\/)/.test(route))return reject(Error('无效本机路径'));
    const headers={Cookie:cookie};
    const payload=body?JSON.stringify(body):null;
    if(payload){headers['Content-Type']='application/json';headers['Content-Length']=Bytes.byteLength(payload);}
    const req=http.request({hostname:'127.0.0.1',port,path:route,method:body?'POST':'GET',headers},res=>{
      const chunks=[];
      res.on('data',chunk=>chunks.push(chunk));
      res.on('aborted',()=>reject(Error('连接已中断')));
      res.on('end',()=>{
        if(res.statusCode===401)return reject(Error('请检查账号密码或重新登录'));
        if(res.statusCode!==200)return reject(Error('画布请求失败 HTTP '+res.statusCode+'，请核对模型、余额及画布版本'));
        if(route==='/api/account/login'){
          cookie=(res.headers['set-cookie']||[]).map(c=>c.split(';')[0]).filter(c=>!c.endsWith('=')&&!c.endsWith('=""')).join('; ');
        }
        const data=Bytes.concat(chunks);
        try{resolve(binary?data:JSON.parse(data.toString('utf8')));}
        catch(e){reject(Error('画布响应无效'));}
      });
    });
    req.setTimeout(360000,()=>req.destroy());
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
function clear(){
  epoch++;urls.splice(0).forEach(url=>URL.revokeObjectURL(url));
  $('#grid').textContent='';selected=null;cursor='';
}
function connected(on){
  $('#login').hidden=on;
  for(const s of ['#library','footer','#signout'])$(s).hidden=!on;
}
async function list(more){
  if(!more)clear();
  statusText('正在读取作品…');
  const token=epoch;
  const res=await request('/api/works?media_type=image&limit=24&search='+encodeURIComponent($('#query').value)+'&cursor='+encodeURIComponent(cursor));
  cursor=res.next_cursor||'';$('#more').hidden=!cursor;
  for(const w of res.works){
    if(!w.url||['missing','invalid'].includes(w.resource_status))continue;
    const card=document.createElement('button'),thumb=new Image();
    const title=w.name||w.filename||'未命名作品';
    card.title=title;card.append(thumb,document.createTextNode(title));$('#grid').append(card);
    card.onclick=()=>{
      if(working)return;
      $('#grid').querySelectorAll('.selected').forEach(el=>el.classList.remove('selected'));
      selected=w;card.classList.add('selected');statusText('已选择 '+title);
    };
    card.ondblclick=()=>$('#place').click();
    request('/api/media-preview?w=256&url='+encodeURIComponent(w.url),null,true).then(bytes=>{
      if(token!==epoch)return;
      thumb.src=URL.createObjectURL(new Blob([bytes]));urls.push(thumb.src);
    }).catch(()=>{thumb.alt='预览不可用';});
  }
  statusText($('#grid').children.length?'单击选择，双击置入':'没有匹配的图片作品');
}
$('form').onsubmit=action(async()=>{
  port=Number($('#port').value);
  const password=$('#password').value;$('#password').value='';
  await request('/api/account/login',{account:$('#account').value.trim(),password});
  localStorage.setItem('syPort',String(port));connected(true);await list(false);
});
$('#port').value=localStorage.getItem('syPort')||7777;
$('#signout').onclick=action(async()=>{
  try{await request('/api/account/logout',{});}finally{cookie='';clear();connected(false);statusText('已退出');}
});
$('#refresh').onclick=action(()=>list(false));$('#more').onclick=action(()=>list(true));
$('#query').onkeydown=e=>{if(e.key==='Enter')$('#refresh').click();};
function surface(w,h){return Object.assign(document.createElement('canvas'),{width:w,height:h});}
async function decode(bytes){
  const url=URL.createObjectURL(new Blob([bytes]));
  try{
    const img=new Image();
    await new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=()=>reject(Error('图片解码失败'));img.src=url;});
    if(img.width*img.height>16777216)throw Error('图片超过 1600 万像素，请先缩小');
    const c=surface(img.width,img.height);c.getContext('2d').drawImage(img,0,0);return c;
  }finally{URL.revokeObjectURL(url);}
}
async function image(url){
  const route=/^\/(assets|output|api)\//.test(url)?url:'/api/download-output?inline=1&name=work.png&url='+encodeURIComponent(url);
  return decode(await request(route,null,true));
}
function png(file,c){fs.writeFileSync(file,Bytes.from(c.toDataURL().split(',')[1],'base64'));}
async function processImage(fromLayer,split){
  if(!fromLayer&&!selected)throw Error('请先选择一张作品');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shiying-ps-')),file=path.join(dir,'source.png');
  try{
    statusText('正在读取图像…');
    let source='',base;
    if(fromLayer){source=await ps('syExport',file);base=await decode(fs.readFileSync(file));}
    else base=await image(selected.url);
    if(!split){png(file,base);await ps('syPlace',file);statusText('作品已置入');return;}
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
    const prompt='整图分图层。抠出所有独立前景主体与装饰元素，保持每个物体在原画布的位置、比例、色彩和细节，移除背景，物体之间完全透明。返回单张原构图 RGBA PNG，真实 Alpha，不要棋盘格、阴影底板、标注或拼贴。';
    const res=await request('/api/online-image',{provider_id:id,model,size,n:1,prompt,auto_optimize_prompt:false,reference_images:[{kind:'image',mime:'image/png',url:ref.toDataURL()}]});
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
    layers.forEach((l,i)=>{
      const out=surface(w,h);
      out.getContext('2d').drawImage(l.img,l.x-l.img.width/2,l.y-l.img.height/2);
      png(path.join(dir,i+'.png'),out);
    });
    const count=await ps('syImport',dir,layers.length,source,transparent);
    statusText('已生成 '+count+' 个 PS 原生图层');
  }finally{
    for(const f of fs.readdirSync(dir))if(/^(source|\d+)\.png$/i.test(f))fs.unlinkSync(path.join(dir,f));
    fs.rmdirSync(dir);
  }
}
$('#place').onclick=action(()=>processImage(false,false));
$('#workSplit').onclick=action(()=>processImage(false,true));
$('#layerSplit').onclick=action(()=>processImage(true,true));
