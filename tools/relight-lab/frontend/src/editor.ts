import './style.css';
import {createRenderer, defaults, type Settings} from './renderer';

const $ = <T extends HTMLElement>(id:string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('preview');
const light = $<HTMLButtonElement>('light');
const save = $<HTMLButtonElement>('save');
const loading = $('loading');
const color = $<HTMLInputElement>('color');
const origin = location.origin;
let settings:Settings = structuredClone(defaults);
let renderer:Awaited<ReturnType<typeof createRenderer>>|undefined;
let mode=0, sourceUrl='', busy=false, disposed=false, frame=0;
let size=[1,1], sequence=0;
const controls = [
  ['intensity','灯光强度',0,6,0.01],['lightZ','前后距离',-0.65,1.65,0.01],
  ['exposure','环境亮度',0,1.5,0.01],['relief','立体感',0,2,0.01],
  ['specular','高光',0,1,0.01],['shadow','阴影',0,1,0.01],['occlusion','环境遮蔽',0,1,0.01],
] as const;
$('controls').innerHTML=controls.map(([key,label,min,max,step])=>`<label class="slider-label">${label}<output data-value="${key}"></output><input id="${key}" type="range" min="${min}" max="${max}" step="${step}" /></label>`).join('');
function send(type:string, data:object={}) {parent.postMessage({type,sourceUrl,...data},origin);}
function syncControls(){
  color.value=settings.color;
  for(const [key] of controls){$<HTMLInputElement>(key).value=String(settings[key]);document.querySelector(`[data-value="${key}"]`)!.textContent=settings[key].toFixed(2);}
  light.style.left=`${settings.lightPosition[0]*100}%`;
  light.style.top=`${settings.lightPosition[1]*100}%`;
  light.style.setProperty('--light-color',settings.color);
  light.hidden=mode!==0;
}
function draw(){
  if(!renderer || disposed) return;
  const wrap=canvas.parentElement!.parentElement!;
  const fit=Math.min((wrap.clientWidth-52)/size[0],(wrap.clientHeight-24)/size[1]);
  stage.style.width=`${Math.max(1,size[0]*fit)}px`;
  stage.style.height=`${Math.max(1,size[1]*fit)}px`;
  const scale=Math.min(1,1400/size[0],1400/size[1],Math.max(0.001,fit)*devicePixelRatio);
  canvas.width=Math.max(1,Math.round(size[0]*scale));canvas.height=Math.max(1,Math.round(size[1]*scale));
  renderer.render(settings,mode);
}
function update(persist=true){
  syncControls();
  if(!frame) frame=requestAnimationFrame(()=>{frame=0;draw();});
  if(persist) send('relight:settings',{settings});
}
for(const [key] of controls) $<HTMLInputElement>(key).oninput=event=>{settings[key]=Number((event.target as HTMLInputElement).value);update();};
color.oninput=()=>{settings.color=color.value;update();};
let dragging:number|null=null;
function place(event:PointerEvent){
  const r=canvas.getBoundingClientRect();
  settings.lightPosition=[Math.max(0,Math.min(1,(event.clientX-r.left)/r.width)),Math.max(0,Math.min(1,(event.clientY-r.top)/r.height))];update();
}
const stage=canvas.parentElement!;
stage.onpointerdown=event=>{if(!renderer||busy||mode!==0)return;event.preventDefault();dragging=event.pointerId;stage.setPointerCapture(event.pointerId);place(event);};
stage.onpointermove=event=>{if(event.pointerId===dragging)place(event);};
stage.onpointerup=stage.onpointercancel=()=>{dragging=null;};
stage.addEventListener('wheel',event=>{if(!renderer||busy||mode!==0)return;event.preventDefault();settings.lightZ=Math.max(-0.65,Math.min(1.65,settings.lightZ-event.deltaY*0.001));update();},{passive:false});
function setMode(value:number){mode=value;document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach(x=>x.classList.toggle('active',Number(x.dataset.mode)===mode));update(false);}
document.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach(x=>x.onclick=()=>setMode(Number(x.dataset.mode)));
const compare=$('compare');let comparePrevious=0;
compare.onpointerdown=event=>{comparePrevious=mode;compare.setPointerCapture(event.pointerId);setMode(1);};
compare.onpointerup=compare.onpointercancel=()=>setMode(comparePrevious);
$('reset').onclick=()=>{settings=structuredClone(defaults);update();};
const presets:Record<string,Partial<Settings>>={left:{lightPosition:[0.16,0.32],lightZ:0.6,color:'#ffdfba',intensity:2.4},right:{lightPosition:[0.84,0.3],lightZ:0.6,color:'#bbdcff',intensity:2.4},top:{lightPosition:[0.5,0.04],lightZ:0.35,color:'#fff5df',intensity:2.8},rim:{lightPosition:[0.95,0.4],lightZ:-0.12,color:'#ffd4a1',intensity:4,exposure:0.3}};
document.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach(x=>x.onclick=()=>{Object.assign(settings,presets[x.dataset.preset!]);setMode(0);update();});
$('cancel').onclick=()=>send('relight:cancel');
window.addEventListener('keydown',event=>{if(event.key==='Escape')send('relight:cancel');});
save.onclick=async()=>{
  if(!renderer||busy)return;
  busy=true;save.disabled=true;save.textContent='正在保存…';
  try{
    const blob=await renderer.png(settings);
    const form=new FormData();form.append('files',blob,'重新打光.png');
    const response=await fetch('/api/ai/upload',{method:'POST',body:form});
    if(!response.ok)throw new Error('保存失败，请重试');
    const file=(await response.json()).files?.[0];if(!file?.url)throw new Error('未返回保存结果');
    send('relight:saved',{settings,file});
  }catch(error){$('status').textContent=(error as Error).message;}
  finally{busy=false;save.disabled=false;save.textContent='保存到节点';draw();}
};
function normalize(raw:Partial<Settings>):Settings{
  const result=structuredClone(defaults);
  for(const [key,,min,max]of controls){const n=Number(raw[key]);if(Number.isFinite(n))result[key]=Math.max(min,Math.min(max,n));}
  if(/^#[a-f\d]{6}$/i.test(raw.color||''))result.color=raw.color!;
  if(Array.isArray(raw.lightPosition)&&raw.lightPosition.length===2&&raw.lightPosition.every(Number.isFinite))result.lightPosition=raw.lightPosition.map(n=>Math.max(0,Math.min(1,n)));
  return result;
}
async function load(data:{sourceUrl:string;settings?:Settings}){
  const token=++sequence;sourceUrl=data.sourceUrl;settings=normalize(data.settings||{});syncControls();
  const sourceResponse=await fetch(sourceUrl);if(!sourceResponse.ok)throw new Error('图片读取失败');
  const sourceBlob=await sourceResponse.blob();
  loading.textContent='正在使用现有深度模型分析图片…';
  const form=new FormData();form.append('file',sourceBlob,'input.png');
  const started=performance.now();
  const response=await fetch('/api/depth/estimate',{method:'POST',body:form});
  if(!response.ok){const error=await response.json();throw new Error(error.detail||'深度推理失败');}
  const [source,depth]=await Promise.all([createImageBitmap(sourceBlob),createImageBitmap(await response.blob())]);
  try{
    if(disposed||token!==sequence)return;
    size=[source.width,source.height];canvas.width=source.width;canvas.height=source.height;
    stage.style.aspectRatio=String(source.width/source.height);
    $('size').textContent=`${source.width} × ${source.height}`;
    loading.textContent='正在初始化实时打光…';
    const created=await createRenderer(canvas,source,depth);
    if(disposed||token!==sequence){created.destroy();return;}
    renderer?.destroy();renderer=created;
    loading.hidden=true;save.disabled=false;
    canvas.dataset.ready='true';
    $('status').textContent=`深度已就绪 · ${response.headers.get('X-Depth-Cache')==='hit'?'复用缓存':`${((performance.now()-started)/1000).toFixed(1)} 秒`} · 拖动光源实时预览`;
    update(false);send('relight:loaded');
  }finally{source.close();depth.close();}
}
window.addEventListener('message',event=>{
  if(event.origin!==origin||event.source!==parent||event.data?.type!=='relight:load'||sourceUrl)return;
  load(event.data).catch(error=>{loading.hidden=false;loading.textContent=(error as Error).message;$('status').textContent='准备失败，可取消后重新打开';send('relight:error',{message:(error as Error).message});});
});
new ResizeObserver(()=>{if(!busy)update(false);}).observe(stage.parentElement!);
window.addEventListener('pagehide',()=>{disposed=true;sequence++;cancelAnimationFrame(frame);renderer?.destroy();});
send('relight:ready');
