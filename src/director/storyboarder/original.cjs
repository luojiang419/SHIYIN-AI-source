exports.load=function(three){
  require('./three-compat.cjs').install(three);
  return {
    SGIkHelper:require('./upstream/shared/IK/SGIkHelper.js'),
    BonesHelper:require('./upstream/xr/src/three/BonesHelper.js'),
    ObjectRotationControl:require('./upstream/shared/IK/objects/ObjectRotationControl.js'),
  };
};
