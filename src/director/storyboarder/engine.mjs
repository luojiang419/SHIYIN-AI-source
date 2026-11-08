import original from './original.cjs';
import {models,modelFor,isModelId} from './rig.mjs';
import {nativeTrack,sampleNativePose} from './animation.mjs';

export function createStoryboarderEngine({THREE,React,jsx,useLoader,useThree,useFrame,GLTFLoader,store}){
  const {useMemo,useLayoutEffect}=React,{SGIkHelper,BonesHelper,ObjectRotationControl}=original.load(THREE);
  const instances=new Map(),errors=new Map();let context=null,active=null,helpers=null,suppress=false;
  const state=()=>store.getState();
  function editable(id){const item=state().project.objects.find(item=>item.id===id);if(!item||item.locked||!item.visible||state().timelineExporting||globalThis.__shiyinDirectorPreview||globalThis.ShiyinDirector?.busy)throw new Error('当前角色不可编辑');return item;}
  function cloneGltf(gltf){
    const root=gltf.scene.clone(true),sources=[],clones=[];gltf.scene.traverse(node=>sources.push(node));root.traverse(node=>clones.push(node));
    const mapping=new Map(sources.map((node,index)=>[node,clones[index]]));
    for(const node of sources)if(node.isSkinnedMesh){const clone=mapping.get(node),skeleton=node.skeleton.clone();skeleton.bones=node.skeleton.bones.map(bone=>mapping.get(bone));clone.bind(skeleton,node.bindMatrix.clone());}
    return root;
  }
  function createModel(gltf,model,color){
    const scene=cloneGltf(gltf),root=new THREE.Group(),lod=new THREE.LOD(),meshes=[],bones=new Map(),rest=new Map();
    scene.traverse(node=>{if(node.isSkinnedMesh)meshes.push(node);if(node.isBone)bones.set(node.name,node);});
    if(!meshes.length||!bones.has('Hips'))throw new Error('人物缺少 Storyboarder 原生骨架');
    root.add(lod);
    let armature=bones.get('Hips');while(armature.parent&&armature.parent!==scene)armature=armature.parent;root.add(armature);
    meshes.slice(meshes.length===1?0:1).forEach((mesh,index)=>{mesh.frustumCulled=false;mesh.castShadow=true;mesh.receiveShadow=true;mesh.material=new THREE.MeshToonMaterial({map:mesh.material.map,color});lod.addLevel(mesh,index*16);});
    const mesh=lod.children[0];mesh.skeleton.pose();root.updateMatrixWorld(true);
    for(const [name,bone] of bones)rest.set(name,{position:bone.position.clone(),quaternion:bone.quaternion.clone(),scale:bone.scale.clone()});
    const box=new THREE.Box3().setFromObject(mesh,true),height=box.max.y-box.min.y;root.scale.setScalar(model.height/Math.max(height,0.001));root.position.y=-box.min.y*root.scale.y;
    root.userData={type:'character',height:model.height};root.name=`storyboarder-${model.id}`;
    return {root,lod,mesh,bones,rest,model,basePosition:root.position.clone()};
  }
  function applyPose(instance,value){
    for(const [name,bone] of instance.bones){const rest=instance.rest.get(name),saved=value?.skeleton?.[name];bone.position.copy(rest.position);bone.quaternion.copy(rest.quaternion);bone.scale.copy(rest.scale);
      if(saved?.rotation)bone.rotation.set(saved.rotation.x,saved.rotation.y,saved.rotation.z);if(saved?.position)bone.position.set(saved.position.x,saved.position.y,saved.position.z);}
    instance.root.position.copy(value?.position?new THREE.Vector3(...value.position):instance.basePosition);instance.root.rotation.set(...(value?.rotation||[0,0,0]));instance.root.updateMatrixWorld(true);
  }
  function snapshot(instance){return {skeleton:Object.fromEntries([...instance.bones].map(([name,bone])=>[name,{name,rotation:{x:bone.rotation.x,y:bone.rotation.y,z:bone.rotation.z},position:{x:bone.position.x,y:bone.position.y,z:bone.position.z}}])),position:instance.root.position.toArray(),rotation:instance.root.rotation.toArray().slice(0,3),poleTargets:instance.poleTargets||{}};}
  function persist(){if(!active||suppress||state().timelineExporting||globalThis.__shiyinDirectorPreview)return;editable(active.id);state().updateStoryboarderState(active.id,snapshot(active),active.editBaseline);}
  function mark(object){object.traverse(child=>child.userData.hideFromViewportCapture=true);}
  function detach(){
    if(!active)return;suppress=true;
    try{helpers.rotation.deselectObject();helpers.sg.ragDoll.controlTargetSelection.dispose();helpers.sg.targetControls.forEach(control=>control.deselectControlPoint());
      active.root.remove(helpers.sg,helpers.bones);helpers.sg.cleanUpCharacter();helpers.rotation.offsetObject.removeFromParent();
      context.gl.domElement.removeEventListener('pointerdown',helpers.down,true);document.removeEventListener('pointerup',helpers.up);window.removeEventListener('blur',helpers.up);
    }finally{active=null;suppress=false;}
  }
  function attach(instance,ctx,boneGltf){
    detach();context=ctx;active=instance;instance.root.userData.id=instance.id;instance.root.updateWorldMatrix(true,true);
    if(!helpers){
      const boneMesh=boneGltf.scene.children.find(child=>child.isMesh)||boneGltf.scene.getObjectByProperty('type','Mesh');
      const bones=BonesHelper.getInstance(boneMesh),sg=SGIkHelper.getInstance();sg.setUp(null,ctx.scene,ctx.camera,ctx.gl.domElement);
      const rotation=new ObjectRotationControl(ctx.scene,ctx.camera,ctx.gl.domElement);rotation.control.canSwitch=false;
      helpers={bones,sg,rotation};
    }
    const {bones,sg,rotation}=helpers;ctx.scene.add(rotation.offsetObject);sg.setCamera(ctx.camera);sg.changeDomElement(ctx.gl.domElement);rotation.setCamera(ctx.camera);
    sg.setUpdate(()=>persist(),()=>persist(),()=>persist(),value=>{instance.poleTargets={...instance.poleTargets,...value};persist();},()=>{});
    bones.initialize(instance.mesh);sg.initialize(instance.root,instance.model.height,instance.mesh,{poleTargets:instance.poleTargets||{}});instance.root.add(sg,bones);mark(sg);mark(bones);mark(rotation.offsetObject);
    rotation.setCharacterId(instance.root.uuid);rotation.setUpdateCharacter(()=>persist());
    rotation.customOnMouseDownAction=()=>{instance.editBaseline=snapshot(instance);state().setTimelinePlaying(false);state().beginUndoBatch();ctx.controls&&(ctx.controls.enabled=false);};
    rotation.customOnMouseUpAction=()=>{persist();state().endUndoBatch();ctx.controls&&(ctx.controls.enabled=true);};
    const ray=new THREE.Raycaster();let dragging=false;
    helpers.down=event=>{
      if(event.button!==0||!active||state().timelineExporting||globalThis.__shiyinDirectorPreview)return;
      const rect=ctx.gl.domElement.getBoundingClientRect(),pointer={x:(event.clientX-rect.left)/rect.width*2-1,y:-(event.clientY-rect.top)/rect.height*2+1,button:event.button};ray.setFromCamera(pointer,ctx.camera);
      const controls=[rotation.control,...sg.targetControls.filter(item=>item.isControlPointSelected).map(item=>item.control)];
      const hitControl=controls.find(control=>control.visible&&control.children[0]?.picker?.[control.mode]&&ray.intersectObjects(control.children[0].picker[control.mode].children,true).length);
      const targetHit=ray.intersectObject(sg,false)[0];
      if(hitControl||targetHit){
        editable(instance.id);instance.editBaseline=snapshot(instance);dragging=true;state().setTimelinePlaying(false);state().beginUndoBatch();if(ctx.controls)ctx.controls.enabled=false;
        const target=targetHit?.object||hitControl?.object;
        if(target?.userData.type==='controlPoint'||target?.userData.type==='poleTarget'){target.scope.selectControlPoint();sg.selectControlPoint(target.uuid,event);}
        const control=hitControl||(target?.scope?.control);if(control){control.updateMatrixWorld(true);control.pointerPressedDown(event);}
        event.stopImmediatePropagation();event.preventDefault();return;
      }
      const boneHit=ray.intersectObject(bones,false)[0];if(boneHit){selectBone(instance.id,boneHit.bone.name);event.stopImmediatePropagation();event.preventDefault();}
    };
    helpers.up=()=>{if(!dragging)return;dragging=false;sg.deselectControlPoint();persist();state().endUndoBatch();instance.editBaseline=null;if(ctx.controls)ctx.controls.enabled=true;};
    ctx.gl.domElement.addEventListener('pointerdown',helpers.down,true);document.addEventListener('pointerup',helpers.up);window.addEventListener('blur',helpers.up);
  }
  function selectBone(id,name){editable(id);const instance=instances.get(id),bone=instance?.bones.get(name);if(!bone||active!==instance)throw new Error('请先选中该人物');
    helpers.bones.selectBone(bone);helpers.rotation.selectObject(bone,bone.uuid);mark(helpers.rotation.offsetObject);store.setState({storyboarderBoneName:name});}
  function setBoneRotation(id,name,rotation){editable(id);const instance=instances.get(id),bone=instance?.bones.get(name);if(!bone||rotation.some(value=>!Number.isFinite(value)))throw new Error('关节旋转无效');const baseline=snapshot(instance);bone.rotation.set(...rotation);bone.updateMatrixWorld(true);state().updateStoryboarderState(id,snapshot(instance),baseline);}
  function poseProbes(id){
    const instance=instances.get(id);if(!instance)return [];const probes=[],was=suppress;suppress=true;
    try{for(const name of ['LeftArm','LeftForeArm','RightArm','RightForeArm']){
      const bone=instance.bones.get(name),hand=instance.bones.get(name.startsWith('Left')?'LeftHand':'RightHand');if(!bone||!hand)continue;
      const original=bone.rotation.clone();let best;
      try{for(const axis of ['x','y','z'])for(const delta of [-1.2,1.2]){
        bone.rotation.copy(original);bone.rotation[axis]+=delta;instance.root.updateWorldMatrix(true,true);const point=hand.getWorldPosition(new THREE.Vector3()).toArray();
        if(!best||point[1]>best.hand[1])best={bone:name,rotation:{x:bone.rotation.x,y:bone.rotation.y,z:bone.rotation.z},hand:point};
      }}finally{bone.rotation.copy(original);instance.root.updateWorldMatrix(true,true);}
      probes.push(best);
    }}finally{suppress=was;}return probes;
  }
  function measureAnimation(project,id){
    const instance=instances.get(id),track=nativeTrack(project,id),item=project.objects.find(item=>item.id===id);if(!instance||!track)return [];
    const before=snapshot(instance),was=suppress,result=[];suppress=true;
    try{for(const frame of track.keyframes){applyPose(instance,sampleNativePose(item.characterRig.storyboarder,track.keyframes,frame.time));instance.root.updateWorldMatrix(true,true);
      result.push({time:frame.time,...Object.fromEntries(['LeftHand','RightHand','LeftArm','RightArm'].filter(name=>instance.bones.has(name)).map(name=>[name,instance.bones.get(name).getWorldPosition(new THREE.Vector3()).toArray()]))});
    }}finally{applyPose(instance,before);suppress=was;}return result;
  }
  function ModelCharacter({bodyType,color='#ffffff',rigState={},objectId,onLabelAnchorYChange}){
    const model=modelFor(bodyType,rigState),gltf=useLoader(GLTFLoader,`/static/director/models/storyboarder/${model.id}.glb`),boneGltf=useLoader(GLTFLoader,'/static/director/models/storyboarder/bone.glb');
    const instance=useMemo(()=>createModel(gltf,model,color),[gltf,model.id]),ctx=useThree(),selected=store(s=>s.selectedObjectId===objectId),editing=store(s=>Boolean(s.storyboarderPoseEditing)),view=store(s=>s.viewMode),exporting=store(s=>s.timelineExporting),playing=store(s=>s.timelinePlaying);
    const locked=state().project.objects.find(item=>item.id===objectId)?.locked;
    useLayoutEffect(()=>{instance.id=objectId;instances.set(objectId,instance);context=ctx;return()=>{if(active===instance)detach();if(instances.get(objectId)===instance)instances.delete(objectId);};},[instance,objectId]);
    useLayoutEffect(()=>{suppress=true;try{applyPose(instance,rigState.storyboarder);instance.poleTargets=rigState.storyboarder?.poleTargets||{};instance.lod.children.forEach(mesh=>mesh.material.color.set(color));onLabelAnchorYChange?.(model.height+0.12);}finally{suppress=false;}ctx.invalidate();},[instance,rigState.storyboarder,color,onLabelAnchorYChange]);
    useLayoutEffect(()=>{if(selected&&editing&&view==='director'&&!exporting&&!playing&&!locked&&!globalThis.__shiyinDirectorPreview){attach(instance,ctx,boneGltf);return()=>{if(active===instance)detach();};}},[instance,selected,editing,view,exporting,playing,locked,ctx.camera,ctx.controls]);
    useFrame(()=>{if(active===instance){helpers.bones.update();mark(helpers.sg);}});
    return jsx.jsx('primitive',{object:instance.root,dispose:null});
  }
  class Boundary extends React.Component{constructor(props){super(props);this.state={error:null};}static getDerivedStateFromError(error){return {error};}componentDidCatch(error){errors.set(this.props.objectId,error.message);}componentWillUnmount(){errors.delete(this.props.objectId);}render(){return this.state.error?null:this.props.children;}}
  function Character(props){return jsx.jsx(Boundary,{objectId:props.objectId,children:jsx.jsx(ModelCharacter,props)},`${props.objectId}:${modelFor(props.bodyType,props.rigState).id}`);}
  return {Character,models,instances,errors,selectBone,setBoneRotation,snapshot,poseProbes,measureAnimation,
    recordFrame(id){editable(id);const instance=instances.get(id);if(!instance)throw new Error('人物尚未加载');state().recordStoryboarderFrame(id,snapshot(instance));},
    setModel(id,modelId){editable(id);if(!isModelId(modelId))throw new Error('未知模型');state().setStoryboarderModel(id,modelId);},
    getBonePosition(id,name){return instances.get(id)?.bones.get(name)?.getWorldPosition(new THREE.Vector3()).toArray();},
    get context(){return context;},get helpers(){return helpers;},
  };
}
