import './appearance.css';
export function mountAppearance({resize=()=>{}}={}){
  const root=document.documentElement,key='shiyin.ai-set.layout.v1',media=matchMedia('(prefers-color-scheme: dark)');
  let mode='system',followHost=false,tokens={},layout={timeline:false,inspector:false};
  try{const saved=JSON.parse(localStorage.getItem(key)||'{}');for(const k of Object.keys(layout))layout[k]=saved[k]===true;}catch{}
  function applyTheme(payload={}){
    if(payload.themeTokens)followHost=true;
    mode=['light','dark','pure-white','system'].includes(payload.mode)?payload.mode:['light','dark','pure-white','system'].includes(payload.theme)?payload.theme:mode;
    const theme=mode==='system'?(media.matches?'dark':'light'):mode;root.dataset.theme=theme;root.dataset.themeMode=mode;
    for(const name of Object.keys(tokens))root.style.removeProperty(name);tokens={};
    for(const [name,value]of Object.entries(payload.themeTokens||{})){if(/^--studio-[a-z-]+$/.test(name)&&typeof value==='string'&&value.length<400){tokens[name]=value;root.style.setProperty(name,value);}}
  }
  function updateLayout(){
    for(const name of Object.keys(layout)){root.dataset[name+'Collapsed']=String(layout[name]);document.querySelectorAll(`[data-action="toggle-${name}"]`).forEach(e=>{e.setAttribute('aria-expanded',String(!layout[name]));e.textContent=(layout[name]?'展开':'收起')+(name==='timeline'?'时间轴':'右侧面板');});}
    requestAnimationFrame(resize);
  }
  function toggle(name){layout[name]=!layout[name];try{localStorage.setItem(key,JSON.stringify(layout));}catch{}updateLayout();}
  function systemChanged(){if(!followHost&&mode==='system')applyTheme({mode});}
  function storage(e){if(!followHost&&(e.key==='studio_theme'||e.key==='canvas_theme'))applyTheme({mode:e.newValue||'system'});}
  let savedMode='system';try{savedMode=localStorage.getItem('studio_theme')||localStorage.getItem('canvas_theme')||'system';}catch{}
  applyTheme({mode:savedMode});updateLayout();media.addEventListener('change',systemChanged);window.addEventListener('storage',storage);
  return {applyTheme,toggle,updateLayout,dispose(){media.removeEventListener('change',systemChanged);window.removeEventListener('storage',storage);}};
}
