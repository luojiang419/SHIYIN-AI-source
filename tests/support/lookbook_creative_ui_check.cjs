// 隔离源码后端的真实界面验收，不触发生图。
const {chromium}=require('playwright');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');

(async()=>{
    const base=process.argv[2]||'http://127.0.0.1:3049';
    const output=path.resolve(process.argv[3]||'.codex-tmp/lookbook-creative/ui');
    fs.mkdirSync(output,{recursive:true});
    const browser=await chromium.launch({headless:true,channel:'msedge'});
    try{
        const page=await browser.newPage({viewport:{width:1350,height:1000}});
        await page.goto(base+'/api/auth/bootstrap?token=lookbook-creative-ui-242');
        if(page.url().includes('/login')){
            const data={account:'Lookbook界面测试',password:'REDACTED_SECRET'};
            let auth=await page.request.post(base+'/api/account/register',{data});
            if(!auth.ok())auth=await page.request.post(base+'/api/account/login',{data});
            assert.equal(auth.ok(),true,await auth.text());
        }
        const created=await page.request.post(base+'/api/canvases',{data:{title:'原创摄影界面验证',kind:'classic'}});
        assert.equal(created.ok(),true,await created.text());
        const canvas=(await created.json()).canvas;
        await page.goto(base+'/static/canvas.html?id='+canvas.id);
        await page.waitForFunction(()=>window.CanvasLookbookNode&&typeof render==='function');
        // 此隔离测试不配置生成平台，跳过非本任务的首次平台引导后检查节点。
        await page.evaluate(()=>{if(typeof hideCanvasStartupNotice==='function')hideCanvasStartupNotice();});
        await page.evaluate(()=>{
            nodes.splice(0,nodes.length);connections.splice(0,connections.length);
            const node=CanvasLookbookNode.createNode({x:0,y:0});
            Object.assign(node,{id:'lookbook-creative-ui',lookbookStoryInput:'南法海滩休闲度假之旅，产品是牛仔外套',lookbookPrompt:'旧自动故事',lookbookStory:{ad_brief:'旧自动故事',creative_concept:{premise:'门洞前商品覆盖'}},lookbookShotCards:[{}],lookbookContextSignature:'old',count:1,lookbookLayoutSelection:{preset_id:'grid-3x3',rows:3,columns:3,gap:1}});
            nodes.push(node);viewport.x=80;viewport.y=65;viewport.scale=1;render();
        });
        const reimagine=page.getByRole('button',{name:'换个创意',exact:true});
        await reimagine.click();
        const node=await page.evaluate(()=>nodes.find(n=>n.id==='lookbook-creative-ui'));
        assert.equal(node.lookbookPrompt,'南法海滩休闲度假之旅，产品是牛仔外套');
        assert.equal(node.lookbookStory,null);
        assert.equal(node.lookbookShotCards.length,0);
        assert.equal(node.lookbookPreviousConcept,'门洞前商品覆盖');
        assert.equal(node.count,1);
        assert.equal(node.lookbookLayoutSelection.preset_id,'grid-3x3');
        assert.equal(node.lookbookCreativeRevision,1);
        await page.evaluate(()=>{const n=nodes.find(n=>n.id==='lookbook-creative-ui');n.running=true;render();});
        assert.equal(await page.getByRole('button',{name:'换个创意',exact:true}).isDisabled(),true);
        await page.evaluate(()=>{const n=nodes.find(n=>n.id==='lookbook-creative-ui');n.running=false;render();});
        await page.screenshot({path:path.join(output,'lookbook-reimagine.png'),fullPage:true});
        fs.writeFileSync(path.join(output,'ui-proof.json'),JSON.stringify({passed:true,originalInputRestored:true,oldPlanCleared:true,parametersPreserved:true,disabledWhileRunning:true},null,2));
        console.log('PASS: 真实界面恢复原需求、清除旧方案、保留九格参数、运行中禁止重构思');
    }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
