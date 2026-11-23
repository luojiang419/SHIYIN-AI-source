import {lightingDefaults, validateLighting} from './core.mjs';
import {nativeTracks} from './storyboarder/animation.mjs';

export function createRuntime(native) {
  const {THREE,store,sampleProject}=native;
  let context=null,fly=null,sky=null;
  const dark=()=>document.documentElement.dataset.theme==='dark';
  function backgroundColor(scene){return scene.directorBackground==='custom'?scene.backgroundColor:dark()?'#171b22':document.documentElement.dataset.theme==='pure-white'?'#ffffff':'#edf0f4';}
  const themeObserver=new MutationObserver(()=>{if(context)applyEnvironment(context,store.getState().project);});
  themeObserver.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
  function capture() {
    if(!context)throw new Error('三维视口尚未就绪');
    const camera=context.camera,target=camera.getWorldDirection(new THREE.Vector3()).add(camera.position);
    return {fov:camera.fov,position:camera.position.toArray(),rotation:[camera.rotation.x,camera.rotation.y,camera.rotation.z],target:target.toArray()};
  }
  function thumbnail() {
    if(!context)return '';
    const canvas=document.createElement('canvas');canvas.width=192;canvas.height=108;
    cleanCapture(source=>canvas.getContext('2d').drawImage(source,0,0,192,108));
    return canvas.toDataURL('image/jpeg',0.7);
  }
  function cleanCapture(callback){
    if(!context)throw new Error('三维视口尚未就绪');
    const {scene,camera,gl}=context,hidden=[];
    scene.traverse(item=>{if(item.userData.hideFromViewportCapture){hidden.push([item,item.visible]);item.visible=false;}});
    try{gl.render(scene,camera);return callback(gl.domElement);}
    finally{hidden.forEach(([item,visible])=>{item.visible=visible;});gl.render(scene,camera);}
  }
  const captureImage=()=>cleanCapture(canvas=>canvas.toDataURL('image/png'));
  function stopFly() {
    if(!fly)return;
    const current=fly;fly=null;cancelAnimationFrame(current.frame);current.cleanup();
    if(document.pointerLockElement===context?.gl.domElement)document.exitPointerLock();
    if(current.controls)current.controls.enabled=current.wasEnabled;
    if(context)globalThis.ShiyinDirectorViewport?.restore(capture());
  }
  async function startFly(onAnchor) {
    if(fly){stopFly();return;}
    if(!context)throw new Error('三维视口尚未就绪');
    store.getState().setViewMode('director');
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const {camera,gl,controls}=context,canvas=gl.domElement;
    if(!canvas.requestPointerLock)throw new Error('当前环境不支持自由取景，请使用原有视口操作');
    const keys=new Set(),rotation=new THREE.Euler().setFromQuaternion(camera.quaternion,'YXZ');
    const movement=new THREE.Vector3(),forward=new THREE.Vector3(),right=new THREE.Vector3();
    let previous=performance.now();
    const key=event=>{
      if(!fly)return;
      if(['KeyW','KeyA','KeyS','KeyD','Space','ShiftLeft','ShiftRight','Escape'].includes(event.code)){
        event.preventDefault();event.stopImmediatePropagation();
        if(event.code==='Escape'){stopFly();return;}
        event.type==='keydown'?keys.add(event.code):keys.delete(event.code);
      }
    };
    const mouse=event=>{if(!fly||document.pointerLockElement!==canvas)return;rotation.y-=event.movementX*0.002;rotation.x=Math.max(-1.52,Math.min(1.52,rotation.x-event.movementY*0.002));camera.quaternion.setFromEuler(rotation);};
    const wheel=event=>{if(!fly)return;event.preventDefault();event.stopImmediatePropagation();camera.fov=Math.max(10,Math.min(120,camera.fov+Math.sign(event.deltaY)*2));camera.updateProjectionMatrix();};
    const click=event=>{if(!fly)return;event.preventDefault();event.stopImmediatePropagation();if(event.button===2)onAnchor?.();else if(event.button===0)stopFly();};
    const locked=()=>{if(document.pointerLockElement!==canvas)stopFly();};
    const blur=()=>stopFly();
    const tick=()=>{
      if(!fly)return;
      const now=performance.now(),delta=Math.min(0.05,(now-previous)/1000);previous=now;
      camera.getWorldDirection(forward);right.crossVectors(forward,camera.up).normalize();
      movement.set(0,0,0).addScaledVector(forward,Number(keys.has('KeyW'))-Number(keys.has('KeyS')))
        .addScaledVector(right,Number(keys.has('KeyD'))-Number(keys.has('KeyA')));
      movement.y+=Number(keys.has('Space'))-Number(keys.has('ShiftLeft')||keys.has('ShiftRight'));
      if(movement.lengthSq())camera.position.addScaledVector(movement.normalize(),delta*3);
      context.invalidate();fly.frame=requestAnimationFrame(tick);
    };
    fly={frame:0,controls,wasEnabled:controls?.enabled,cleanup(){
      for(const type of ['keydown','keyup'])window.removeEventListener(type,key,true);
      window.removeEventListener('mousemove',mouse,true);window.removeEventListener('wheel',wheel,true);window.removeEventListener('mousedown',click,true);
      window.removeEventListener('blur',blur);document.removeEventListener('pointerlockchange',locked);
    }};
    for(const type of ['keydown','keyup'])window.addEventListener(type,key,true);
    window.addEventListener('mousemove',mouse,true);window.addEventListener('wheel',wheel,{capture:true,passive:false});window.addEventListener('mousedown',click,true);
    window.addEventListener('blur',blur);document.addEventListener('pointerlockchange',locked);
    if(controls)controls.enabled=false;
    try{await canvas.requestPointerLock();if(fly)fly.frame=requestAnimationFrame(tick);}catch(error){stopFly();throw error;}
  }
  function applyEnvironment(ctx,project) {
    const settings={...lightingDefaults,...project.scene.directorLighting};
    const radians=Math.PI/180,a=settings.azimuth*radians,e=settings.elevation*radians;
    if(!project.panoramaAssetId){const color=backgroundColor(project.scene);ctx.scene.background=new THREE.Color(color);ctx.gl.setClearColor(color,1);}
    ctx.gl.shadowMap.enabled=Boolean(settings.shadows);ctx.gl.shadowMap.type=THREE.PCFSoftShadowMap;
    ctx.scene.traverse(item=>{
      if(item.name==='director-theme-ground'&&item.material?.color)item.material.color.set(dark()?'#303640':'#cdd4df');
      if(item.material?.uniforms?.sectionColor)item.material.uniforms.sectionColor.value.set(dark()?'#394b65':'#aeb9c9');
      if(item.isAmbientLight){item.visible=settings.globalEnabled;item.intensity=settings.globalIntensity;}
      if(item.isDirectionalLight){
        item.visible=settings.sunEnabled;item.intensity=settings.intensity;item.color.set(settings.color);
        item.position.set(Math.sin(a)*Math.cos(e)*18,Math.sin(e)*18,Math.cos(a)*Math.cos(e)*18);item.castShadow=settings.shadows;
        item.shadow.mapSize.set(2048,2048);Object.assign(item.shadow.camera,{left:-20,right:20,top:20,bottom:-20,near:0.1,far:100});item.shadow.camera.updateProjectionMatrix();item.shadow.normalBias=0.025;
      }
      if(item.isMesh&&!item.userData.directorSky&&!item.userData.hideFromViewportCapture){item.castShadow=Boolean(settings.shadows);item.receiveShadow=Boolean(settings.shadows);}
    });
    if(sky&&sky.parent!==ctx.scene){sky.geometry.dispose();sky.material.dispose();sky=null;}
    if(!sky){
      const material=new THREE.ShaderMaterial({side:THREE.BackSide,depthWrite:false,
        uniforms:{sunDirection:{value:new THREE.Vector3()},sunColor:{value:new THREE.Color()},sunEnabled:{value:1},elevation:{value:0}},
        vertexShader:'varying vec3 vDirection; void main(){vDirection=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
        fragmentShader:'varying vec3 vDirection; uniform vec3 sunDirection; uniform vec3 sunColor; uniform float sunEnabled; uniform float elevation; void main(){vec3 d=normalize(vDirection); float h=clamp(d.y,0.,1.); float daylight=smoothstep(-.15,.25,elevation); vec3 horizon=mix(vec3(.035,.045,.09),vec3(.7,.82,.95),daylight); vec3 zenith=mix(vec3(.008,.015,.045),vec3(.15,.42,.75),daylight); vec3 c=mix(horizon,zenith,pow(h,.5)); c+=sunColor*sunEnabled*pow(max(dot(d,normalize(sunDirection)),0.),700.)*.8; gl_FragColor=vec4(c,1.);\n#include <tonemapping_fragment>\n#include <colorspace_fragment>}',
      });
      sky=new THREE.Mesh(new THREE.SphereGeometry(500,24,16),material);sky.userData.directorSky=true;sky.renderOrder=-100;sky.frustumCulled=false;ctx.scene.add(sky);
    }
    sky.visible=Boolean(settings.sky&&!project.panoramaAssetId);
    sky.position.copy(ctx.camera.position);
    sky.material.uniforms.sunDirection.value.set(Math.sin(a)*Math.cos(e),Math.sin(e),Math.cos(a)*Math.cos(e));
    sky.material.uniforms.sunColor.value.set(settings.color);sky.material.uniforms.elevation.value=Math.sin(e);sky.material.uniforms.sunEnabled.value=settings.sunEnabled?1:0;
    ctx.invalidate();
  }
  async function preview(project,signal) {
    if(!context||context.gl.getContext().isContextLost())throw new Error('三维视口不可用，请重新打开导演台');
    signal?.throwIfAborted();stopFly();
    // 原生采样器检查所有关键时间，避免非法轨道在播放后段才触发错误。
    const times=new Set([0,project.timeline.durationSeconds]);
    project.timeline.tracks.forEach(track=>track.keyframes.forEach(frame=>times.add(frame.time)));
    nativeTracks(project).forEach(track=>track.keyframes.forEach(frame=>times.add(frame.time)));
    for(const time of times){const frame=sampleProject(project,time);for(const item of [...frame.objects,...frame.cameras])for(const values of Object.values(item.transform))if(Array.isArray(values)&&values.some(value=>!Number.isFinite(value)))throw new Error('动画预览包含无效变换');}
    const before=store.getState(),restore={project:before.project,timelineTime:before.timelineTime,timelinePlaying:before.timelinePlaying,timelineKeyframePreview:before.timelineKeyframePreview};
    let error=null;
    const onError=event=>{error=new Error(event.message||'场景预览失败');};
    window.addEventListener('error',onError);globalThis.__shiyinDirectorPreview=true;document.body.classList.add('director-previewing');
    try{
      store.setState({project,timelineTime:0,timelinePlaying:false,timelineKeyframePreview:null});
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(resolve,80))));
      signal?.throwIfAborted();if(error)throw error;
      context.scene.updateMatrixWorld(true);context.gl.render(context.scene,context.camera);
      if(context.gl.info.programs?.some(program=>program.diagnostics?.runnable===false))throw new Error('场景材质编译失败');
      return thumbnail();
    }finally{
      store.setState(restore);globalThis.__shiyinDirectorPreview=false;document.body.classList.remove('director-previewing');window.removeEventListener('error',onError);
    }
  }
  return {capture,thumbnail,captureImage,startFly,stopFly,preview,applyEnvironment,backgroundColor,
    get ready(){return Boolean(context);},
    connectRuntime(ctx){context=ctx;return()=>{if(context===ctx){stopFly();context=null;}};},
    setLighting(value){store.getState().updateScene({directorLighting:validateLighting(value)});},
    dispose(){themeObserver.disconnect();stopFly();if(sky){sky.removeFromParent();sky.geometry.dispose();sky.material.dispose();sky=null;}},
  };
}
