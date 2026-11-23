/* 无 DOM 的原像素合成内核，浏览器与 Node 验收共用。 */
(function (root) {
  'use strict';
  function compose(base, width, height, patches) {
    const output = new Uint8ClampedArray(base);
    for (const patch of patches) {
      if (patch.visible === false) continue;
      const { x, y, w, h } = patch.box;
      if (![x,y,w,h].every(Number.isInteger) || x < 0 || y < 0 || w < 1 || h < 1 || x+w > width || y+h > height || patch.pixels.length !== w*h*4) throw new Error('补丁尺寸或坐标无效');
      for (let py=0; py<h; py++) for (let px=0; px<w; px++) {
        const target=((y+py)*width+x+px)*4, source=(py*w+px)*4;
        const distance=Math.min(px,py,w-1-px,h-1-py);
        const t=patch.feather ? Math.min(1,distance/patch.feather) : 1;
        const alpha=(1-Math.cos(t*Math.PI))/2 * patch.pixels[source+3]/255;
        // 覆盖有效补丁只执行一次羽化，不以历史扁平图作为底稿。
        if(alpha===0)continue;
        const destAlpha=output[target+3]/255, finalAlpha=alpha+destAlpha*(1-alpha);
        for (let c=0;c<3;c++) output[target+c]=Math.round((output[target+c]*destAlpha*(1-alpha)+patch.pixels[source+c]*alpha)/finalAlpha);
        output[target+3]=Math.round(finalAlpha*255);
      }
    }
    return output;
  }
  function outsideChanged(base, result, width, height, patches) {
    const support=new Uint8Array(width*height);
    for (const p of patches) if (p.visible!==false) for(let y=p.box.y;y<p.box.y+p.box.h;y++) support.fill(1,y*width+p.box.x,y*width+p.box.x+p.box.w);
    let count=0;
    for(let i=0;i<width*height;i++) if(!support[i] && [0,1,2,3].some(c=>base[i*4+c]!==result[i*4+c])) count++;
    return count;
  }
  function overlaps(a,b) { return a.x<b.x+b.w && a.x+a.w>b.x && a.y<b.y+b.h && a.y+a.h>b.y; }
  const api={compose,outsideChanged,overlaps};
  if(typeof module==='object') module.exports=api; else root.AtlasPixels=api;
})(typeof window==='object'?window:globalThis);
