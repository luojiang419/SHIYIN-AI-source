/* 独立演示内核；不接入正式页面或生成服务。 */
(function (root) {
  'use strict';
  function plan(regions) {
    const result = [];
    let group = null;
    for (const region of regions) {
      const refs = region.references?.length || 0;
      if (refs > 6) throw Error(`标定 ${region.id} 的参考图超过 6 张`);
      if (!group || group.regions.length === 6 || group.references + refs > 6) {
        group = {id: result.length + 1, regions: [], references: 0};
        result.push(group);
      }
      group.regions.push(region);
      group.references += refs;
    }
    return result;
  }
  async function schedule(items, limit, task, signal) {
    if (!Number.isInteger(limit) || limit < 1) throw Error('并发数无效');
    let cursor = 0;
    await Promise.all(Array.from({length: Math.min(limit, items.length)}, async () => {
      while (!signal?.aborted && cursor < items.length) {
        const item = items[cursor++];
        await task(item);
      }
    }));
  }
  // 图层数组从下至上；原图永不被改写。蒙版与 RGB 分离，避免重复乘 alpha。
  function compose(base, width, height, layers) {
    const output = new Uint8ClampedArray(base);
    for (const layer of layers) {
      if (!layer.applied || !layer.visible || !layer.pixels) continue;
      const {x,y,w,h} = layer.box;
      if (![x,y,w,h].every(Number.isInteger) || x < 0 || y < 0 || w < 1 || h < 1 || x+w > width || y+h > height || layer.pixels.length !== w*h*4 || layer.mask.length !== w*h) throw Error('图层或蒙版尺寸不匹配');
      for (let py=0;py<h;py++) for (let px=0;px<w;px++) {
        const s=(py*w+px)*4, t=((y+py)*width+x+px)*4;
        const a=layer.mask[py*w+px]/255 * layer.opacity/100 * layer.pixels[s+3]/255;
        if (!a) continue;
        const da=output[t+3]/255, oa=a+da*(1-a);
        for (let c=0;c<3;c++) output[t+c]=Math.round((layer.pixels[s+c]*a+output[t+c]*da*(1-a))/oa);
        output[t+3]=Math.round(oa*255);
      }
    }
    return output;
  }
  function outsideChanged(base, result, width, height, layers) {
    const support = new Uint8Array(width*height);
    for (const l of layers) if (l.applied && l.visible && l.pixels && l.opacity > 0) {
      for(let py=0;py<l.box.h;py++) for(let px=0;px<l.box.w;px++) {
        const i=py*l.box.w+px;
        if(l.mask[i] && l.pixels[i*4+3]) support[(l.box.y+py)*width+l.box.x+px]=1;
      }
    }
    let count=0;
    for(let i=0;i<support.length;i++) if(!support[i] && [0,1,2,3].some(c=>base[i*4+c]!==result[i*4+c])) count++;
    return count;
  }
  const api={plan,schedule,compose,outsideChanged};
  if(typeof module==='object') module.exports=api; else root.AtlasBatch=api;
})(typeof window==='object'?window:globalThis);
