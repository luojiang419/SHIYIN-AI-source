// 只兼容 Three 图形 API 的版本差异；原项目的控件、命中测试、骨轴和 IK 代码保持原样。
let api;
exports.install=function install(three){
  if(api)return api;
  api={...three};
  function legacyConstructor(Base){
    function Legacy(...args){Object.defineProperties(this,Object.getOwnPropertyDescriptors(new Base(...args)));}
    Legacy.prototype=Base.prototype;return Legacy;
  }
  api.Object3D=legacyConstructor(three.Object3D);api.Mesh=legacyConstructor(three.Mesh);
  for(const name of ['Box','Sphere','Cylinder','Plane','Torus','Cone'])api[name+'BufferGeometry']=three[name+'Geometry'];
  api.Math=function(){return three.MathUtils;};Object.assign(api.Math,three.MathUtils);
  three.Matrix4.prototype.getInverse ||= function(matrix){return this.copy(matrix).invert();};
  three.Quaternion.prototype.inverse ||= three.Quaternion.prototype.invert;
  three.BufferGeometry.prototype.applyMatrix ||= three.BufferGeometry.prototype.applyMatrix4;
  class CustomInstancedMesh extends three.InstancedMesh{
    constructor(geometry,material,count){super(geometry,material.clone(),count);this.material.visible=true;this.material.color.set('#ffffff');this.parts=Array.from({length:count},()=>({p:new three.Vector3(),q:new three.Quaternion(),s:new three.Vector3(1,1,1)}));this.frustumCulled=false;}
    setPositionAt(index,value){this.parts[index].p.copy(value);this.updatePart(index);}
    setQuaternionAt(index,value){this.parts[index].q.copy(value);this.updatePart(index);}
    setScaleAt(index,value){this.parts[index].s.copy(value);this.updatePart(index);}
    getPositionAt(index,target){return target.copy(this.parts[index].p);}
    getQuaternionAt(index,target){return target.copy(this.parts[index].q);}
    getScaleAt(index,target){return target.copy(this.parts[index].s);}
    updatePart(index){const {p,q,s}=this.parts[index];this.setMatrixAt(index,new three.Matrix4().compose(p,q,s));}
    needsUpdate(){this.instanceMatrix.needsUpdate=true;if(this.instanceColor)this.instanceColor.needsUpdate=true;}
  }
  api.CustomInstancedMesh=CustomInstancedMesh;return api;
};
exports.get=()=>{if(!api)throw new Error('Storyboarder Three 尚未初始化');return api;};
