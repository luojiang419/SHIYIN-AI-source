// 任务333 A5/B6：慢onboarding不阻塞首屏；切页中间帧不露出底色。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const base=process.env.CANVAS_STARTUP_TEST_URL||'http://127.0.0.1:8993';
(async()=>{
    const browser=await chromium.launch();
    try {
        const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
        const page=await context.newPage();
        assert.equal((await page.request.post(base+'/api/account/login',{data:{account:'settingsshare',password:'settings-test'}})).status(),200);
        let onboardingDone=false;
        await page.route('**/api/onboarding/ai-assistant',async r=>{await new Promise(resolve=>setTimeout(resolve,3000));onboardingDone=true;await r.fulfill({json:{status:'configured'}});});
        const start=Date.now();await page.goto(base+'/',{waitUntil:'domcontentloaded'});
        await page.waitForFunction(()=>!document.documentElement.classList.contains('studio-route-booting'));
        const readyMs=Date.now()-start;assert.equal(onboardingDone,false,'慢onboarding阻塞了首屏');
        await page.evaluate(()=>{document.getElementById('shiying-api-key-modal').hidden=true;switchUI(null,'atlas');});
        await page.waitForTimeout(600);
        await page.evaluate(()=>{
            for(const [id,color] of [['atlas','#ddd'],['ecommerce','#eee']]){
                const f=document.getElementById('frame-'+id);f.contentDocument.body.replaceChildren();f.contentDocument.body.style.cssText='margin:0;background:'+color+'!important';
            }
            document.getElementById('shiying-api-key-modal').hidden=true;
        });
        const luminance=async()=>{
            const b64=(await page.screenshot({clip:{x:1000,y:550,width:50,height:50},animations:'allow'})).toString('base64');
            return page.evaluate(async data=>{const img=new Image();img.src='data:image/png;base64,'+data;await img.decode();const c=document.createElement('canvas');c.width=c.height=50;const ctx=c.getContext('2d');ctx.drawImage(img,0,0);const pixels=ctx.getImageData(0,0,50,50).data;let sum=0;for(let i=0;i<pixels.length;i+=4)sum+=(pixels[i]+pixels[i+1]+pixels[i+2])/3;return sum/2500;},b64);
        };
        await page.waitForTimeout(250);const before=await luminance();const samples=[];
        await page.evaluate(()=>switchUI(null,'ecommerce'));
        for(let i=0;i<5;i++){await page.waitForTimeout(30);samples.push(await luminance());}
        const after=await luminance();assert.ok(Math.min(...samples)>=Math.min(before,after)-8,JSON.stringify({before,after,samples}));
        await page.emulateMedia({reducedMotion:'reduce'});await page.evaluate(()=>switchUI(null,'atlas'));await page.waitForTimeout(30);
        assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('iframe.active')).transitionDuration),'0s');
        console.log(JSON.stringify({ok:true,readyMs,onboardingDone,before,after,samples}));
    } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
