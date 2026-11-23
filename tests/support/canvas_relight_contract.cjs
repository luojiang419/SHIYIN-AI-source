const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync('static/js/canvas.js', 'utf8');
function extract(name) {
    const start = source.indexOf(`function ${name}(`);
    assert(start >= 0, name);
    const end = source.indexOf('\nfunction ', start + 1);
    return source.slice(start, end < 0 ? undefined : end);
}
const context = {
    nodes: [], connections: [], window: {},
    CANVAS_MEDIA_OUTPUT_TYPES: ['generator', 'rh'], CANVAS_GENERATOR_TYPES: ['generator', 'rh', 'video'],
    wouldCreateGeneratorCycle: () => false,
    mediaRefsFromNode: node => node.refs || [], mediaKindForRef: ref => ref.kind || 'image',
    cloneClassicHistoryValue: value => JSON.parse(JSON.stringify(value)), serializableCanvasNode: node => ({...node}),
    beginClassicHistoryTransaction: () => ({}), commitClassicHistoryTransaction: (_, changes) => {context.changes = changes;},
    syncGeneratorInputs: () => {}, refreshGeneratorInputViews: () => {}, queueClassicSpecialRefresh: () => {}, scheduleSave: () => {},
};
vm.createContext(context);
for (const name of ['canConnect','remapRelightOwnership','saveRelightResult','syncRelightOutputs']) vm.runInContext(extract(name), context);
context.nodes = [
    {id:'generator',type:'generator'}, {id:'light',type:'relight',relightSourceUrl:'original.png'},
    {id:'group',type:'group',relightExportSourceId:'light'}, {id:'other',type:'relight'},
    {id:'output',type:'output',images:[]}, {id:'pose',type:'poseReplicate'},
];
assert(context.canConnect('generator','light'), '生成结果未就绪时也能保留待输入连线');
assert(context.canConnect('light','group'));
assert(!context.canConnect('other','group'), '其他打光节点不能接管导出组');
assert(context.canConnect('light','pose','target-image'));
assert(!context.canConnect('light','pose','invalid-role'));
context.wouldCreateGeneratorCycle = () => true;
assert(!context.canConnect('generator','light'), '拒绝循环');
assert(!context.canConnect('light','group'));
context.wouldCreateGeneratorCycle = () => false;
const copies = [{id:'g2',type:'group',relightExportSourceId:'light'}, {id:'i2',type:'image',relightSourceId:'light'}, {id:'o2',type:'output',images:[{url:'a',relightSourceId:'light'}]}];
context.remapRelightOwnership(copies,new Map([['light','l2']]));
assert.equal(copies[0].relightExportSourceId,'l2');
assert.equal(copies[1].relightSourceId,'l2');
assert.equal(copies[2].images[0].relightSourceId,'l2');
context.remapRelightOwnership(copies,new Map());
assert(!copies[0].relightExportSourceId && !copies[1].relightSourceId && !copies[2].images[0].relightSourceId, '单独复制快照不能抢旧组归属');
context.connections = [{from:'light',to:'output'}];
const light = context.nodes.find(n=>n.id==='light'), output = context.nodes.find(n=>n.id==='output');
context.saveRelightResult(light,{url:'result.png',width:640,height:400},{color:'#abcdef'});
assert.equal(light.outputWidth,640);assert.equal(light.outputHeight,400);
assert.equal(output.images.length,1);assert.equal(output.images[0].url,'result.png');
context.saveRelightResult(light,{url:'second.png',width:640,height:400},{color:'#123456'});
assert.equal(output.images.length,1, '更新下游不重复追加');
const replacement=context.changes.replacedNodes.find(n=>n.id==='light');
Object.assign(light,replacement.before);context.syncRelightOutputs(light);
assert.equal(light.outputUrl,'result.png');assert.equal(output.images[0].url,'result.png');
// 首次保存的撤销必须显式清空新增字段；画布历史恢复采用 Object.assign。
light.outputUrl='';light.relightSettings=null;
context.saveRelightResult(light,{url:'third.png',width:100,height:200},{});
Object.assign(light,context.changes.replacedNodes.find(n=>n.id==='light').before);
assert.equal(light.outputUrl,'');assert.equal(light.relightSettings,null);
console.log('重新打光连接、复制归属、保存撤销与下游同步检查通过');
