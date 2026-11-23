// 第一批性能热路径回归：普通悬停不全量重画连线、交互期间不逐编辑框测量、语言/偏好不回声、隐藏列表延后刷新。
// 用法：先按避坑指南以独立 CANVAS_DATA_DIR 启动后端，再设置 CANVAS_HOTPATH_TEST_URL 与 CANVAS_HOTPATH_TOKEN 运行。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const base=process.env.CANVAS_HOTPATH_TEST_URL||'http://127.0.0.1:8975';
const token=process.env.CANVAS_HOTPATH_TOKEN||'';
(async()=>{
    const browser=await chromium.launch();
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    const requests=[];page.on('request',r=>requests.push(`${r.method()} ${new URL(r.url()).pathname}`));
    const count=pattern=>requests.filter(item=>item===pattern).length;
    try{
        if(token) await page.goto(`${base}/api/auth/bootstrap?token=${encodeURIComponent(token)}`);
        // 独立数据目录首次运行时注册本机测试管理员；已存在则直接登录。
        const credentials={account:'hotpath',password:'hotpath-test'};
        const registered=await page.request.post(base+'/api/account/register',{data:credentials});
        if(registered.status()!==201) assert.equal((await page.request.post(base+'/api/account/login',{data:credentials})).status(),200,'测试账号登录失败');
        const created=await page.request.post(base+'/api/canvases',{data:{title:'性能热路径隔离验收',kind:'classic'}});
        assert.equal(created.status(),200,'创建隔离画布失败');
        const {canvas}=await created.json();
        await page.goto(`${base}/static/canvas.html?id=${encodeURIComponent(canvas.id)}`);
        await page.waitForFunction(()=>typeof renderLinks==='function'&&typeof setKnifeMode==='function'&&window.StudioTextEditor&&eval('canvas?.id'));
        await page.waitForTimeout(800);

        // 1. 普通悬停不再每次 mousemove 全量重画连线；刀切仍可进入并退出。
        await page.evaluate(()=>{window.__linkRenders=0;const original=renderLinks;window.renderLinks=function(...args){window.__linkRenders++;return original.apply(this,args);};});
        const board=await page.locator('#board').boundingBox();
        for(let i=0;i<30;i++) await page.mouse.move(board.x+200+i*8,board.y+300+(i%5)*6);
        assert.equal(await page.evaluate(()=>window.__linkRenders),0,'普通悬停仍在全量重画连线');
        await page.keyboard.down('Shift');
        assert.equal(await page.evaluate(()=>document.body.classList.contains('canvas-knife')),true,'Shift 未进入刀切');
        await page.keyboard.up('Shift');
        const knifeRenders=await page.evaluate(()=>window.__linkRenders);
        assert.ok(knifeRenders>=1,'退出刀切时应清理连线');
        await page.evaluate(()=>document.body.classList.add('canvas-knife'));
        await page.mouse.move(board.x+500,board.y+320);
        assert.equal(await page.evaluate(()=>document.body.classList.contains('canvas-knife')),false,'残留刀切状态未被 mousemove 清理');

        // 2. 拖拽/视口变换期间不测量编辑框；静止后入口按钮恢复定位。
        const focus=await page.evaluate(async()=>{
            const area=document.createElement('textarea');
            area.style.cssText='position:fixed;left:40px;top:120px;width:320px;height:140px;z-index:99999';
            document.body.appendChild(area);
            let measures=0;const original=area.getBoundingClientRect.bind(area);
            area.getBoundingClientRect=()=>{measures++;return original();};
            const frames=n=>new Promise(resolve=>{let left=n;const step=()=>(--left<=0?resolve():requestAnimationFrame(step));requestAnimationFrame(step);});
            await frames(4);await new Promise(r=>setTimeout(r,250));
            const initial=measures;
            const world=document.getElementById('world');
            document.body.classList.add('canvas-node-drag');
            const before=measures;
            for(let i=0;i<20;i++){world.style.transform=`translate(${i}px, ${i}px) scale(1)`;await frames(1);}
            const during=measures-before;
            document.body.classList.remove('canvas-node-drag');
            await new Promise(r=>setTimeout(r,400));await frames(2);
            const button=[...document.querySelectorAll('.studio-editor-expand')].find(item=>!item.hidden);
            const result={initial,during,after:measures-before-during,visible:Boolean(button)};
            area.remove();
            return result;
        });
        assert.ok(focus.initial>0,'编辑框入口初始未定位');
        assert.equal(focus.during,0,'交互期间仍在逐编辑框测量');
        assert.ok(focus.after>0&&focus.visible,'交互结束后入口按钮未恢复');

        // 3. 主壳重复下发相同语言不重绘、不写回；切换语言仍生效且不由子页写回。
        const putBefore=count('PUT /api/preferences');
        const sameLang=await page.evaluate(async()=>{
            let events=0;window.addEventListener('studio-lang-change',()=>events++);
            window.postMessage({type:'studio-lang',lang:StudioI18n.lang()},location.origin);
            await new Promise(r=>setTimeout(r,200));
            const same=events;
            window.postMessage({type:'studio-lang',lang:StudioI18n.lang()==='en'?'zh':'en'},location.origin);
            await new Promise(r=>setTimeout(r,200));
            return {same,changed:events-same,lang:document.documentElement.lang};
        });
        await page.waitForTimeout(400);
        assert.equal(sameLang.same,0,'相同语言仍触发整页语言重绘');
        assert.equal(sameLang.changed,1,'语言变化未应用');
        assert.equal(count('PUT /api/preferences')-putBefore,0,'子页收到主壳语言后仍写回偏好');

        // 4. 相同偏好值只写一次。
        const putBeforePreference=count('PUT /api/preferences');
        await page.evaluate(async()=>{const value=JSON.stringify([`perf-hotpath-${Date.now()}`]);await RuntimeSync.ready();await RuntimeSync.setPreference('canvas_quick_toolbar',value);await RuntimeSync.setPreference('canvas_quick_toolbar',value);});
        await page.waitForTimeout(300);
        assert.equal(count('PUT /api/preferences')-putBeforePreference,1,'相同偏好值被重复写入');

        // 5. 透明隐藏的列表 iframe 收到保存广播只记脏，回到前台再刷新一次。
        const listFrame=await page.evaluate(()=>new Promise(resolve=>{
            const frame=document.createElement('iframe');frame.id='hotpath-list';frame.dataset.routeActive='1';
            frame.style.cssText='position:fixed;right:0;bottom:0;width:480px;height:320px';
            frame.onload=()=>resolve(true);frame.src='/static/canvas-list.html';document.body.appendChild(frame);
        }));
        assert.ok(listFrame);
        await page.waitForTimeout(1500);
        const projectsBefore=count('GET /api/projects');
        await page.evaluate(()=>{
            const frame=document.getElementById('hotpath-list');frame.dataset.routeActive='0';
            frame.contentWindow.dispatchEvent(new CustomEvent('canvas-realtime-message',{detail:{type:'entity.changed',topic:'canvas'}}));
        });
        await page.waitForTimeout(700);
        assert.equal(count('GET /api/projects')-projectsBefore,0,'隐藏列表仍立即全量刷新');
        await page.evaluate(()=>{
            const frame=document.getElementById('hotpath-list');frame.dataset.routeActive='1';
            frame.contentWindow.postMessage({type:'studio-route-active',active:true},location.origin);
        });
        await page.waitForTimeout(900);
        assert.equal(count('GET /api/projects')-projectsBefore,1,'回到前台后未补刷新列表');

        assert.deepEqual(errors,[],'页面脚本错误');
        console.log(JSON.stringify({ok:true,knifeRenders,focus,sameLang},null,0));
    } finally {
        await browser.close();
    }
})().catch(error=>{console.error(error);process.exit(1);});
