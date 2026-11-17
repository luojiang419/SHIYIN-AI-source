import * as THREE from '/static/vendor/js/three-0.160.0.module.js';

// 同一组世界坐标同时用于人物采样和路径指示；辅助线不加入可拾取物体或导出内容。
export class MotionPaths{
  constructor(){this.root=new THREE.Group();this.root.name='actor-motion-paths';this.routes=new Map();this.visible=true;}
  clear(){this.root.traverse(o=>o.geometry?.dispose());for(const route of this.routes.values()){route.core.dispose();route.glow.dispose();}this.root.clear();this.routes.clear();}
  rebuild(project){
    this.clear();
    for(const o of project.objects){
      if(o.kind!=='person'||!o.motion?.path?.length)continue;
      const group=new THREE.Group(),core=new THREE.MeshBasicMaterial({color:'#454a50',toneMapped:false}),glow=new THREE.MeshBasicMaterial({color:'#a6b3be',transparent:true,opacity:.16,depthWrite:false,toneMapped:false});
      const points=[o.position,...o.motion.path].map(p=>new THREE.Vector3(p[0],p[1]+.10,p[2]));
      const tube=(curve,radius,material)=>{const mesh=new THREE.Mesh(new THREE.TubeGeometry(curve,1,radius,6,false),material);mesh.renderOrder=3;group.add(mesh);};
      let untilArrow=1.4;
      for(let i=1;i<points.length;i++){
        const a=points[i-1],b=points[i],length=a.distanceTo(b);if(length<.0001)continue;
        const curve=new THREE.LineCurve3(a,b);tube(curve,.035,core);tube(curve,.085,glow);
        const direction=b.clone().sub(a).normalize();
        // 按累计距离布箭头；末端保留一个，短路径也可辨方向。
        const arrows=[];while(untilArrow<length){arrows.push(untilArrow);untilArrow+=2.8;}untilArrow-=length;
        if(i===points.length-1&&!arrows.some(d=>length-d<.55))arrows.push(Math.max(0,length-.20));
        for(const distance of arrows){const arrow=new THREE.Mesh(new THREE.ConeGeometry(.15,.42,3),core);arrow.position.copy(a).addScaledVector(direction,distance);arrow.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),direction);arrow.renderOrder=4;group.add(arrow);}
      }
      this.root.add(group);this.routes.set(o.id,{group,core,glow,actor:o});
    }
  }
  update({playing=false,moving=new Set(),now=performance.now()}={}){
    this.root.visible=this.visible;
    const breath=(Math.sin(now/900)+1)/2;
    for(const [id,route]of this.routes){route.group.visible=route.actor.visible&&!(playing&&moving.has(id));route.glow.opacity=.10+breath*.14;}
  }
  dispose(){this.clear();}
}
