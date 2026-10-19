/* 文本演示像素引擎：供正式 Atlas 页面的文本适配层使用。 */
(() => {
  'use strict';
  window.createAtlasTextRenderer = fonts => {
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
    const clamp=(v,min,max)=>Math.min(max,Math.max(min,v));
    let sourcePixels=null;const repairCache=new Map(),patchImages=new Map();
  function fontFor(layer, size) {
    const family = fonts.get(layer.font)?.family || 'sans-serif';
    return `${layer.bold ? '700' : '400'} ${size}px ${family === 'sans-serif' ? family : '"' + family + '"'}`;
  }
  function layout(layer) {
    const padding = Math.max(2, Math.min(layer.w, layer.h) * .035), width = layer.w - padding * 2, height = layer.h - padding * 2;
    function wrap(size) {
      ctx.font = fontFor(layer, size);
      const lines = [];
      for (const paragraph of layer.text.replace(/\r\n?/g, '\n').split('\n')) {
        let line = '';
        for (const char of Array.from(paragraph)) {
          if (line && ctx.measureText(line + char).width > width) { lines.push(line); line = char; }
          else line += char;
        }
        lines.push(line);
      }
      return lines;
    }
    let size = layer.size, lines = wrap(size);
    if (layer.autoFit) {
      let low = 4, high = layer.size;
      for (let i = 0; i < 12; i++) {
        const mid = (low + high) / 2, check = wrap(mid);
        const fits = check.length * mid * layer.lineHeight <= height && check.every(line => ctx.measureText(line).width <= width);
        if (fits) low = mid; else high = mid;
      }
      size = Math.floor(low * 10) / 10; lines = wrap(size);
    }
    return { size, lines, padding, lineStep: size * layer.lineHeight, height };
  }
  function sampledColor(x, y) {
    const offset = (clamp(Math.round(y), 0, canvas.height - 1) * canvas.width + clamp(Math.round(x), 0, canvas.width - 1)) * 4;
    return Array.from(sourcePixels.data.subarray(offset, offset + 4));
  }
  function repair(layer) {
    if (layer.repair === 'none') return null;
    if (layer.repair === 'ai') return patchImages.get(layer.backgroundPatch)||null;
    const key = JSON.stringify([layer.x, layer.y, layer.w, layer.h, layer.repair, layer.fill]);
    if (repairCache.has(key)) return repairCache.get(key);
    const patch = document.createElement('canvas'); patch.width = layer.w; patch.height = layer.h;
    const patchCtx = patch.getContext('2d');
    if (layer.repair === 'color') { patchCtx.fillStyle = layer.fill; patchCtx.fillRect(0, 0, layer.w, layer.h); }
    else if (layer.repair === 'solid') {
      const samples = [];
      for (let i = 0; i < 80; i++) {
        const u = (i + .5) / 80;
        if (layer.y > 1) samples.push(sampledColor(layer.x + layer.w * u, layer.y - 2));
        if (layer.y + layer.h < canvas.height - 1) samples.push(sampledColor(layer.x + layer.w * u, layer.y + layer.h + 1));
        if (layer.x > 1) samples.push(sampledColor(layer.x - 2, layer.y + layer.h * u));
        if (layer.x + layer.w < canvas.width - 1) samples.push(sampledColor(layer.x + layer.w + 1, layer.y + layer.h * u));
      }
      if (!samples.length) samples.push(sampledColor(0, 0));
      const color = [0, 1, 2, 3].map(channel => samples.map(value => value[channel]).sort((a, b) => a - b)[Math.floor(samples.length / 2)]);
      patchCtx.fillStyle = `rgba(${color[0]},${color[1]},${color[2]},${color[3] / 255})`; patchCtx.fillRect(0, 0, layer.w, layer.h);
    } else {
      // 四边的原图样本做反距离插值。适用于平滑底色，不宣称为纹理修复。
      const data = patchCtx.createImageData(layer.w, layer.h);
      const top = Array.from({ length: layer.w }, (_, x) => sampledColor(layer.x + x, layer.y - 2));
      const bottom = Array.from({ length: layer.w }, (_, x) => sampledColor(layer.x + x, layer.y + layer.h + 1));
      const left = Array.from({ length: layer.h }, (_, y) => sampledColor(layer.x - 2, layer.y + y));
      const right = Array.from({ length: layer.h }, (_, y) => sampledColor(layer.x + layer.w + 1, layer.y + y));
      for (let y = 0; y < layer.h; y++) for (let x = 0; x < layer.w; x++) {
        const weights = [1 / (y + 2) ** 2, 1 / (layer.h - y + 1) ** 2, 1 / (x + 2) ** 2, 1 / (layer.w - x + 1) ** 2];
        const total = weights.reduce((a, b) => a + b, 0), offset = (y * layer.w + x) * 4;
        for (let channel = 0; channel < 4; channel++) data.data[offset + channel] = Math.round((top[x][channel] * weights[0] + bottom[x][channel] * weights[1] + left[y][channel] * weights[2] + right[y][channel] * weights[3]) / total);
      }
      patchCtx.putImageData(data, 0, 0);
    }
    if (repairCache.size > 24) repairCache.clear();
    repairCache.set(key, patch); return patch;
  }

    function estimateSize(rect,fontId){
      if(!sourcePixels)return null;
      const factor=Math.max(1,Math.ceil(Math.sqrt(rect.w*rect.h/350000))),width=Math.ceil(rect.w/factor),height=Math.ceil(rect.h/factor);
      const samples=[];
      for(let i=0;i<100;i++){
        const u=(i+.5)/100;
        samples.push(sampledColor(rect.x+rect.w*u,rect.y),sampledColor(rect.x+rect.w*u,rect.y+rect.h-1),sampledColor(rect.x,rect.y+rect.h*u),sampledColor(rect.x+rect.w-1,rect.y+rect.h*u));
      }
      const bg=[0,1,2].map(k=>samples.map(c=>c[k]).sort((a,b)=>a-b)[Math.floor(samples.length/2)]);
      const distance=c=>Math.sqrt(((c[0]-bg[0])**2+(c[1]-bg[1])**2+(c[2]-bg[2])**2)/3);
      const distances=samples.map(distance).sort((a,b)=>a-b),noise=distances[Math.floor(distances.length*.8)];
      if(noise>48)return {status:'uncertain',reason:'背景纹理或边缘干扰较多，建议手动输入字号'};
      const threshold=Math.max(22,noise*2+12),mask=new Uint8Array(width*height),queue=new Int32Array(width*height),rows=new Uint32Array(height),columns=new Uint32Array(width);
      for(let y=0;y<height;y++)for(let x=0;x<width;x++){
        const c=sampledColor(rect.x+x*factor,rect.y+y*factor);
        if(c[3]>100&&distance(c)>threshold)mask[y*width+x]=1;
      }
      let foreground=0,edgePixels=0,borderComponents=0,components=[];
      for(let offset=0;offset<mask.length;offset++){
        if(mask[offset]!==1)continue;
        let head=0,tail=1;queue[0]=offset;mask[offset]=2;let minX=width,maxX=0,minY=height,maxY=0;
        while(head<tail){
          const at=queue[head++],x=at%width,y=Math.floor(at/width);minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);
          for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
            if(!dx&&!dy)continue;const nx=x+dx,ny=y+dy;if(nx<0||nx>=width||ny<0||ny>=height)continue;const next=ny*width+nx;
            if(mask[next]===1){mask[next]=2;queue[tail++]=next;}
          }
        }
        const w=maxX-minX+1,h=maxY-minY+1;
        if((minX===0||minY===0||maxX===width-1||maxY===height-1)&&tail>Math.max(20,width*height*.001)){borderComponents++;continue;}
        if(tail<Math.max(2,Math.round(3/factor))||w>width*.85&&h<Math.max(3,height*.04)||h>height*.94&&w>width*.5)continue;
        components.push({w,h,area:tail});
        for(let i=0;i<tail;i++){const at=queue[i],x=at%width,y=Math.floor(at/width);rows[y]++;columns[x]++;foreground++;if(x===0||y===0||x===width-1||y===height-1)edgePixels++;}
      }
      if(!foreground||foreground/(width*height)>.55)return {status:'uncertain',reason:'未分离出清晰文字，请完整框住文字并留边距'};
      const runs=[];let start=-1;
      for(let y=0;y<=height;y++){
        if(y<height&&rows[y]>=Math.max(1,Math.floor(width*.002))){if(start<0)start=y;}
        else if(start>=0){runs.push([start,y-1]);start=-1;}
      }
      if(!runs.length)return {status:'uncertain',reason:'文字对比度不足，建议手动调整字号'};
      const main=Math.max(...runs.map(([a,b])=>b-a+1)),gap=Math.max(2,Math.min(main*.3,height*.12));
      const lines=[];
      for(const run of runs){const previous=lines.at(-1);if(previous&&run[0]-previous[1]-1<=gap)previous[1]=run[1];else lines.push([...run]);}
      const heights=lines.map(([a,b])=>b-a+1).filter(h=>h>=Math.max(4,main*.45)).sort((a,b)=>a-b);
      if(!heights.length)return {status:'uncertain',reason:'文字像素不足，建议放大选区或手动输入'};
      const inkHeight=heights[Math.floor(heights.length/2)]*factor;
      // 用实际已加载字体的字面高度校准；识别的是栅格字形，无法读取源设计文件字号元数据。
      const shapes=components.filter(c=>c.h*factor>inkHeight*.5).map(c=>c.w/c.h).sort((a,b)=>a-b);
      const latin=shapes.length&&shapes[Math.floor(shapes.length/2)]<.73;
      const line=lines.reduce((best,next)=>next[1]-next[0]>best[1]-best[0]?next:best,lines[0]);
      const span=line[1]-line[0]+1,band=(a,b)=>{let n=0;for(let y=Math.floor(a);y<=Math.floor(b);y++)n+=rows[y]||0;return n/Math.max(1,b-a+1);};
      const descender=latin&&band(line[0]+span*.81,line[1])<band(line[0]+span*.35,line[0]+span*.72)*.53;
      const font={font:fontId,bold:false};ctx.save();ctx.font=fontFor(font,100);
      const metrics=ctx.measureText(latin?(descender?'Ag':'H'):'国永田'),ratio=(metrics.actualBoundingBoxAscent+metrics.actualBoundingBoxDescent)/100||.95;ctx.restore();
      const size=clamp(Math.round(inkHeight/ratio),4,1200),low=!!borderComponents||latin||components.length<3||edgePixels/foreground>.05||noise>20||lines.length>5;
      return {status:'estimated',size,inkHeight,lineCount:heights.length,confidence:low?'low':'high',reason:low?'字体差异、字形较少或背景干扰，建议核对':'按原图字形像素高度估算',algorithm:'local-ink-height-v1'};
    }
    return {
      canvas,
      estimateSize,
      async prepare(layers){
        for(const layer of layers){
          if(!layer.backgroundPatch||patchImages.has(layer.backgroundPatch))continue;
          if(!/^data:image\/png;base64,[A-Za-z0-9+/]*={0,2}$/.test(layer.backgroundPatch))throw Error('背景修复图片无效');
          const image=new Image();image.src=layer.backgroundPatch;await image.decode();patchImages.set(layer.backgroundPatch,image);
        }
      },
      setSource(image,width,height){canvas.width=width;canvas.height=height;ctx.drawImage(image,0,0,width,height);sourcePixels=ctx.getImageData(0,0,width,height);repairCache.clear();},
      paint(base,layers){
        ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(base,0,0,canvas.width,canvas.height);
        const sizes={};
        for(const layer of layers){
          if(!layer.visible)continue;
          const patch=repair(layer);if(patch){ctx.clearRect(layer.x,layer.y,layer.w,layer.h);ctx.drawImage(patch,layer.x,layer.y,layer.w,layer.h);}
          const info=layout(layer);sizes[layer.id]=info.size;
          ctx.save();ctx.beginPath();ctx.rect(layer.x,layer.y,layer.w,layer.h);ctx.clip();
          ctx.font=fontFor(layer,info.size);ctx.fillStyle=layer.color;ctx.textBaseline='middle';ctx.textAlign=layer.align;
          const x=layer.align==='left'?layer.x+info.padding:layer.align==='right'?layer.x+layer.w-info.padding:layer.x+layer.w/2;
          const y=layer.y+(layer.h-info.lines.length*info.lineStep)/2+info.lineStep/2;
          info.lines.forEach((line,i)=>ctx.fillText(line,x,y+i*info.lineStep));ctx.restore();
        }
        return sizes;
      }
    };
  };
})();
