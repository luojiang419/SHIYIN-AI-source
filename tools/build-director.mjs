// 将固定版本的编辑器作为兼容基座；新功能只维护 src/director/，不手工改压缩产物。
import {readFile,writeFile,readdir,unlink} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {build,transform} from 'esbuild';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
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
patch('if (e.undoBatchDepth > 0 || e.project === r) return;','if (globalThis.__shiyinDirectorPreview || e.undoBatchDepth > 0 || e.project === r) return;');
patch('}, replaceProject: (c) => {',`}, setDirectorMetadata: (director) => n(d => ({...d, project:{...d.project,director}})),
  applyDirectorProject: (project) => n(d => ({...d, project:Tm(jc(project)), timelineTime:0, timelinePlaying:false, timelineKeyframePreview:null})),
  replaceProject: (c) => {`);
patch('D.jsx(pH, {}), D.jsx(Y.Suspense,', 'D.jsx(pH, {}), D.jsx(ShiyinDirectorRuntimeLayer, {}), D.jsx(Y.Suspense,');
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
source+=`
function ShiyinDirectorRuntimeLayer() {
  const context=Nn(), project=Le(state=>state.project);
  Y.useLayoutEffect(()=>globalThis.ShiyinDirectorEnhancements?.connectRuntime(context),[context.scene,context.camera,context.gl,context.controls]);
  Y.useLayoutEffect(()=>{globalThis.ShiyinDirectorEnhancements?.applyEnvironment(context,project);},[context.scene,context.camera,context.gl,project.scene,project.objects]);
  return null;
}
export {Le as store, aU as THREE, Ca as sampleProject, FC as viewToCameraPosition, pm as lookAtRotation, s1 as posePresets};
`;
const outdir=resolve(root,'static/director/assets');
const result=await build({absWorkingDir:root,entryPoints:{workbench:'src/director/workbench.mjs'},bundle:true,format:'esm',target:'chrome110',
  minify:true,charset:'utf8',legalComments:'inline',outdir,entryNames:'[name]-[hash]',assetNames:'[name]-[hash]',metafile:true,
  plugins:[{name:'director-compatibility-core',setup(builder){
    builder.onResolve({filter:/^director:legacy$/},()=>({path:'legacy',namespace:'director'}));
    builder.onLoad({filter:/.*/,namespace:'director'},()=>({contents:source,loader:'js',resolveDir:root}));
  }}]});
const outputs=Object.keys(result.metafile.outputs);
const script=outputs.find(name=>name.endsWith('.js')),style=outputs.find(name=>name.endsWith('.css'));
if(!script||!style)throw new Error('导演台构建未返回 JS/CSS');
const index=resolve(root,'static/director/index.html');
let html=await readFile(index,'utf8');
html=html.replace(/<script type="module" crossorigin src="[^"]+"><\/script>/,`<script type="module" crossorigin src="/${script}"></script>`)
  .replace(/<link rel="stylesheet" crossorigin href="[^"]+">/,`<link rel="stylesheet" crossorigin href="/${style}">`);
await writeFile(index,html);
const notices=await Promise.all([readFile(resolve(root,'src/director/NOTICE'),'utf8'),readFile(resolve(root,'node_modules/mp4-muxer/LICENSE'),'utf8')]);
await writeFile(resolve(root,'static/director/NOTICE'),notices.join('\n\nMP4 封装依赖许可：\n\n'));
const keep=new Set(outputs.map(name=>resolve(root,name)));
for(const name of await readdir(outdir))if(/^workbench-[\w-]+\.(?:js|css)$/.test(name)&&!keep.has(resolve(outdir,name)))await unlink(resolve(outdir,name));
console.log(`导演台构建完成：${script}；${style}；兼容基座 SHA256 已核对`);
