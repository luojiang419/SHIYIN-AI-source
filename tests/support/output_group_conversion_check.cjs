// 完整画布页面回归；隔离 fixture，不读取用户数据或调用生成 API。
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawn} = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const base = 'http://127.0.0.1:3019';
const artifacts = path.join(root, '.codex-tmp/output-group-conversion');
const webRoot = process.argv[2] ? path.resolve(process.argv[2]) : null;

function equalRects(before, after, dx=0, dy=0){
    assert.equal(after.length, before.length);
    before.forEach((rect, i) => {
        for(const key of ['x','y','width','height']){
            const expected = rect[key] + (key === 'x' ? dx : key === 'y' ? dy : 0);
            assert.ok(Math.abs(after[i][key] - expected) < 0.1,
                `图片 ${i} ${key}: ${expected} -> ${after[i][key]}`);
        }
    });
}

(async () => {
    fs.mkdirSync(artifacts, {recursive:true});
    const fixture = spawn('python', ['tests/support/canvas_startup_fixture.py','--port','3019',
        '--config-delay','0','--capability-delay','0'], {cwd:root, windowsHide:true, stdio:'ignore'});
    let browser;
    try {
        for(let i=0; i<100; i++){
            try { if((await fetch(base+'/fixture-state')).ok) break; } catch(_) {}
            if(i===99) throw Error('隔离 fixture 启动失败');
            await new Promise(resolve=>setTimeout(resolve,100));
        }
        browser = await chromium.launch({headless:true, channel:'msedge'});
        for(const engine of ['legacy','upstream']){
            const page = await browser.newPage({viewport:{width:1440,height:1000}});
            if(webRoot) await page.route('**/static/**', route=>{
                const relative=decodeURIComponent(new URL(route.request().url()).pathname).slice('/static/'.length);
                const file=path.resolve(webRoot,relative);
                if(!file.startsWith(webRoot+path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()){
                    return route.fulfill({status:404,body:''});
                }
                return route.fulfill({path:file});
            });
            const errors=[];
            page.on('pageerror', error=>errors.push(error.message));
            for(const [count, scale, grid] of [[6,0.5,false],[9,1.25,true],[1,1,false]]){
                await page.goto(`${base}/static/canvas.html?id=conversion-${engine}-${count}&canvasEngine=${engine}`);
                await page.waitForFunction(()=>window.CanvasSessionLifecycle?.state().id && !window.canvasEntryOverlay);
                await page.evaluate(({count,scale,grid})=>{
                    undoStack=[]; redoStack=[];
                    const images=Array.from({length:count},(_,i)=>({
                        url:`/static/assets/camera-reference/angle-eye-front.png?fixture=${i%3}`,
                        name:`image-${i}.png`,kind:'image',natural_w:800,natural_h:i%2 ? 600 : 1200,
                        multiViewIndex:count-i,
                        ...(grid ? {grid:{groupId:'grid',type:'grid-split',row:Math.floor(i/3),col:i%3,w:300,h:200,rows:3,cols:3}} : {})
                    }));
                    nodes=[{id:'out',type:'output',x:80,y:70,w:660,images,
                        ...(grid ? {outputLayout:{type:'grid-split',groupId:'grid',cols:3,rows:3}} : {})},
                        {id:'target',type:'generator',x:1000,y:70}];
                    connections=[{id:'downstream',from:'out',to:'target'}];
                    selected.clear(); viewport={x:20,y:20,scale}; render();
                    window.thumbnailRects=()=>{
                        const group=nodes.find(n=>n.type==='group');
                        const elements=group ? group.items.map(id=>canvasNodeDomIndex.get(id).querySelector('.image-preview-wrap img'))
                            : [...canvasNodeDomIndex.get('out').querySelectorAll('.output-grid > .output-img-wrap img')];
                        return elements.map(el=>{
                            const r=el.getBoundingClientRect(); return {x:r.x,y:r.y,width:r.width,height:r.height};
                        });
                    };
                }, {count,scale,grid});
                await page.waitForFunction(()=>document.querySelectorAll('.output-grid img').length &&
                    [...document.querySelectorAll('.output-grid img')].every(img=>img.naturalWidth>0));
                const before=await page.evaluate(()=>{
                    const node=nodes.find(n=>n.id==='out'),el=canvasNodeDomIndex.get('out');
                    const rect=el.getBoundingClientRect(),scale=rect.width/parseFloat(getComputedStyle(el).width);
                    return {rects:thumbnailRects(),box:{x:node.x,y:node.y,w:rect.width/scale,h:rect.height/scale}};
                });
                await page.evaluate(()=>openOutputNodeMenu('out',350,200));
                await page.locator('[data-output-convert="out"]').click();
                await page.waitForFunction(()=>nodes.some(n=>n.type==='group'));
                await page.waitForTimeout(650); // 覆盖解码、尺寸测量与旧自动整理定时器。
                const after=await page.evaluate(()=>({rects:thumbnailRects(),group:nodes.find(n=>n.type==='group'),
                    images:nodes.filter(n=>n.type==='image'),connections,output:nodes.some(n=>n.id==='out')}));
                equalRects(before.rects,after.rects);
                assert.equal(after.output,false);
                for(const key of ['x','y','w','h']) assert.ok(Math.abs(after.group[key]-before.box[key])<0.1,`组 ${key}: ${before.box[key]} -> ${after.group[key]}`);
                assert.equal(after.connections[0].from,after.group.id);
                assert.ok(after.images.every(n=>n.w<520 && n.preserveOutputThumbnailSize));
                await page.evaluate(()=>{performUndo();});
                await page.waitForTimeout(200);
                assert.equal(await page.evaluate(()=>nodes.some(n=>n.id==='out')),true);
                equalRects(before.rects,await page.evaluate(()=>thumbnailRects()));
                await page.evaluate(()=>{performRedo();});
                await page.waitForTimeout(250);
                equalRects(before.rects,await page.evaluate(()=>thumbnailRects()));
                await page.evaluate(async()=>{ await saveCanvas(); });
                await page.reload();
                await page.waitForFunction(()=>window.CanvasSessionLifecycle?.state().id && !window.canvasEntryOverlay && nodes.some(n=>n.type==='group'));
                await page.waitForTimeout(500);
                const restored=await page.evaluate(()=>nodes.find(n=>n.type==='group').items.map(id=>{
                    const r=canvasNodeDomIndex.get(id).querySelector('.image-preview-wrap img').getBoundingClientRect();
                    return {x:r.x,y:r.y,width:r.width,height:r.height};
                }));
                equalRects(before.rects,restored);
                await page.screenshot({path:path.join(artifacts,`${engine}-${count}-after.png`)});
                // 复制复用相同布局，仅平移 36 个画布单位。
                await page.evaluate(()=>{
                    const group=nodes.find(n=>n.type==='group');
                    const members=group.items.map(id=>nodes.find(n=>n.id===id));
                    nodes=[{id:'out',type:'output',x:80,y:70,w:660,images:members.map(n=>({url:n.url,name:n.name,kind:'image'}))}];
                    connections=[]; selected.clear(); render();
                });
                await page.waitForTimeout(150);
                const copyBefore=await page.locator('.output-grid img').evaluateAll(els=>els.map(el=>{
                    const r=el.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};
                }));
                await page.evaluate(()=>copyOutputNodeToInputGroup('out'));
                await page.waitForTimeout(250);
                const copied=await page.evaluate(()=>nodes.find(n=>n.type==='group').items.map(id=>{
                    const r=canvasNodeDomIndex.get(id).querySelector('.image-preview-wrap img').getBoundingClientRect();
                    return {x:r.x,y:r.y,width:r.width,height:r.height};
                }));
                equalRects(copyBefore,copied,36*scale,36*scale);
                assert.equal(await page.evaluate(()=>nodes.some(n=>n.id==='out')),true);
                console.log(`PASS: ${engine}, ${count} 张, scale=${scale}; 原位转换/撤销/重做/保存重开/复制`);
            }
            assert.deepEqual(errors,[]);
            await page.close();
        }
    } finally {
        if(browser) await browser.close();
        fixture.kill();
    }
})().catch(error=>{console.error(error);process.exitCode=1;});
