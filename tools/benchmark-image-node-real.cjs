// 安装版普通图片生成节点的真实付费验证。必须显式传入 --execute 和本机计划文件。
// 不修改平台配置、不读取 API Key、不复用或覆盖已有画布。
const {chromium} = require('playwright');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

async function main() {
    const args = process.argv.slice(2);
    if (!args.includes('--execute') || !args.includes('--plan')) {
        throw new Error('真实付费生成：node tools/benchmark-image-node-real.cjs --execute --plan <本机计划.json>');
    }
    const planPath = path.resolve(args[args.indexOf('--plan') + 1]);
    const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
    const output = path.resolve(plan.output);
    fs.mkdirSync(output, {recursive:true});
    const reportPath = path.join(output, 'results.json');
    if (fs.existsSync(reportPath)) throw new Error('已有测试记录；请使用新目录，避免重复付费或覆盖证据');
    const base = plan.base || 'http://127.0.0.1:7777';
    if (new URL(base).hostname !== '127.0.0.1') throw new Error('此入口仅测本机安装版');
    if (!plan.references?.length || !plan.shots?.length) throw new Error('计划需要 references 和 shots');
    const commandLine = execFileSync('powershell', ['-NoProfile', '-Command',
        "(Get-CimInstance Win32_Process -Filter \"Name='lw-canvas-backend.exe'\" | Where-Object { $_.ExecutablePath -eq 'D:\\Program Files\\LW无限画布\\app\\backend\\lw-canvas-backend\\lw-canvas-backend.exe' }).CommandLine"],
        {encoding:'utf8', windowsHide:true});
    const token = commandLine.match(/--desktop-token\s+(\S+)/)?.[1];
    if (!token) throw new Error('未发现目标安装版运行组件');
    const report = {status:'preparing', started_at:new Date().toISOString(), base,
        method:'安装版真实页面、普通 generator 节点、真实按钮、未拦截或模拟生成接口',
        references:[], shots:[], events:[], page_errors:[]};
    const save = () => fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    const browser = await chromium.launch({headless:true});
    try {
        const context = await browser.newContext({viewport:{width:1600,height:1100}});
        const auth = await context.request.get(base + '/api/auth/bootstrap?token=' + encodeURIComponent(token), {maxRedirects:0});
        if (auth.status() !== 303) throw new Error('本机宿主鉴权失败：' + auth.status());
        const settingsResponse = await context.request.get(base+'/api/app-settings');
        if (!settingsResponse.ok()) throw new Error('无法读取安装版设置');
        const settings = await settingsResponse.json();
        report.image_node_prompt_optimization = settings.image_node_prompt_optimization;
        const config = await (await context.request.get(base+'/api/config')).json();
        report.providers = (config.api_providers||[]).filter(p=>plan.shots.some(s=>s.provider===p.id))
            .map(p=>({id:p.id,name:p.name,image_models:p.image_models}));
        for (const ref of plan.references) {
            const response = await context.request.get(base+ref.url);
            if (!response.ok()) throw new Error('参考图不可访问：'+ref.url+' '+response.status());
            const body = await response.body();
            report.references.push({...ref,bytes:body.length,sha256:crypto.createHash('sha256').update(body).digest('hex')});
        }
        const create = await context.request.post(base+'/api/canvases', {data:{title:plan.title,kind:'classic',icon:'⏱️'}});
        if (!create.ok()) throw new Error('独立测试画布创建失败');
        report.canvas_id = (await create.json()).canvas.id;
        report.canvas_url = base+'/static/canvas.html?id='+report.canvas_id;
        save();
        const page = await context.newPage();
        page.on('pageerror', e=>{report.page_errors.push(e.message);save();});
        const submissions = new Map();
        const handlers = new Set();
        page.on('request', request=>{
            if (request.method()==='POST' && new URL(request.url()).pathname==='/api/canvas-image-tasks') {
                const payload = request.postDataJSON();
                const shot = report.shots.find(s=>s.provider===payload.provider_id && s.prompt===payload.prompt && !s.request_at);
                if (shot) {shot.request_at=Date.now();shot.payload=payload;submissions.set(request,shot);save();}
            }
        });
        page.on('response', response=>{
            const pathname = new URL(response.url()).pathname;
            if (!pathname.startsWith('/api/canvas-image-tasks')) return;
            const work = (async()=>{
                if (response.request().method()==='POST') {
                    const shot = submissions.get(response.request());
                    if (!shot) return;
                    shot.submit_response_at=Date.now();shot.submit_http_status=response.status();
                    const data = await response.json();shot.task_id=data.task_id;shot.submit_result=data;
                } else {
                    const data = await response.json();
                    const shot = report.shots.find(s=>s.task_id===data.id);
                    if (!shot) return;
                    shot.last_status=data.status;
                    if (['succeeded','failed'].includes(data.status) && !shot.observed_complete_at) {
                        shot.observed_complete_at=Date.now();shot.task=data;
                        console.log(JSON.stringify({shot:shot.id,status:data.status,seconds:((Date.now()-shot.click_at)/1000).toFixed(2)}));
                    }
                }
                save();
            })().catch(e=>{report.events.push({type:'observer-error',error:e.message});save();});
            handlers.add(work);work.finally(()=>handlers.delete(work));
        });
        await page.goto(report.canvas_url);
        await page.waitForFunction(()=>window.CanvasEngine?.active && typeof canvas!=='undefined' && canvas && !window.canvasEntryOverlay, null, {timeout:120000});
        report.web_resources = await page.evaluate(()=>Array.from(document.scripts).map(s=>s.src).filter(s=>s.includes('canvas.js')));
        await page.evaluate(({references,shots})=>{
            selected.clear();nodes=[];connections=[];
            references.forEach((r,i)=>nodes.push({id:'bench-ref-'+i,type:'image',x:0,y:i*480,url:r.url,name:r.name,width:r.width,height:r.height}));
            shots.forEach((s,i)=>{
                const id='bench-'+s.id;
                nodes.push({id,type:'generator',x:460+i%2*1100,y:Math.floor(i/2)*680,apiProvider:s.provider,model:s.model,
                    ratio:s.ratio||'portrait43',resolution:s.resolution||'2k',count:1,prompt:s.prompt,w:390,h:430,inputs:references.map((_,j)=>'bench-ref-'+j)});
                references.forEach((r,j)=>connections.push({id:'bench-link-'+i+'-'+j,from:'bench-ref-'+j,to:id}));
            });
            viewport={x:15,y:30,scale:.36};render();applyViewport();scheduleSave();
        }, {references:plan.references,shots:plan.shots});
        await page.evaluate(()=>saveCanvas());
        await page.evaluate(()=>{
            window.__imageBenchUi={};
            window.__imageBenchTimer=setInterval(()=>{
                nodes.filter(n=>n.id.startsWith('bench-') && n.type==='generator').forEach(n=>{
                    if(['done','failed'].includes(n.runStatus) && !window.__imageBenchUi[n.id])
                        window.__imageBenchUi[n.id]={at:Date.now(),status:n.runStatus};
                });
            },50);
        });
        await page.screenshot({path:path.join(output,'canvas-before.png')});
        report.status='running';save();
        const waves = [...new Set(plan.shots.map(s=>s.wave||1))];
        for (const wave of waves) {
            const group = plan.shots.filter(s=>(s.wave||1)===wave);
            for (const spec of group) {
                const shot={...spec,click_at:Date.now()};report.shots.push(shot);save();
                const button=page.locator('.node[data-id="bench-'+spec.id+'"] .gen-btn');
                // 真实点击，节点在大型画布视口外时先平移视口，不重设节点或跳过处理函数。
                await page.evaluate(id=>{
                    const n=nodes.find(n=>n.id===id);viewport={x:30-n.x*.7,y:70-n.y*.7,scale:.7};applyViewport();
                },'bench-'+spec.id);
                await button.click({timeout:15000});
            }
            const deadline=Date.now()+(plan.timeout_seconds||1200)*1000;
            while (Date.now()<deadline) {
                const states = await page.evaluate(ids=>ids.map(id=>{
                    const n=nodes.find(n=>n.id==='bench-'+id);
                    const outputs=nodes.filter(n=>n.type==='output').flatMap(o=>(o.images||[]).filter(im=>im?.run?.node?.id===n.id));
                    return {id,status:n.runStatus,error:n.runError,generated:n.generatedOutputs||[],outputs,ui:window.__imageBenchUi[n.id]};
                }),group.map(s=>s.id));
                for (const state of states) {
                    const shot=report.shots.find(s=>s.id===state.id);
                    if (['done','failed'].includes(state.status) && !shot.ui_complete_at) {
                        shot.ui_complete_at=state.ui?.at||Date.now();shot.ui_state=state;
                        shot.image_loads=[];
                        for (const item of state.generated) {
                            const url=typeof item==='string'?item:item.url;if(!url)continue;
                            const loaded=await page.evaluate(async url=>{
                                const started=performance.now();const im=new Image();im.src=url;
                                try {await im.decode();return {ok:true,width:im.naturalWidth,height:im.naturalHeight,decode_ms:performance.now()-started};}
                                catch {return {ok:false,decode_ms:performance.now()-started};}
                            },url);
                            shot.image_loads.push({url,...loaded,observed_at:Date.now()});
                            const imageResponse=await context.request.get(base+url);
                            if(imageResponse.ok()){
                                const bytes=await imageResponse.body();
                                const target=path.join(output,specSafeName(shot.id)+path.extname(new URL(url,base).pathname));
                                fs.writeFileSync(target,bytes);
                                shot.local_image=target;shot.output_bytes=bytes.length;
                                shot.output_sha256=crypto.createHash('sha256').update(bytes).digest('hex');
                            }
                        }
                    }
                }
                save();
                if (group.every(s=>report.shots.find(r=>r.id===s.id)?.ui_complete_at)) break;
                console.log(JSON.stringify({wave,pending:states.filter(s=>!['done','failed'].includes(s.status)).map(s=>s.id),elapsed_s:Math.round((Date.now()-Math.min(...report.shots.filter(s=>group.some(g=>g.id===s.id)).map(s=>s.click_at)))/1000)}));
                await page.waitForTimeout(10000);
            }
            if (!group.every(s=>report.shots.find(r=>r.id===s.id)?.ui_complete_at)) {
                report.status='observation-timeout';save();throw new Error('达到观测上限；不重提付费任务，按 task_id 续查');
            }
        }
        await Promise.allSettled([...handlers]);
        for(const shot of report.shots){
            const task=shot.task||{},result=task.result||{};
            shot.timings={click_to_request_s:(shot.request_at-shot.click_at)/1000,
                submit_response_s:(shot.submit_response_at-shot.request_at)/1000,
                backend_total_s:task.updated_at-task.created_at,
                before_generation_s:result.generation_started_at-task.created_at,
                generation_and_save_s:result.generation_elapsed_seconds,
                after_generation_s:task.updated_at-result.generation_completed_at,
                click_to_observed_result_s:(shot.observed_complete_at-shot.click_at)/1000,
                click_to_ui_sample_s:(shot.ui_complete_at-shot.click_at)/1000};
        }
        await page.evaluate(()=>{viewport={x:15,y:30,scale:.3};applyViewport();return saveCanvas();});
        await page.screenshot({path:path.join(output,'canvas-complete.png')});
        report.status=report.shots.every(s=>s.task?.status==='succeeded')?'completed':'completed-with-failures';
        report.completed_at=new Date().toISOString();save();
        console.log(JSON.stringify({status:report.status,canvas_id:report.canvas_id,shots:report.shots.map(s=>({id:s.id,...s.timings}))}));
    } finally {await browser.close();}
}
function specSafeName(value){return value.replace(/[^a-zA-Z0-9_-]/g,'_');}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
