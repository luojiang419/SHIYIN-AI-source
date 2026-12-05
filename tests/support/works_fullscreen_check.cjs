// 隔离账户使用真实全屏设置、图片元信息和收藏接口，重新生成请求由测试模拟。
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {chromium, expect} = require('playwright/test');

const root = path.resolve(__dirname, '../..');
const local = 'D:/Program Files/LW无限画布';
const installed = process.argv.includes('--installed');
const web = installed ? path.join(local,'app/web') : path.join(root,'static');
const port = process.env.WORKS_SMOKE_PORT || '3098';
const base = 'http://127.0.0.1:'+port;
const scratch = path.join(root,'.codex-tmp','works-fullscreen-348');
const png = fs.readFileSync(path.join(root,'static/images/logo.png'));
const appFiles = ['works.html','js/works.js','css/works.css','js/fullscreen-preview.js'];
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));

async function run(){
    const data = fs.mkdtempSync(path.join(scratch,'check-'));
    const backend = spawn(path.join(local,'app/backend/lw-canvas-backend/lw-canvas-backend.exe'),[
        '--host','127.0.0.1','--port',port,'--data-dir',data,'--app-root',path.join(local,'app'),
        '--portable-root',local,'--runtime-mode','smoke'
    ],{cwd:local,windowsHide:true,stdio:['ignore',fs.openSync(path.join(data,'stdout.log'),'w'),fs.openSync(path.join(data,'stderr.log'),'w')]});
    let browser;
    try{
        let healthy = false;
        for(let i=0;i<240;i++){
            if(backend.exitCode!==null) throw new Error('验证后端退出 '+backend.exitCode);
            healthy = await fetch(base+'/api/health').then(r=>r.ok,()=>false);
            if(healthy) break;
            await sleep(125);
        }
        assert.ok(healthy,'隔离验证后端未启动');
        browser = await chromium.launch({headless:true});
        const ctx = await browser.newContext({viewport:{width:1440,height:950},permissions:['clipboard-read','clipboard-write']});
        const account = await ctx.request.post(base+'/api/account/register',{data:{account:'WorksFullscreenSmoke',password:'works-fullscreen-smoke-2026'}});
        assert.ok(account.ok(),await account.text());
        const upload = async (name,buffer=png) => {
            const result = await ctx.request.post(base+'/api/ai/upload',{multipart:{files:{name,mimeType:'image/png',buffer}}});
            assert.ok(result.ok(),await result.text());
            return (await result.json()).files[0].url;
        };
        const url = await upload('work.png'), ref = await upload('reference.png');
        const old = await upload('legacy.png',fs.readFileSync(path.join(root,'static/images/RunningHub-W.png')));
        const generation = {run:{prompt:'原始提示词',request:{prompt_optimized:'实际执行的提示词'},
            refs:[{url:ref,role:'subject'}], image_request:{provider_id:'test-provider',model:'test-model',size:'1024x1536',quality:'high'}}};
        const saved = await ctx.request.post(base+'/api/canvas-preview/metadata',{data:{url,generation}});
        assert.ok(saved.ok(),await saved.text());

        if(installed){
            for(const name of appFiles.slice(1)){
                const response = await ctx.request.get(base+'/static/'+name);
                assert.ok(response.ok(),name);
                assert.deepEqual(await response.body(),fs.readFileSync(path.join(web,name)),name);
            }
            const shell = await ctx.request.get(base+'/static/index.html');
            const route = (await shell.text()).match(/id="frame-works"[^>]*data-src="([^"]+)"/)?.[1];
            assert.ok(route?.startsWith('/static/works.html?v='),'安装版应用入口应引用带版本的作品页');
            const worksPage = await ctx.request.get(base+route.replaceAll('&amp;','&'));
            assert.ok(worksPage.ok());
            assert.ok((await worksPage.text()).includes('id="outputLightbox"'),'应用入口应提供新的全屏查看器');
        }else{
            for(const name of appFiles) await ctx.route(url=>url.pathname==='/static/'+name,route=>route.fulfill({path:path.join(web,name)}));
        }
        const page = await ctx.newPage(), errors = [];
        page.on('pageerror',error=>errors.push(error.message));
        const first = {id:'result',name:'带生成信息的作品',url,media_type:'image',resource_status:'local',prompt:'列表中的原始提示词',created_at:3};
        const video = {id:'video',name:'视频作品',url:'/smoke.webm',media_type:'video',created_at:2};
        const legacy = {id:'legacy',name:'导入图片',url:old,media_type:'image',source:'canvas',prompt:'这是画布节点标题',created_at:1};
        const newest = {...first,id:'newest',name:'新生成作品',created_at:4};
        let generated = false, fetchedNext = false, payload;
        await page.route('**/api/works?*',route=>{
            const next = new URL(route.request().url()).searchParams.get('cursor')==='page-2';
            fetchedNext ||= next;
            return route.fulfill({json:{works:next?[legacy]:generated?[newest,first,video]:[first,video],
                total:generated?4:3,next_cursor:next?'':'page-2'}});
        });
        await page.route('**/api/canvas-preview/metadata?*',async route=>{
            if(new URL(route.request().url()).searchParams.get('url')===url) await sleep(500);
            await route.continue();
        });
        await page.route('**/api/online-image-tasks',route=>{
            payload = route.request().postDataJSON();
            return route.fulfill({json:{task_id:'works-mock',status:'queued'}});
        });
        await page.route('**/api/online-image-tasks/works-mock',route=>{
            generated = true;
            return route.fulfill({json:{status:'succeeded',result:{images:[url]}}});
        });
        await page.goto(base+'/static/works.html');
        const clip = await page.evaluate(async()=>{
            const canvas=document.createElement('canvas');
            canvas.width=96;
            canvas.height=96;
            const context=canvas.getContext('2d');
            const stream=canvas.captureStream(20);
            const recorder=new MediaRecorder(stream,{mimeType:'video/webm'});
            const frames=[];
            recorder.ondataavailable=event=>frames.push(event.data);
            let frame=0;
            const timer=setInterval(()=>{
                context.fillStyle=`rgb(${frame++},80,90)`;
                context.fillRect(0,0,96,96);
            },50);
            await new Promise(resolve=>{recorder.onstop=resolve;recorder.start();setTimeout(()=>recorder.stop(),1000);});
            clearInterval(timer);
            stream.getTracks().forEach(track=>track.stop());
            return Array.from(new Uint8Array(await new Blob(frames).arrayBuffer()));
        });
        await page.route('**/smoke.webm',route=>route.fulfill({body:Buffer.from(clip),contentType:'video/webm'}));
        await page.locator('[data-work-id="result"] .works-card-media').click();
        const box = page.locator('#outputLightbox'), name = page.locator('#worksPreviewName');
        await expect(box).toBeVisible();
        await expect(box).toHaveAttribute('data-preview-mode','detailed');
        await expect(page.locator('#outputGroupNumber')).toHaveText('1');
        await expect(page.locator('#outputFavoriteBtn')).toBeDisabled();
        await page.keyboard.press('ArrowRight');
        await expect(name).toHaveText(video.name);
        await sleep(650);
        await expect(box).toHaveAttribute('data-preview-mode','compact');
        await expect(page.locator('#worksPreviewVideo')).toBeVisible();
        await page.waitForFunction(()=>document.querySelector('#worksPreviewVideo').readyState>=2);
        await page.locator('#worksPreviewVideo').evaluate(media=>{media.loop=true;media.muted=true;});
        await page.keyboard.press('Space');
        await page.waitForFunction(()=>document.querySelector('#worksPreviewVideo').currentTime>0.1);
        await page.keyboard.press('Space');
        assert.ok(await page.locator('#worksPreviewVideo').evaluate(media=>media.paused));
        await page.locator('#worksPreviewNext').click();
        await expect(name).toHaveText(legacy.name);
        assert.ok(fetchedNext);
        await expect(page.locator('#outputPromptText')).toHaveText('此图片未保存生成提示词。');
        await expect(page.locator('#outputCopyPromptBtn')).toBeDisabled();
        await expect(page.locator('#outputRerunBtn')).toBeDisabled();

        await page.keyboard.press('ArrowRight');
        await expect(name).toHaveText(first.name);
        await expect(page.locator('#outputPromptText')).toHaveText('实际执行的提示词');
        await expect(page.locator('#outputDetailParameters')).toContainText('test-model');
        await expect(page.locator('#outputDetailParameters')).toContainText('1024x1536');
        await expect(page.locator('#outputFavoriteBtn')).toBeEnabled();
        await page.screenshot({path:path.join(scratch,installed?'installed-detailed.png':'source-detailed.png')});
        const stage = await page.locator('#worksPreviewFrame').boundingBox();
        await page.mouse.move(stage.x+stage.width/2,stage.y+stage.height/2);
        await page.mouse.wheel(0,-150);
        const image = page.locator('#worksPreviewImage');
        await expect(image).toHaveCSS('transform',/matrix\(1\.1,/);
        for(const button of ['left','middle']){
            const transform = await image.evaluate(element=>element.style.transform);
            await page.mouse.down({button});await page.mouse.move(stage.x+stage.width/2+40*(button==='left'?1:2),stage.y+stage.height/2);await page.mouse.up({button});
            assert.notEqual(await image.evaluate(element=>element.style.transform),transform);
        }
        await page.locator('#worksPreviewFit').click();
        await expect(image).toHaveCSS('transform','matrix(1, 0, 0, 1, 0, 0)');
        await page.locator('#outputCopyPromptBtn').click();
        assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),'实际执行的提示词');
        await page.locator('#worksPreviewCopy').click();
        await expect(page.locator('#worksPreviewMessage')).toHaveText('已复制原图');
        assert.ok(await page.evaluate(async()=>(await navigator.clipboard.read()).some(item=>item.types.includes('image/png'))));

        await page.locator('#outputFavoriteBtn').click();
        await expect(page.locator('#outputFavoriteBtn')).toHaveAttribute('aria-pressed','true');
        const favorites = await ctx.request.get(base+'/api/canvas-preview/favorites');
        const favorite = (await favorites.json()).items[0];
        assert.equal(favorite.generation.run.prompt,'原始提示词');
        assert.equal(favorite.generation.run.image_request.model,'test-model');
        await page.locator('#outputFavoritesOpen').click();
        await expect(page.locator('#outputFavoriteGallery')).toBeVisible();
        await page.keyboard.press('ArrowRight');
        await expect(name).toHaveText(first.name);
        await page.keyboard.press('Escape');
        await expect(page.locator('#outputFavoriteGallery')).toBeHidden();
        await expect(box).toBeVisible();
        await page.locator('#outputPromptHistoryBtn').click();
        await expect(page.locator('#outputPromptHistory')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.locator('#outputPromptHistory')).toBeHidden();

        await page.evaluate(()=>window.CanvasFullscreenPreview.saveMode('compact'));
        await expect(page.locator('#outputPromptPanel')).toBeHidden();
        await page.locator('#outputCompactRerunBtn').click();
        await expect(page.locator('#worksPreviewMessage')).toHaveText('重新生成完成，已更新作品列表');
        assert.equal(payload.prompt,'实际执行的提示词');
        assert.equal(payload.provider_id,'test-provider');
        assert.equal(payload.n,1);
        assert.equal(payload.auto_optimize_prompt,false);
        assert.equal(payload.reference_images[0].role,'subject');
        await page.keyboard.press('Escape');
        await expect(box).toBeHidden();
        await expect(page.locator('[data-work-id="newest"]')).toBeVisible();
        await page.locator('#worksQuickCompare').click();
        await expect(page.locator('#worksCompareDialog')).toBeVisible();
        assert.deepEqual(errors,[]);
        console.log((installed?'安装版':'源码')+'：作品直达全屏、跨页/混合浏览、元数据隔离、缩放拖动、剪贴板、收藏、提示词记录、模式、重新生成与对比入口通过');
    }finally{
        await browser?.close();
        backend.kill();
    }
}

fs.mkdirSync(scratch,{recursive:true});
run().catch(error=>{console.error(error);process.exitCode=1;});
