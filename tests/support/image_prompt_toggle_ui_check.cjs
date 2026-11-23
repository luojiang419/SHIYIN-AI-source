const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');
const root=process.cwd(),output=path.join(root,'.codex-tmp','image-prompt-toggle-ui');
fs.mkdirSync(output,{recursive:true});

(async()=>{
    const browser=await chromium.launch({headless:true});
    let settings={close_behavior:'exit'},writes=[],failNext=false;
    try{
        for(const [theme,width] of [['dark',1280],['light',1280],['pure-white',390]]){
            const page=await browser.newPage({viewport:{width,height:1000}}),errors=[];
            page.on('pageerror',error=>errors.push(error.message));
            await page.addInitScript(value=>localStorage.setItem('studio_theme',value),theme);
            await page.route('http://settings.test/**',async route=>{
                const request=route.request(),url=new URL(request.url());
                if(url.pathname.startsWith('/static/')){
                    const file=path.resolve(root,'.'+url.pathname);
                    if(!file.startsWith(root+path.sep)||!fs.existsSync(file))return route.fulfill({status:404});
                    return route.fulfill({body:fs.readFileSync(file),contentType:file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'text/html'});
                }
                let data={};
                if(url.pathname==='/api/account/me')data={account:{id:'prompt-toggle-fixture',is_admin:true}};
                if(url.pathname==='/api/app-settings'){
                    if(request.method()==='PUT'){
                        const values=request.postDataJSON();writes.push(values);
                        if(failNext){failNext=false;return route.fulfill({status:500,json:{detail:'模拟保存失败'}});}
                        settings={...settings,...values};
                    }
                    data=settings;
                }
                return route.fulfill({json:data});
            });
            await page.goto('http://settings.test/static/app-settings.html');
            const toggle=page.locator('#imagePromptOptimization');
            await page.waitForFunction(()=>!document.getElementById('imagePromptOptimization').disabled);
            assert.equal(await toggle.isChecked(),false,'旧配置缺省关闭');
            const before=writes.length;
            await toggle.check();
            await page.locator('#imagePromptOptimizationStatus').getByText('已开启',{exact:true}).waitFor();
            assert.deepEqual(writes[before],{image_node_prompt_optimization:true});
            await page.reload();
            await page.waitForFunction(()=>!document.getElementById('imagePromptOptimization').disabled);
            assert.equal(await toggle.isChecked(),true,'刷新后保持开启');
            await page.locator('section[aria-labelledby="imagePromptOptimizationTitle"]').screenshot({path:path.join(output,`${theme}-enabled.png`)});
            await toggle.uncheck();
            await page.locator('#imagePromptOptimizationStatus').getByText('已关闭',{exact:true}).waitFor();
            failNext=true;
            await toggle.check();
            await page.locator('#imagePromptOptimizationStatus').getByText('保存失败：模拟保存失败',{exact:true}).waitFor();
            assert.equal(await toggle.isChecked(),false,'保存失败时恢复先前设置');
            assert.equal(settings.image_node_prompt_optimization,false);
            await page.reload();
            await page.waitForFunction(()=>!document.getElementById('imagePromptOptimization').disabled);
            assert.equal(await toggle.isChecked(),false);
            assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'窄屏不能横向溢出');
            assert.deepEqual(errors,[]);
            await page.locator('section[aria-labelledby="imagePromptOptimizationTitle"]').screenshot({path:path.join(output,`${theme}-disabled.png`)});
            await page.close();
        }
        assert(writes.every(value=>Object.keys(value).length===1&&typeof value.image_node_prompt_optimization==='boolean'));
        fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({passed:true,writes:writes.length,themes:3,scope:'generator'},null,2));
        console.log(JSON.stringify({passed:true,writes:writes.length,output}));
    }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
