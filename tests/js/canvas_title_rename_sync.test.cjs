// 回归：列表页改名后，常驻编辑器的整盘保存不得把旧标题写回。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(process.env.CANVAS_SOURCE || 'static/js/canvas.js', 'utf8').replace(/\r\n/g, '\n');
const start = source.indexOf('function adoptRemoteCanvasMeta(');
const saveStart = source.indexOf('async function saveCanvas(){', start);
const end = source.indexOf('\n}\n', source.indexOf('notifyCanvasSaveSettled();', saveStart)) + 3;
assert.ok(start > 0 && saveStart > start && end > saveStart, '未找到保存相关源码');

// 按 main.py update_canvas_sync / update_canvas_meta_sync 的规则模拟服务器。
function fakeServer(initial){
    const db = {...initial};
    return {
        db,
        renameMeta(title){ db.title = title; db.revision += 1; },
        async put(body, {hold} = {}){
            if(hold) await hold;
            if(body.base_revision && db.revision && body.base_revision !== db.revision){
                return {status:409, ok:false, json:async () => ({detail:{canvas:{...db}, revision:db.revision, updated_at:db.updated_at}})};
            }
            db.title = body.title;
            db.revision += 1;
            db.updated_at += 1;
            return {status:200, ok:true, json:async () => ({canvas:{...db}})};
        }
    };
}
function editor(server, canvasState){
    const timers = [];
    const titleEl = {textContent:canvasState.title};
    const context = vm.createContext({
        window:{}, console, TextEncoder, JSON, Number, Math, Boolean, String, Map, Set, Date,
        CanvasPlatformGroups:{prepare(){}}, CLASSIC_SAVE_QUEUE_ENABLED:true, CLIENT_ID:'c1',
        canvas:{...canvasState}, nodes:[], connections:[], viewport:{x:0, y:0, scale:1},
        lastCanvasUpdatedAt:canvasState.updated_at, localCanvasDirty:true, applyingRemoteCanvas:false,
        saveIdleHandle:0, savingCanvasNow:false, saveCanvasAgain:false, saveRetryTimer:0, saveRetryDelay:0,
        localCanvasSaveSequence:1, savedVideoClipSequencesByCanvas:new Map(),
        currentCanvasTitle:titleEl, currentCanvasTime:null, tr:key => key,
        sanitizeConnections(){}, serializableCanvasNodes:() => [], setStatus(){}, loadCanvasList(){},
        flushPendingVideoClipDeletions:async () => {}, scheduleCanvasSaveRetry(){}, notifyCanvasSaveSettled(){},
        formatCanvasTime:() => '', clearTimeout(){}, applyRemoteCanvasData(){},
        setTimeout:fn => { timers.push(fn); return timers.length; },
        hold:null,
        fetch:(url, options) => server.put(JSON.parse(options.body), {hold:context.hold})
    });
    vm.runInContext(source.slice(start, end), context);
    return {
        context, titleEl,
        async saveUntilIdle(){
            await vm.runInContext('saveCanvas()', context);
            while(timers.length){ timers.shift()(); await new Promise(resolve => setImmediate(resolve)); }
        }
    };
}

(async () => {
    // 1. 常驻编辑器带旧标题和旧 revision 保存：409 后应采用服务器标题再重试。
    const server = fakeServer({id:'a', title:'旧名', icon:'layers', revision:5, updated_at:100});
    const session = editor(server, {...server.db});
    server.renameMeta('新名');
    await session.saveUntilIdle();
    assert.equal(server.db.title, '新名', '整盘保存把列表页的新名称覆盖回旧名');
    assert.equal(session.context.canvas.title, '新名', '编辑器内存标题未更新');
    assert.equal(session.titleEl.textContent, '新名', '编辑器标题栏未更新');

    // 2. 保存请求在途时本地改名：迟到的响应不能把本地标题改回旧值。
    const server2 = fakeServer({id:'b', title:'旧名', icon:'layers', revision:1, updated_at:100});
    const session2 = editor(server2, {...server2.db});
    let release;
    session2.context.hold = new Promise(resolve => { release = resolve; });
    const pending = vm.runInContext('saveCanvas()', session2.context);
    session2.context.canvas.title = '新名';
    release();
    await pending;
    assert.equal(session2.context.canvas.title, '新名', '在途保存响应覆盖了本地新标题');

    // 3. 远端版本判断：仅 revision 递增也视为有更新，旧版本不算。
    const ctx = session.context;
    ctx.lastCanvasUpdatedAt = 200; ctx.canvas.revision = 7;
    assert.equal(vm.runInContext('remoteCanvasIsNewer(200, 8)', ctx), true);
    assert.equal(vm.runInContext('remoteCanvasIsNewer(200, 7)', ctx), false);
    assert.equal(vm.runInContext('remoteCanvasIsNewer(201, 0)', ctx), true);
    console.log('canvas title rename sync: 3 scenarios passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
