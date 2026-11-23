import { defineConfig } from 'vite';
import typegpu from 'unplugin-typegpu/vite';
import {readFileSync} from 'node:fs';

export default defineConfig({
  base: '/static/relight-editor/',
  plugins: [typegpu({ include: [/\.m?[jt]sx?$/] }), {
    name: 'relight-licenses',
    generateBundle(){
      for(const name of ['LICENSE','THIRD_PARTY_NOTICES.md']){
        this.emitFile({type:'asset',fileName:name,source:readFileSync(new URL('./vendor/'+name,import.meta.url),'utf8')});
      }
    },
  }],
  build: { target: 'es2022', outDir: '../../../static/relight-editor', emptyOutDir: true },
});
