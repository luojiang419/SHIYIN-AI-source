const {chromium}=require('playwright');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const base=process.env.CANVAS_FONT_TEST_URL||'http://127.0.0.1:8997';
(async()=>{
 const browser=await chromium.launch();
 try{
  const page=await browser.newPage();
  const credentials={account:'fonts333',password:'fonts-fixture'};
  if((await page.request.post(base+'/api/account/register',{data:credentials})).status()!==201)assert.equal((await page.request.post(base+'/api/account/login',{data:credentials})).status(),200);
  await page.goto(base+'/login');
  const files=fs.readdirSync('static/vendor/fonts').filter(f=>f.endsWith('.ttf'));
  const results=await page.evaluate(async files=>{
   const results=[];
   for(let index=0;index<files.length;index++){
    const file=files[index],aliases=['Before'+index,'After'+index];
    const fonts=await Promise.all(aliases.map((alias,i)=>new FontFace(alias,`url(/static/vendor/fonts/${file.replace('.ttf',i?'.woff2':'.ttf')})`).load()));
    fonts.forEach(font=>document.fonts.add(font));
    const draw=alias=>{
     const canvas=document.createElement('canvas');canvas.width=1100;canvas.height=110;
     const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,1100,110);
     ctx.fillStyle='#222';ctx.font=`22px "${alias}"`;
     const text='SHIYIN AI 2026 — ÁéæßΩЖ 画布作品 图像生成';
     ctx.fillText(text,10,40);ctx.font=`bold 18px "${alias}"`;ctx.fillText(text,10,80);
     return {pixels:ctx.getImageData(0,0,1100,110).data,width:ctx.measureText(text).width};
    };
    const first=draw(aliases[0]),second=draw(aliases[1]);
    let differing=0;for(let i=0;i<first.pixels.length;i++)if(first.pixels[i]!==second.pixels[i])differing++;
    results.push({file,differing,widthBefore:first.width,widthAfter:second.width});
   }
   return results;
  },files);
  assert.equal(results.length,10);
  for(const result of results){assert.equal(result.differing,0,result.file+'渲染变化');assert.equal(result.widthBefore,result.widthAfter);}
  console.log(JSON.stringify({ok:true,fonts:results}));
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
