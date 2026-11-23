// 将固定版本的编辑器作为兼容基座；新功能只维护 src/director/，不手工改压缩产物。
import {readFile,writeFile,readdir,unlink,stat,rm} from 'node:fs/promises';
import {resolve,dirname,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {build,transform} from 'esbuild';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const modelRoot=resolve(root,'static/director/models/storyboarder');
const modelManifest=JSON.parse(await readFile(resolve(modelRoot,'manifest.json'),'utf8'));
if(modelManifest.models.length!==6)throw new Error('Storyboarder 人物模型清单不完整');
for(const model of [...modelManifest.models,...(modelManifest.resources||[])]){
  const bytes=await readFile(resolve(modelRoot,model.file));
  if(bytes.toString('ascii',0,4)!=='glTF'||bytes.length!==model.size||createHash('sha256').update(bytes).digest('hex')!==model.sha256)throw new Error(`Storyboarder 模型校验失败：${model.file}；请从固定上游源码恢复`);
}
const upstreamRoot=resolve(root,'src/director/storyboarder/upstream');
const upstreamManifest=JSON.parse(await readFile(resolve(upstreamRoot,'manifest.json'),'utf8'));
for(const file of upstreamManifest.files){const bytes=await readFile(resolve(upstreamRoot,file.file));if(createHash('sha256').update(bytes.toString('utf8').replace(/\r\n/g,'\n')).digest('hex')!==file.sha256)throw new Error(`Storyboarder 上游原文件被改动：${file.file}`);}
const baseline=resolve(root,'static/director/assets/index-oQuo7db8.js');
const hash='47cb2f6ef2d38026b9b9c5fc8ba5a93503957f938dd8dc1d4219d619198da06a';
const raw=await readFile(baseline);
const canonical=raw.toString('utf8').replace(/\r\n/g,'\n');
if(createHash('sha256').update(canonical).digest('hex')!==hash)throw new Error('导演台兼容基座已变更，必须重新核对适配接口后构建');
let source=(await transform(canonical,{format:'esm',charset:'utf8',legalComments:'inline'})).code;
function patch(before,after) {
  if(source.split(before).length!==2)throw new Error(`导演台接口匹配失败：${before.slice(0,100)}`);
  source=source.replace(before,after);
}
patch('function Vu(r) {','function Vu(r) {\n  if (globalThis.__shiyinDirectorPreview) return;');
patch('function n(c, d = {}) {\n    const { trackUndo:', 'function n(c, d = {}) {\n    if (globalThis.__shiyinDirectorPreview) return;\n    const { trackUndo:');
patch('const v = g, x = c(v);','const v = g, raw = c(v), x = raw.project?.storyboarderAnimation ? {...raw,project:trimNativeAnimation(raw.project,raw.project.timeline.durationSeconds)} : raw;');
patch('if (e.undoBatchDepth > 0 || e.project === r) return;','if (globalThis.__shiyinDirectorPreview || e.undoBatchDepth > 0 || e.project === r) return;');
patch('}, replaceProject: (c) => {',`}, setDirectorMetadata: (director) => n(d => ({...d, project:{...d.project,director}})),
  setStoryboarderModel: (id, modelId) => n(d => ({...d, project:{...d.project,objects:d.project.objects.map(item=>item.id===id?{...item,characterRig:{...item.characterRig,storyboarderModel:modelId}}:item)}})),
  updateStoryboarderState: (id, storyboarder, baseline) => n(d => ({...d,project:editNativePose(d.project,id,storyboarder,d.timelineTime,{autoKey:!!d.storyboarderAutoKey,baseline})})),
  recordStoryboarderFrame: (id, pose, baseline) => n(d => ({...d,project:recordNativeFrame(d.project,id,d.timelineTime,pose,baseline)})),
  removeStoryboarderFrame: (id, time) => n(d => ({...d,project:removeNativeFrame(d.project,id,time)})),
  updateStoryboarderFrames: (id, frames) => n(d => {const project=upsertNativeTrack(d.project,id,frames);validateNativeAnimation(project);return {...d,project};}),
  clearStoryboarderFrames: (id) => n(d => ({...d,project:{...d.project,storyboarderAnimation:{version:1,tracks:nativeTracks(d.project).filter(track=>track.targetId!==id)}}})),
  applyDirectorProject: (project) => n(d => ({...d, project:Tm(jc(project)), timelineTime:0, timelinePlaying:false, timelineKeyframePreview:null})),
  replaceProject: (c) => {`);
patch('D.jsx(pH, {}), D.jsx(Y.Suspense,', 'D.jsx(pH, {}), D.jsx(ShiyinDirectorRuntimeLayer, {}), D.jsx(Y.Suspense,');
patch('const n = FU(r, e, t), i = { frame: n, ...UU(r, n) };','const n = FU(r, e, t), i = sampleNativeProject(r,e,{ frame: n, ...UU(r, n) });');
patch('project: { ...d.project, timeline: { ...d.project.timeline, durationSeconds: g } }',
  'project: trimNativeAnimation({ ...d.project, timeline: { ...d.project.timeline, durationSeconds: g } },g)');
patch('function Tm(r) {','function Tm(r) {\n r=trimNativeAnimation(r,r.timeline?.durationSeconds??10);');
patch('project: { ...r.project, objects: n, cameras: h, activeCameraId:', 'project: { ...r.project, ...copyNativeTracks(r.project,s), objects: n, cameras: h, activeCameraId:');
patch('[ze, ht] = Y.useState(true)', '[ze, ht] = ShiyinNativeLoop()');
patch('lt = je + (Ce - ie) / 1e3', 'lt = je + (Ce - ie) / 1e3 * (Le.getState().storyboarderPlaybackRate ?? 1)');
patch('const X = VV + HV + S + (B ? F : 0);',`Y.useLayoutEffect(() => {
    const api = {capture:() => r === "camera" && I ? I : ne(), restore: view => {z("director"); ae(view);}};
    globalThis.ShiyinDirectorViewport = api;
    return () => {if(globalThis.ShiyinDirectorViewport === api) delete globalThis.ShiyinDirectorViewport;};
  }, [r, I, b]);
  const X = VV + HV + S + (B ? F : 0);`);
patch('const g = await KB({ canvas: d, durationSeconds: c, renderFrame:', 'const g = await globalThis.ShiyinDirectorEnhancements.recordVideo({ canvas: d, durationSeconds: c, renderFrame:');
patch('LB({ blob: g, fileName: `${s.name || "导演台"}.mp4`, width: Ma.width, height: Ma.height, durationSeconds: c });',
  'await globalThis.ShiyinDirectorEnhancements.sendVideo({ blob: g, fileName: `${s.name || "导演台"}.mp4`, width: Ma.width, height: Ma.height, durationSeconds: c });');
patch('h.setPixelRatio(1), h.setSize(Ma.width, Ma.height, false), h.outputColorSpace = r.outputColorSpace,',
  'h.shadowMap.enabled = r.shadowMap.enabled, h.shadowMap.type = r.shadowMap.type, h.setPixelRatio(1), h.setSize(Ma.width, Ma.height, false), h.outputColorSpace = r.outputColorSpace,');
// 保留原工程/界面，角色渲染和骨骼交互由可维护的 Shot Generator 适配管线完整替换。
patch('D.jsx(Dj, { bodyType: e.bodyType, color: e.color, onLabelAnchorYChange: E, rigState: e.characterRig })',
  'D.jsx(storyboarderEngine.Character, { objectId:e.id, bodyType: e.bodyType, color: e.color, onLabelAnchorYChange: E, rigState: e.characterRig })');
patch('function Jj({ asset: r, item: e, selected: t, showLabels: n, transformMode: i, transformable: s, translationSnap: o, onSelect: l }) {',
  'function Jj({ asset: r, item: e, selected: t, showLabels: n, transformMode: i, transformable: s, translationSnap: o, onSelect: l }) {\n const editingJoints=Le(state=>Boolean(state.storyboarderPoseEditing));');
patch('return !t || !s ? R :', 'return !t || !s || (e.kind === "character" && editingJoints) ? R :');
patch('{ label: "姿势", active: r === "pose", onClick: () => e("pose") }',
  '{ label: "原生关节", active: false, onClick: () => {e("properties"); Le.setState({storyboarderPoseEditing:true});} }');
patch('updateScene: (c) => n((d) => ({ ...d, project: { ...d.project, scene: { ...d.project.scene, ...c } } }))',
  'updateScene: (c) => n((d) => ({ ...d, project: { ...d.project, scene: { ...d.project.scene, ...(Object.hasOwn(c,"backgroundColor")?{directorBackground:"custom"}:{}), ...c } } }))');
patch('backgroundColor: i.backgroundColor, panoramaAsset:',
  'backgroundColor: globalThis.ShiyinDirectorEnhancements?.backgroundColor(i) ?? i.backgroundColor, panoramaAsset:');
patch('n.showGround ? D.jsxs("mesh", { position:',
  'n.showGround ? D.jsxs("mesh", { name:"director-theme-ground", position:');
patch('H2.createRoot(document.getElementById("root"))', `const storyboarderEngine=createStoryboarderEngine({THREE:aU,React:Y,jsx:D,useLoader:Im,useThree:Nn,useFrame:yd,GLTFLoader:W5,TransformControls:Hz,store:Le});
H2.createRoot(document.getElementById("root"))`);
source=`import {createStoryboarderEngine} from './src/director/storyboarder/engine.mjs';
import {sampleNativeProject,editNativePose,recordNativeFrame,removeNativeFrame,upsertNativeTrack,validateNativeAnimation,nativeTracks,trimNativeAnimation,copyNativeTracks} from './src/director/storyboarder/animation.mjs';\n`+source;
source+=`
function ShiyinNativeLoop(){const value=Le(s=>s.storyboarderLoop??true);return [value,update=>Le.setState(s=>({storyboarderLoop:typeof update==="function"?update(s.storyboarderLoop??true):update}))];}
function ShiyinDirectorRuntimeLayer() {
  const context=Nn(), project=Le(state=>state.project);
  Y.useLayoutEffect(()=>globalThis.ShiyinDirectorEnhancements?.connectRuntime(context),[context.scene,context.camera,context.gl,context.controls]);
  Y.useLayoutEffect(()=>{globalThis.ShiyinDirectorEnhancements?.applyEnvironment(context,project);},[context.scene,context.camera,context.gl,project.scene,project.objects]);
  return null;
}
export {Le as store, aU as THREE, Ca as sampleProject, FC as viewToCameraPosition, pm as lookAtRotation, s1 as posePresets, storyboarderEngine};
`;
const outdir=resolve(root,'static/director/assets');
const result=await build({absWorkingDir:root,entryPoints:{workbench:'src/director/workbench.mjs'},bundle:true,format:'esm',target:'chrome110',
  minify:true,charset:'utf8',legalComments:'inline',outdir,entryNames:'[name]-[hash]',assetNames:'[name]-[hash]',metafile:true,
  plugins:[{name:'director-compatibility-core',setup(builder){
    builder.onResolve({filter:/^three$/},args=>args.importer.includes(`${sep}storyboarder${sep}upstream${sep}`)?{path:'three',namespace:'storyboarder-three'}:undefined);
    builder.onLoad({filter:/.*/,namespace:'storyboarder-three'},()=>({contents:`module.exports=require('./src/director/storyboarder/three-compat.cjs').get();`,loader:'js',resolveDir:root}));
    builder.onResolve({filter:/three-instanced-mesh$/},()=>({path:'instancing',namespace:'storyboarder-instancing'}));
    builder.onLoad({filter:/.*/,namespace:'storyboarder-instancing'},()=>({contents:'module.exports=function(){};',loader:'js'}));
    builder.onLoad({filter:/storyboarder[\\/]upstream[\\/].*\.js$/},async args=>{
      let contents=await readFile(args.path,'utf8');
      if(/\bTHREE\b/.test(contents)&&!/(?:const|let|var)\s+THREE\s*=/.test(contents))contents='const THREE=require("three");\n'+contents;
      return {contents,loader:'js',resolveDir:dirname(args.path)};
    });
    builder.onResolve({filter:/^director:legacy$/},()=>({path:'legacy',namespace:'director'}));
    builder.onLoad({filter:/.*/,namespace:'director'},()=>({contents:source,loader:'js',resolveDir:root}));
  }}]});
const outputs=Object.keys(result.metafile.outputs);
const script=outputs.find(name=>name.endsWith('.js')),style=outputs.find(name=>name.endsWith('.css'));
if(!script||!style)throw new Error('导演台构建未返回 JS/CSS');
const index=resolve(root,'static/director/index.html');
let html=await readFile(index,'utf8');
html=html.replace(/<script type="module" crossorigin src="[^"]+"><\/script>/,`<script type="module" crossorigin src="/${script}?v=0.0.0"></script>`)
  .replace(/<link rel="stylesheet" crossorigin href="[^"]+">/,`<link rel="stylesheet" crossorigin href="/${style}?v=0.0.0">`);
await writeFile(index,html);
const notices=await Promise.all([readFile(resolve(root,'src/director/NOTICE'),'utf8'),readFile(resolve(root,'node_modules/mp4-muxer/LICENSE'),'utf8'),readFile(resolve(root,'src/director/storyboarder/NOTICE'),'utf8'),readFile(resolve(root,'src/director/storyboarder/UPSTREAM-LICENSE.txt'),'utf8')]);
await writeFile(resolve(root,'static/director/NOTICE'),notices.join('\n\nMP4 封装依赖许可：\n\n'));
const keep=new Set(outputs.map(name=>resolve(root,name)));
for(const name of await readdir(outdir))if(/^workbench-[\w-]+\.(?:js|css)$/.test(name)&&!keep.has(resolve(outdir,name)))await unlink(resolve(outdir,name));
console.log(`导演台构建完成：${script}；${style}；兼容基座 SHA256 已核对`);
async function cacheSize(directory){let size=0;for(const entry of await readdir(directory,{withFileTypes:true}).catch(()=>[])){if(entry.isSymbolicLink())continue;const path=resolve(directory,entry.name);size+=entry.isDirectory()?await cacheSize(path):(await stat(path).catch(()=>({size:0}))).size;}return size;}
for(const name of ['.build','.codex-tmp']){const directory=resolve(root,name),size=await cacheSize(directory);if(size>20*1024**3){await rm(directory,{recursive:true,force:true});console.log(`已清空超限可再生缓存 ${name}：${(size/1024**3).toFixed(2)} GiB`);}else console.log(`缓存 ${name}：${(size/1024**3).toFixed(2)} GiB / 20 GiB`);}
