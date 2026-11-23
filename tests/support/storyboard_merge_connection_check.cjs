// 隔离画布内真实拼图与SVG连线检查；只使用内存fixture和本地图片。
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
(async()=>{
    const base=process.argv[2] || 'http://127.0.0.1:3079';
    const output=process.argv[3] || '本地资料/产出/验证输出/storyboard-connection/source';
    fs.mkdirSync(output,{recursive:true});
    const browser=await chromium.launch({headless:true});
    try {
        const page=await browser.newPage({viewport:{width:1500,height:1000}}),errors=[];
        page.on('pageerror',error=>errors.push(error.message));
        if(process.argv[4]){
            const web=path.resolve(process.argv[4]);
            await page.route('**/static/**',route=>{
                const file=path.resolve(web,decodeURIComponent(new URL(route.request().url()).pathname).slice('/static/'.length));
                return file.startsWith(web+path.sep)&&fs.existsSync(file) ? route.fulfill({path:file}) : route.fulfill({status:404});
            });
        }
        await page.goto(base+'/static/canvas.html?id=merge-connection-'+Date.now());
        await page.waitForFunction(()=>window.CanvasEngine?.active&&typeof canvas!=='undefined'&&canvas&&!window.canvasEntryOverlay);
        const mockUpload=()=>{window.mergeUploads=0;uploadCroppedBlob=async()=>({url:'/fixture.png?merged='+(++mergeUploads),name:'merged.png'});};
        await page.evaluate(()=>{
            nodes=[{id:'a',type:'image',x:-600,y:0,url:'/fixture.png?1'},
                {id:'b',type:'image',x:-600,y:300,url:'/fixture.png?2'},
                {id:'merge',type:'storyboardMerge',x:0,y:0,w:460}];
            connections=[{id:'a-in',from:'a',to:'merge'},{id:'b-in',from:'b',to:'merge'}];
            selected.clear();viewport={x:60,y:100,scale:1};render();applyViewport();
        });
        await page.evaluate(mockUpload);
        await page.locator('[data-id="merge"] [data-storyboard-merge-run]').click();
        await page.waitForFunction(()=>nodes.find(n=>n.id==='merge').runStatus==='done');
        const assertLine=async()=>{
            await page.waitForFunction(()=>connections.some(c=>c.from==='merge'&&classicLinkDom.get(c.id)?.path.isConnected));
            const line=await page.evaluate(()=>{
                const edge=connections.find(c=>c.from==='merge'),el=classicLinkDom.get(edge.id).path;
                const from=portPoint(edge.from,'out'),to=portPoint(edge.to,'in'),points=el.getAttribute('d').match(/-?\d+(?:\.\d+)?/g).map(Number);
                return {count:connections.filter(c=>c.from==='merge').length,allowed:canConnect(edge.from,edge.to),indexed:classicConnectionModelIndex.has(edge.id),
                    aligned:Math.abs(points[0]-from.x)<1&&Math.abs(points[1]-from.y)<1&&Math.abs(points.at(-2)-to.x)<1&&Math.abs(points.at(-1)-to.y)<1,stroke:getComputedStyle(el).stroke};
            });
            assert.equal(line.count,1);assert.equal(line.allowed,true);assert.equal(line.indexed,true);assert.equal(line.aligned,true);assert.notEqual(line.stroke,'none');
            return line;
        };
        const initial=await assertLine(),outId=await page.evaluate(()=>nodes.find(n=>n.type==='output').id);
        await page.evaluate(()=>saveCanvas());await page.waitForFunction(()=>!savingCanvasNow&&!saveCanvasAgain);
        await assertLine();
        await page.reload();await page.waitForFunction(()=>typeof nodes!=='undefined'&&nodes.some(n=>n.id==='merge'));
        await assertLine();
        const header=page.locator(`[data-id="${outId}"] .node-head`),rect=await header.boundingBox();
        const before=await page.evaluate(()=>classicLinkDom.get(connections.find(c=>c.from==='merge').id).path.getAttribute('d'));
        await page.mouse.move(rect.x+30,rect.y+15);await page.mouse.down();await page.mouse.move(rect.x+80,rect.y+65,{steps:8});await page.mouse.up();
        await assertLine();
        assert.notEqual(await page.evaluate(()=>classicLinkDom.get(connections.find(c=>c.from==='merge').id).path.getAttribute('d')),before);
        await page.evaluate(mockUpload);await page.evaluate(()=>runStoryboardMergeNode('merge'));
        assert.equal(await page.evaluate(()=>nodes.filter(n=>n.type==='output').length),1);assert.equal(await page.evaluate(()=>nodes.find(n=>n.type==='output').id),outId);
        await assertLine();
        // 模拟旧版保存时丢线：只有归属和结果一致的唯一组可恢复。
        await page.evaluate(()=>{
            connections=connections.filter(c=>c.from!=='merge');delete nodes.find(n=>n.id==='merge').storyboardMergeConnectionVersion;
            sanitizeConnections();render();
        });
        const repaired=await assertLine();
        await page.evaluate(()=>document.documentElement.classList.add('theme-dark','studio-theme-dark'));
        await page.screenshot({path:path.join(output,'repaired-line-dark.png')});
        await page.evaluate(()=>{connections=connections.filter(c=>c.from!=='merge');sanitizeConnections();render();});
        assert.equal(await page.evaluate(()=>connections.filter(c=>c.from==='merge').length),0);
        await page.evaluate(()=>saveCanvas());await page.waitForFunction(()=>!savingCanvasNow&&!saveCanvasAgain);
        await page.reload();await page.waitForFunction(()=>typeof nodes!=='undefined'&&nodes.some(n=>n.id==='merge'));
        assert.equal(await page.evaluate(()=>connections.filter(c=>c.from==='merge').length),0);
        const conservative=await page.evaluate(()=>{
            const seed=owners=>{
                nodes=[{id:'merge',type:'storyboardMerge',x:0,y:0,w:460,outputUrl:'/fixture.png?result'},...owners.map((owner,i)=>({id:'out'+i,type:'output',x:600+i*400,y:0,images:[{url:'/fixture.png?result'}],platformIncoming:owner?{merge:'/fixture.png?result'}:{}}))];
                connections=[];sanitizeConnections();return connections.length;
            };
            return {ambiguous:seed([true,true]),unowned:seed([false]),unique:seed([true])};
        });
        assert.deepEqual(conservative,{ambiguous:0,unowned:0,unique:1});
        const ordinaryGroup=await page.evaluate(()=>{
            nodes=[{id:'merge',type:'storyboardMerge',x:0,y:0,w:460},{id:'group',type:'group',x:600,y:0,w:300,h:220,items:[]}];connections=[];
            const allowed=canConnect('merge','group');connections.push({id:'manual',from:'merge',to:'group'});render();sanitizeConnections();
            return {allowed,type:nodes.find(n=>n.id==='group').type,edges:connections.length};
        });
        assert.deepEqual(ordinaryGroup,{allowed:true,type:'output',edges:1});
        assert.deepEqual(errors,[]);
        const report={cases:['real-collage-svg-line','save-retains-edge','reload-retains-edge','drag-keeps-port-alignment','rerun-reuses-output','legacy-owned-result-repair','intentional-disconnect-survives-reload','ambiguous-and-unowned-not-repaired','ordinary-group-accepts-collage'],initial,repaired,conservative,ordinaryGroup,errors};
        fs.writeFileSync(path.join(output,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
    } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
