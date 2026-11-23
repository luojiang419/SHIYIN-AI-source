import {build} from 'esbuild';
import {resolve} from 'node:path';
import {readFile,writeFile,copyFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const root=resolve(import.meta.dirname,'..');
// 只提取共享主题语义变量，避免导入全局页面选择器影响三维编辑器布局。
const unifiedTheme=(await readFile(resolve(root,'static/css/studio-unified.css'),'utf8')).replace(/\/\*[\s\S]*?\*\//g,'');
const themeBlocks={};
for(const match of unifiedTheme.matchAll(/([^{}]+)\{([^{}]*)\}/g)){
  const vars=match[2].match(/--studio-[a-z-]+\s*:[^;]+;/g);
  if(!vars?.some(v=>/^--studio-bg\s*:/.test(v)))continue;
  const mode=match[1].includes('pure-white')?'pure-white':match[1].includes('studio-theme-dark')?'dark':match[1].trim()===':root'?'light':null;
  if(mode&&!themeBlocks[mode])themeBlocks[mode]=vars.join('\n');
}
if(Object.keys(themeBlocks).length!==3)throw new Error('AI片场共享主题变量提取失败');
const themeCss=Object.entries(themeBlocks).map(([mode,vars])=>`${mode==='dark'?':root,':''}:root[data-theme="${mode}"]{color-scheme:${mode==='dark'?'dark':'light'};${vars}}`).join('\n');
const themePlugin={name:'ai-set-theme',setup(b){b.onResolve({filter:/^ai-set-theme$/},()=>({path:'theme',namespace:'ai-set-theme'}));b.onLoad({filter:/.*/,namespace:'ai-set-theme'},()=>({contents:themeCss,loader:'css'}));}};
const manifest=JSON.parse(await readFile(resolve(root,'third_party/three-r160-addons/manifest.json'),'utf8'));
for(const file of manifest.files){const text=(await readFile(resolve(root,'third_party/three-r160-addons',file.path),'utf8')).replace(/\r\n/g,'\n');if(createHash('sha256').update(text).digest('hex')!==file.sha256)throw new Error('Three.js固定资源摘要不一致：'+file.path);}
await build({absWorkingDir:root,entryPoints:['src/ai-set/workbench.mjs'],bundle:true,format:'esm',target:'chrome110',minify:true,charset:'utf8',outfile:'static/ai-set/workbench.js',loader:{'.svg':'text'},external:['/static/*'],plugins:[themePlugin,{name:'shared-three',setup(b){b.onResolve({filter:/^three$/},()=>({path:'/static/vendor/js/three-0.160.0.module.js',external:true}));}}]});
const quickjsVersion=JSON.parse(await readFile(resolve(root,'node_modules/@jitl/quickjs-wasmfile-release-sync/package.json'),'utf8')).version;
if(quickjsVersion!=='0.31.0')throw new Error('QuickJS固定版本不符');
const wasm=await readFile(resolve(root,'node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm'));
await copyFile(resolve(root,'node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm'),resolve(root,'static/ai-set/program-runtime.wasm'));
await writeFile(resolve(root,'static/ai-set/program-runtime.json'),JSON.stringify({version:quickjsVersion,sha256:createHash('sha256').update(wasm).digest('hex'),bytes:wasm.length},null,2)+'\n');
await build({absWorkingDir:root,entryPoints:['src/ai-set/program-worker.mjs'],bundle:true,format:'esm',platform:'browser',target:'chrome110',minify:true,charset:'utf8',outfile:'static/ai-set/program-worker.js',external:['node:*']});
console.log('AI片场构建完成：static/ai-set/workbench.js 与 workbench.css');

await build({absWorkingDir:root,entryPoints:['src/ai-set/shared.mjs'],bundle:true,format:'esm',target:'chrome110',minify:true,charset:'utf8',outfile:'static/ai-set/shared.js',plugins:[{name:'standalone-three',setup(b){b.onResolve({filter:/^(?:three|\/static\/vendor\/js\/three-0.160.0.module.js)$/},()=>({path:resolve(root,'static/vendor/js/three-0.160.0.module.js')}));}}]});
await writeFile(resolve(root,'static/ai-set/NOTICE'),'Three.js r160 与 addons（MIT）\n'+await readFile(resolve(root,'third_party/three-r160-addons/LICENSE'),'utf8')+'\n\nmp4-muxer（MIT）\n'+await readFile(resolve(root,'node_modules/mp4-muxer/LICENSE'),'utf8')+'\n\nPhosphor Icons 2.1.1 Duotone（MIT）\n'+await readFile(resolve(root,'third_party/phosphor-ai-set/LICENSE'),'utf8')+'\n\nQuickJS / quickjs-emscripten 0.31.0（MIT）\n'+await readFile(resolve(root,'node_modules/@jitl/quickjs-wasmfile-release-sync/LICENSE'),'utf8'));
// 上游GLSL模板保留原文件；只清理生成JS的行尾空白，不改着色器语义。
for(const name of ['workbench.js','shared.js']){const path=resolve(root,'static/ai-set',name),code=await readFile(path,'utf8');await writeFile(path,code.replace(/[\t ]+$/gm,''));}
