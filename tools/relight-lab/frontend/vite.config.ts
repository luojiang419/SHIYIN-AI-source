import { defineConfig } from 'vite';
import typegpu from 'unplugin-typegpu/vite';

export default defineConfig({
  base: '/relight-editor/',
  plugins: [typegpu({ include: [/\.m?[jt]sx?$/] })],
  build: { target: 'es2022' },
});
