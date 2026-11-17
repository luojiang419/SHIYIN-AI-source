import './appearance.css';
export function mountAppearance({resize=()=>{},monitorChanged=()=>{}}={}){
  const root=document.documentElement,key='shiyin.ai-set.layout.v1',media=matchMedia('(prefers-color-scheme: dark)');
  const monitorKey='shiyin.ai-set.monitor-collapsed.v1';
  let monitorCollapsed=false;
  try{monitorCollapsed=localStorage.getItem(monitorKey)==='true';}catch{}
  let mode='system',followHost=false,tokens={},layout={timeline:false,inspector:false,assistant:false},cameraDesign=false;
  try{const saved=JSON.parse(localStorage.getItem(key)||'{}');for(const k of Object.keys(layout))layout[k]=saved[k]===true;}catch{}
  function applyTheme(payload={}){
    if(payload.themeTokens)followHost=true;
    mode=['light','dark','pure-white','system'].includes(payload.mode)?payload.mode:['light','dark','pure-white','system'].includes(payload.theme)?payload.theme:mode;
    const theme=mode==='system'?(media.matches?'dark':'light'):mode;root.dataset.theme=theme;root.dataset.themeMode=mode;
    for(const name of Object.keys(tokens))root.style.removeProperty(name);tokens={};
    for(const [name,value]of Object.entries(payload.themeTokens||{})){if(/^--studio-[a-z-]+$/.test(name)&&typeof value==='string'&&value.length<400){tokens[name]=value;root.style.setProperty(name,value);}}
  }
  function updateMonitor(){
    root.dataset.monitorCollapsed=String(monitorCollapsed);
    document.querySelector('#ai-set-camera-monitor').hidden=monitorCollapsed;
    document.querySelector('#ai-set-monitor-launcher').hidden=!monitorCollapsed;
    document.querySelectorAll('[data-action="toggle-monitor"]').forEach(e=>e.setAttribute('aria-expanded',String(!monitorCollapsed)));
    monitorChanged(monitorCollapsed);
  }
  function toggleMonitor(){
    monitorCollapsed=!monitorCollapsed;
    try{localStorage.setItem(monitorKey,String(monitorCollapsed));}catch{}
    updateMonitor();
    document.querySelector(monitorCollapsed?'#ai-set-monitor-launcher':'.monitor-minimize').focus({preventScroll:true});
  }
  function updateLayout(){
    for(const name of Object.keys(layout)){const collapsed=name==='inspector'&&cameraDesign?false:layout[name];root.dataset[name+'Collapsed']=String(collapsed);document.querySelectorAll(`[data-action="toggle-${name}"]`).forEach(e=>{e.setAttribute('aria-expanded',String(!collapsed));if(name!=='assistant')e.textContent=(collapsed?'展开':'收起')+(name==='timeline'?'时间轴':'右侧面板');if(name==='inspector')e.disabled=cameraDesign;});}
    document.querySelector('#ai-assistant-panel').hidden=layout.assistant;document.querySelector('#ai-assistant-launcher').hidden=!layout.assistant;
    requestAnimationFrame(resize);
  }
  function toggle(name){if(!Object.hasOwn(layout,name))return;layout[name]=!layout[name];try{localStorage.setItem(key,JSON.stringify(layout));}catch{}updateLayout();if(name==='assistant'){const input=document.querySelector('#instruction');(layout.assistant?document.querySelector('#ai-assistant-launcher'):input.disabled?document.querySelector('[data-action=ai-settings]'):input).focus({preventScroll:true});}}
  function systemChanged(){if(!followHost&&mode==='system')applyTheme({mode});}
  function storage(e){if(e.storageArea===localStorage&&(e.key===monitorKey||e.key===null)){try{monitorCollapsed=localStorage.getItem(monitorKey)==='true';}catch{}updateMonitor();}if(!followHost&&(e.key==='studio_theme'||e.key==='canvas_theme'))applyTheme({mode:e.newValue||'system'});}
  let savedMode='system';try{savedMode=localStorage.getItem('studio_theme')||localStorage.getItem('canvas_theme')||'system';}catch{}
  applyTheme({mode:savedMode});updateLayout();updateMonitor();media.addEventListener('change',systemChanged);window.addEventListener('storage',storage);
  return {applyTheme,toggle,toggleMonitor,updateLayout,setCameraDesign(value){cameraDesign=value;updateLayout();},dispose(){media.removeEventListener('change',systemChanged);window.removeEventListener('storage',storage);}};
}
