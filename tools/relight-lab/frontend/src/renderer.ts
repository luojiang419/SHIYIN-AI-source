import { tgpu, d, common } from 'typegpu';
import { DepthParams, RelightParams, surfaceKernel, surfaceLayout,
  relightFragment, relightLayout, relightFrameLayout } from '../vendor/shaders';

export const defaults = {
  lightPosition: [0.28, 0.3], lightZ: 0.6, color: '#ffd6ab',
  exposure: 0.48, intensity: 2.1, relief: 0.85, specular: 0.15, shadow: 0.55, occlusion: 0.35,
};
export type Settings = typeof defaults;

/** 复用上游表面重建与打光 shader；深度输入改为软件已有模型输出。 */
export async function createRenderer(canvas: HTMLCanvasElement, source: ImageBitmap, depth: ImageBitmap, onError:(error:Error)=>void = ()=>{}) {
  if (!navigator.gpu) throw new Error('当前浏览器未启用 WebGPU，请使用开启硬件加速的新版 Chrome 或 Edge。');
  const root = await tgpu.init();
  try {
    const sourceWidth=source.width, sourceHeight=source.height;
    if(Math.max(sourceWidth,sourceHeight)>root.device.limits.maxTextureDimension2D){
      throw new Error(`图片长边超过当前显卡纹理上限 ${root.device.limits.maxTextureDimension2D} 像素，请先缩小图片。`);
    }
    const context = root.configureContext({canvas, alphaMode:'opaque'});
    const size: [number, number] = [depth.width, depth.height];
    const aspect = source.width / source.height;
    const params = root.createBuffer(RelightParams).$usage('uniform');
    const depthParams = root.createBuffer(DepthParams, {outputSize:d.vec2u(...size), reset:1}).$usage('uniform');
    const dc = new OffscreenCanvas(...size);
    const cx = dc.getContext('2d')!;
    cx.drawImage(depth, 0, 0);
    const rgba = cx.getImageData(0, 0, ...size).data;
    const values = new Float32Array(size[0] * size[1]);
    for (let i=0; i<values.length; i++) values[i] = rgba[i*4] / 255;
    const depthBuffer = root.createBuffer(d.arrayOf(d.f32, values.length), values).$usage('storage');
    const surface = root.createTexture({size, format:'rgba16float'}).$usage('storage', 'sampled');
    const image = root.createTexture({size:[source.width,source.height], format:'rgba8unorm'}).$usage('sampled','render');
    image.write(source);
    const sampler = root.createSampler({magFilter:'linear',minFilter:'linear'});
    const surfaceGroup = root.createBindGroup(surfaceLayout, {params:depthParams,depth:depthBuffer,surface:surface.createView(d.textureStorage2d('rgba16float','write-only'))});
    const surfacePipeline = root.createComputePipeline({compute:surfaceKernel});
    const pipeline = root.createRenderPipeline({vertex:common.fullScreenTriangle,fragment:relightFragment,targets:{format:navigator.gpu.getPreferredCanvasFormat()}});
    const renderGroup = root.createBindGroup(relightLayout, {params,surface:surface.createView(),sampler});
    const imageGroup = root.createBindGroup(relightFrameLayout, {frame:image.createView()});
    await Promise.all([surfacePipeline.initAsync(),pipeline.initAsync()]);
    surfacePipeline.with(surfaceGroup).dispatchWorkgroups(Math.ceil(size[0]/8), Math.ceil(size[1]/8));
    let destroyed = false;
    root.device.lost.then(info=>{if(!destroyed)onError(new Error(`显卡连接已重置，请重新准备图片。${info.message||''}`));});
    root.device.addEventListener('uncapturederror',event=>{if(!destroyed)onError(new Error(`打光渲染失败：${event.error.message}`));});
    let renderCount = 0;
    function render(settings: Settings, mode = 0) {
      if (destroyed) return;
      const color = settings.color.match(/[a-f\d]{2}/gi)!.map(x=>parseInt(x,16)/255);
      params.write({
        uvTransform:d.mat2x2f.identity(), aspectScale:aspect>=1?d.vec2f(aspect,1):d.vec2f(1,1/aspect),
        lightColor:d.vec4f(color[0],color[1],color[2],1), lightPosition:d.vec2f(settings.lightPosition[0],settings.lightPosition[1]),
        lightZ:settings.lightZ,exposure:settings.exposure,intensity:settings.intensity,relief:settings.relief,
        specular:settings.specular,shadow:settings.shadow,occlusion:settings.occlusion,swapAxes:0,mirror:0,mode,
      });
      pipeline.with(renderGroup).with(imageGroup).withColorAttachment({view:context}).draw(3);
      renderCount++;
      canvas.dataset.renderCount = String(renderCount);
    }
    return {
      render,
      async png(settings:Settings) {
        // 使用原图尺寸重绘；灯光标记属于DOM，永不进入导出。
        canvas.width=sourceWidth;canvas.height=sourceHeight;
        render(settings,0);
        await root.device.queue.onSubmittedWorkDone();
        return new Promise<Blob>((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('PNG 导出失败')),'image/png'));
      },
      destroy(){destroyed=true;context.unconfigure();root.destroy();},
    };
  } catch (error) {root.destroy();throw error;}
}
