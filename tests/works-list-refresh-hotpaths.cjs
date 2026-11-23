// 任务331第二批作品管理回归：60 秒刷新无变化时不拉列表、滚动复用卡片 <img>、页面状态不含作品数组、变化后仍会刷新。
// 用法：按避坑指南以独立 CANVAS_DATA_DIR 启动后端（端口 8995–8998），再设置 CANVAS_WORKS_TEST_URL 运行：
//   $env:CANVAS_WORKS_TEST_URL='http://127.0.0.1:8995'; node tests/works-list-refresh-hotpaths.cjs
// 脚本会注册/登录测试账号，上传若干小图并建一个画布，使作品列表至少有 CANVAS_WORKS_TEST_COUNT 张可滚动卡片。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const zlib=require('node:zlib');
const base=(process.env.CANVAS_WORKS_TEST_URL||'http://127.0.0.1:8995').replace(/\/$/,'');
const COUNT=Number(process.env.CANVAS_WORKS_TEST_COUNT||72);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

const CRC_TABLE=Array.from({length:256},(_,n)=>{let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
function crc32(buffer){let c=0xffffffff;for(const byte of buffer)c=CRC_TABLE[(c^byte)&0xff]^(c>>>8);return (c^0xffffffff)>>>0;}
function chunk(type,data){
    const length=Buffer.alloc(4);length.writeUInt32BE(data.length);
    const body=Buffer.concat([Buffer.from(type,'ascii'),data]);
    const crc=Buffer.alloc(4);crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length,body,crc]);
}
function png(index){
    const width=24,height=18,header=Buffer.alloc(13);
    header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);header.set([8,2,0,0,0],8);
    const row=Buffer.alloc(1+width*3);
    for(let x=0;x<width;x++)row.set([(index*37)%256,(index*91+x)%256,(index*13)%256],1+x*3);
    const raw=Buffer.concat(Array.from({length:height},()=>row));
    return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',zlib.deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}

async function seed(request){
    // 新数据目录首个注册账号即管理员；已有管理员的隔离目录可用环境变量指定已有测试账号。
    const credentials={account:process.env.CANVAS_WORKS_TEST_ACCOUNT||'workshotpath',password:process.env.CANVAS_WORKS_TEST_PASSWORD||'works-hotpath-test'};
    const registered=await request.post(base+'/api/account/register',{data:credentials});
    if(registered.status()!==201) assert.equal((await request.post(base+'/api/account/login',{data:credentials})).status(),200,'测试账号登录失败');
    const existing=await (await request.get(base+'/api/works?limit=1')).json();
    if(Number(existing.total||0)>=COUNT) return;
    const urls=[];
    for(let i=0;i<COUNT;i++){
        const response=await request.post(base+'/api/ai/upload',{multipart:{files:{name:`works-hotpath-${Date.now()}-${i}.png`,mimeType:'image/png',buffer:png(i)}}});
        assert.equal(response.status(),200,'上传测试图片失败');
        const data=await response.json();
        const item=(data.files||data.items||data.uploaded||[])[0]||data;
        assert.ok(item.url,'上传接口未返回地址');
        urls.push(item.url);
    }
    const created=await request.post(base+'/api/canvases',{data:{title:'作品回归隔离画布',kind:'classic'}});
    assert.equal(created.status(),200,'创建隔离画布失败');
    const {canvas}=await created.json();
    const nodes=urls.map((url,i)=>({id:`works-hotpath-${i}`,type:'image',title:`回归图 ${i}`,url,x:(i%12)*240,y:Math.floor(i/12)*240,created_at:Date.now()-i*1000}));
    const saved=await request.put(`${base}/api/canvases/${encodeURIComponent(canvas.id)}`,{data:{title:canvas.title,nodes,connections:[],viewport:{x:0,y:0,scale:1},logs:[],settings:{},base_revision:canvas.revision||0}});
    assert.equal(saved.status(),200,'保存隔离画布失败');
}

(async()=>{
    const browser=await chromium.launch();
    const context=await browser.newContext({viewport:{width:1440,height:900}});
    const page=await context.newPage();
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    const requests=[];
    page.on('request',request=>{const url=new URL(request.url());if(url.pathname.startsWith('/api/works'))requests.push(url.pathname);});
    const count=path=>requests.filter(item=>item===path).length;
    const results={};
    try{
        await seed(page.request);
        await page.goto(base+'/static/works.html');
        await page.waitForFunction(min=>document.querySelectorAll('.works-card img[data-work-thumbnail]').length>=Math.min(min,12),COUNT,{timeout:20000});
        await page.waitForLoadState('networkidle');
        await sleep(400);

        // 1. 60 秒定时刷新：没有变化时只请求修订号，不重新拉列表。
        requests.length=0;
        await sleep(60600);
        results.idleRefresh={revision:count('/api/works/revision'),list:count('/api/works')};
        assert.ok(results.idleRefresh.revision>=1,'60 秒定时刷新没有请求修订号');
        assert.equal(results.idleRefresh.list,0,'作品无变化时 60 秒刷新仍在重新拉取列表');

        // 2. 滚动一行：仍在渲染范围内的卡片保留原 <img> 元素；缓冲行懒加载。
        const scroll=await page.evaluate(async()=>{
            const grid=document.getElementById('worksGrid');
            const before=new Map([...grid.querySelectorAll('[data-work-id]')].map(card=>[card.dataset.workId,card.querySelector('img')]));
            window.__worksImages=before;
            const firstTop=grid.querySelector('[data-work-id]')?.getBoundingClientRect().top||0;
            grid.scrollTop+=347;grid.dispatchEvent(new Event('scroll'));
            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
            await new Promise(resolve=>setTimeout(resolve,200));
            let reused=0,replaced=0;
            for(const card of grid.querySelectorAll('[data-work-id]')){
                if(!before.has(card.dataset.workId)) continue;
                const img=card.querySelector('img');
                if(img && img===before.get(card.dataset.workId)) reused++; else replaced++;
            }
            const loading=[...grid.querySelectorAll('img[data-work-thumbnail]')].map(img=>img.getAttribute('loading'));
            return {reused,replaced,lazy:loading.filter(value=>value==='lazy').length,eager:loading.filter(value=>value==='eager').length,firstTop};
        });
        results.scroll=scroll;
        assert.ok(scroll.reused>0,'滚动后没有可复用的卡片，测试数据不足');
        assert.equal(scroll.replaced,0,'滚动时已存在卡片的 <img> 被替换');
        assert.ok(scroll.lazy>0 && scroll.eager>0,'可视行应立即加载、缓冲行应懒加载');

        // 3. 页面状态只保存恢复所需的小对象，不再包含整个作品数组。
        const stored=await page.evaluate(async()=>{
            const me=await (await fetch('/api/account/me',{cache:'no-store'})).json();
            const session=StudioPageState.session('works');session.checkpoint();await session.flush();
            const db=await new Promise(resolve=>{const r=indexedDB.open('shiyin-page-state-v1');r.onsuccess=()=>resolve(r.result);});
            const record=await new Promise(resolve=>{const r=db.transaction('pages').objectStore('pages').get(`${me.account.account_id}:works`);r.onsuccess=()=>resolve(r.result);});
            return {keys:Object.keys(record?.value||{}),bytes:JSON.stringify(record?.value||{}).length,loadedCount:record?.value?.loadedCount,scroll:record?.value?.scroll};
        });
        results.pageState=stored;
        assert.ok(stored.keys.length>0,'页面状态未保存');
        assert.ok(!stored.keys.includes('works'),'页面状态仍包含完整作品数组');
        assert.ok(stored.loadedCount>0,'页面状态缺少已加载条数');
        assert.ok(stored.bytes<4096,`页面状态过大：${stored.bytes} 字节`);

        // 4. 作品真实变化后：焦点刷新会重新拉列表，只重建变化的卡片。
        const target=await page.evaluate(()=>[...document.querySelectorAll('#worksGrid [data-work-id]')].find(card=>card.querySelector('[data-favorite-work]') && card.getBoundingClientRect().top>0)?.dataset.workId);
        assert.ok(target,'找不到可收藏的卡片');
        const favoriteBefore=await page.evaluate(id=>document.querySelector(`[data-work-id="${CSS.escape(id)}"] [data-favorite-work]`).classList.contains('active'),target);
        const changed=await page.request.put(`${base}/api/works/${encodeURIComponent(target)}/favorite`,{data:{favorite:!favoriteBefore}});
        assert.equal(changed.status(),200,'后台修改收藏失败');
        requests.length=0;
        await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
        await page.waitForFunction(({id,expected})=>document.querySelector(`[data-work-id="${CSS.escape(id)}"] [data-favorite-work]`)?.classList.contains('active')===expected,{id:target,expected:!favoriteBefore},{timeout:10000});
        const afterChange=await page.evaluate(id=>{
            let reused=0,replaced=0;
            for(const card of document.querySelectorAll('#worksGrid [data-work-id]')){
                if(card.dataset.workId===id || !window.__worksImages.has(card.dataset.workId)) continue;
                const img=card.querySelector('img');
                if(img && img===window.__worksImages.get(card.dataset.workId)) reused++; else replaced++;
            }
            return {reused,replaced};
        },target);
        results.changedRefresh={revision:count('/api/works/revision'),list:count('/api/works'),...afterChange};
        assert.ok(results.changedRefresh.list>=1,'作品变化后没有重新拉取列表');
        assert.equal(afterChange.replaced,0,'作品变化后未变化卡片的 <img> 被替换');
        // 还原收藏，避免影响重复运行。
        await page.request.put(`${base}/api/works/${encodeURIComponent(target)}/favorite`,{data:{favorite:favoriteBefore}});

        // 5. 重新进入页面：按保存的条数与滚动位置恢复。
        const savedScroll=await page.evaluate(()=>document.getElementById('worksGrid').scrollTop);
        await page.evaluate(async()=>{const session=StudioPageState.session('works');session.checkpoint();await session.flush();});
        await page.reload();
        await page.waitForFunction(()=>document.querySelectorAll('.works-card').length>0,null,{timeout:20000});
        await page.waitForFunction(expected=>Math.abs(document.getElementById('worksGrid').scrollTop-expected)<2,savedScroll,{timeout:10000});
        results.restore={savedScroll,restoredScroll:await page.evaluate(()=>document.getElementById('worksGrid').scrollTop)};
        assert.deepEqual(errors,[],'页面脚本报错');
        console.log(JSON.stringify({ok:true,...results}));
    }catch(error){
        console.log(JSON.stringify({ok:false,...results,errors}));
        throw error;
    }finally{
        await browser.close();
    }
})().catch(error=>{console.error(error);process.exitCode=1;});
