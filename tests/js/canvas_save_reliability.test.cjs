const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const canvasSource = fs.readFileSync('static/js/canvas.js', 'utf8').replace(/\r\n/g, '\n');
const sessionHostSource = fs.readFileSync('static/js/canvas-session-host.js', 'utf8').replace(/\r\n/g, '\n');

const adoptStart = canvasSource.indexOf('function adoptRemoteCanvasMeta(');
const saveStart = canvasSource.indexOf('async function saveCanvas(){', adoptStart);
const saveEnd = canvasSource.indexOf('\n}\n', canvasSource.indexOf('notifyCanvasSaveSettled();', saveStart)) + 3;
assert.ok(adoptStart > 0 && saveStart > adoptStart && saveEnd > saveStart, 'saveCanvas slice not found');

function makeSaveContext(overrides = {}) {
    const alertBtn = { hidden: true, title: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
    const statuses = [];
    const appliedRemotes = [];
    let retries = 0;
    const context = vm.createContext({
        window: {},
        document: { getElementById: id => (id === 'canvasSaveAlert' ? alertBtn : null) },
        console,
        TextEncoder,
        JSON,
        Number,
        Math,
        Boolean,
        String,
        Array,
        Map,
        Set,
        Date,
        Promise,
        setTimeout,
        clearTimeout,
        AbortController,
        CanvasPlatformGroups: { prepare() {} },
        CLASSIC_SAVE_QUEUE_ENABLED: true,
        CLIENT_ID: 'client-1',
        canvas: { id: 'c1', title: '新画布', icon: '🧩', revision: 1, updated_at: 100, logs: [] },
        nodes: [{ id: 'n1', type: 'prompt', text: 'hello' }],
        connections: [],
        viewport: { x: 0, y: 0, scale: 1 },
        lastCanvasUpdatedAt: 100,
        localCanvasDirty: true,
        applyingRemoteCanvas: false,
        saveIdleHandle: 0,
        savingCanvasNow: false,
        saveCanvasAgain: false,
        saveRetryTimer: 0,
        saveRetryDelay: 0,
        localCanvasSaveSequence: 1,
        savedVideoClipSequencesByCanvas: new Map(),
        currentCanvasTitle: { textContent: '新画布' },
        currentCanvasTime: null,
        tr: key => key,
        sanitizeConnections() {},
        serializableCanvasNodes: () => context.nodes,
        setStatus: text => statuses.push(text),
        loadCanvasList() {},
        flushPendingVideoClipDeletions: async () => {},
        scheduleCanvasSaveRetry: () => { retries += 1; },
        notifyCanvasSaveSettled() {},
        formatCanvasTime: () => '',
        applyRemoteCanvasData: remote => {
            assert.equal(context.savingCanvasNow, false, 'applyRemoteCanvasData 应在 savingCanvasNow 释放后执行');
            appliedRemotes.push(remote);
        },
        fetch: async () => ({ status: 200, ok: true, json: async () => ({ canvas: { id: 'c1', title: '新画布', icon: '🧩', revision: 2, updated_at: 200 } }) }),
        ...overrides,
    });
    vm.runInContext(canvasSource.slice(adoptStart, saveEnd), context);
    return { context, alertBtn, statuses, appliedRemotes, retries: () => retries };
}

(async () => {
    // 1. await saveCanvas() 遇到 409 冲突时应在同一次调用内闭环重试并真正落库。
    let calls = 0;
    const serverDb = { id: 'c1', title: '新画布', icon: '🧩', revision: 2, updated_at: 150, nodes: [] };
    const s1 = makeSaveContext({
        fetch: async (_url, options) => {
            calls += 1;
            const body = JSON.parse(options.body);
            if (body.base_revision !== serverDb.revision) {
                return { status: 409, ok: false, json: async () => ({ detail: { canvas: { ...serverDb }, revision: serverDb.revision, updated_at: serverDb.updated_at } }) };
            }
            serverDb.nodes = body.nodes;
            serverDb.revision += 1;
            serverDb.updated_at = 300;
            return { status: 200, ok: true, json: async () => ({ canvas: { ...serverDb } }) };
        },
    });
    await vm.runInContext('saveCanvas()', s1.context);
    assert.equal(calls, 2, '应在同一次 await saveCanvas() 内完成 409 重试');
    assert.equal(serverDb.nodes.length, 1, '重试后节点应已真正写入服务端');
    assert.equal(s1.context.localCanvasDirty, false);
    assert.equal(s1.context.canvas.revision, 3);
    assert.equal(s1.alertBtn.hidden, true);

    // 2. 空本地视图命中 409 且远端已有节点时，不得覆盖远端内容，而是采纳远端数据。
    let emptyOverwrites = 0;
    const remotePopulated = { id: 'c2', title: '已有内容', icon: '🧩', revision: 5, updated_at: 500, nodes: [{ id: 'keep', type: 'image' }] };
    const s2 = makeSaveContext({
        canvas: { id: 'c2', title: '已有内容', icon: '🧩', revision: 1, updated_at: 100, logs: [] },
        nodes: [],
        fetch: async () => {
            emptyOverwrites += 1;
            return { status: 409, ok: false, json: async () => ({ detail: { canvas: remotePopulated, revision: 5, updated_at: 500 } }) };
        },
    });
    await vm.runInContext('saveCanvas()', s2.context);
    assert.equal(emptyOverwrites, 1, '空画布遇 409 不应重试覆盖远端');
    assert.equal(s2.appliedRemotes.length, 1);
    assert.equal(s2.appliedRemotes[0].nodes[0].id, 'keep');

    // 3. prepare() 抛错时必须捕获、释放锁并显示可见保存失败告警。
    const s3 = makeSaveContext({
        CanvasPlatformGroups: { prepare() { throw new Error('prepare boom'); } },
    });
    await vm.runInContext('saveCanvas()', s3.context);
    assert.equal(s3.context.savingCanvasNow, false);
    assert.equal(s3.alertBtn.hidden, false, '保存失败时应显示可见告警按钮');
    assert.match(s3.alertBtn.title, /prepare boom/);

    // 4. PUT 请求超时中止后必须释放 savingCanvasNow、显示告警并排入重试。
    const s4 = makeSaveContext({
        fetch: (_url, options) => new Promise((_resolve, reject) => {
            options.signal.addEventListener('abort', () => {
                const err = new Error('aborted');
                err.name = 'AbortError';
                reject(err);
            });
            // 立即触发超时以便测试快速结束
            setTimeout(() => {
                const err = new Error('aborted');
                err.name = 'AbortError';
                reject(err);
            }, 10);
        }),
    });
    await vm.runInContext('saveCanvas()', s4.context);
    assert.equal(s4.context.savingCanvasNow, false);
    assert.equal(s4.alertBtn.hidden, false);
    assert.equal(s4.retries(), 1);

    // 5. 预热实例在等待 PersonalPreferences.ready 期间被 openProject 接管，initializeCanvasPage 不得二次 openCanvas。
    const initSlice = canvasSource.slice(canvasSource.indexOf('async function initializeCanvasPage(){'));
    let releasePrefs;
    const openedIds = [];
    const initCtx = vm.createContext({
        window: {
            location: { search: '?warm=1' },
            PersonalPreferences: { ready: new Promise(resolve => { releasePrefs = resolve; }) },
            __canvasExternalOpenRequested: false,
        },
        document: { readyState: 'complete', addEventListener() {} },
        localStorage: { getItem: () => null },
        URLSearchParams,
        setTimeout,
        clearTimeout,
        performance: { now: () => 1 },
        CANVAS_THEME_KEY: 'theme',
        tr: x => x,
        openCanvas: async id => openedIds.push(id),
        setCanvasMode() {},
        setStatus() {},
        renderQuickToolbarItems() {},
        startCanvasStatsLoop() {},
        updateCanvasStats() {},
        applyTheme() {},
        loadClassicShortcutLocalFallback() {},
        loadClassicShortcutSettings() {},
        applyQuickToolbarState() {},
        initOutputCompareEvents() {},
        initOutputPreviewZoomEvents() {},
        applyViewport() {},
    });
    vm.runInContext(initSlice, initCtx);
    // 模拟 openProject 在偏好就绪前接管并改写 URL
    initCtx.window.__canvasExternalOpenRequested = true;
    initCtx.window.location.search = '?id=new-project-1';
    releasePrefs();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(openedIds, [], 'openProject 接管后 initializeCanvasPage 不应二次打开画布');

    // 6. CanvasSessionHost.activeUrl() 应返回预热复用后真实的 ?id=... 地址。
    const frames = [];
    const manager = {
        id: 'frame-canvas',
        dataset: {},
        classList: {
            _set: new Set(['active']),
            contains(name) { return this._set.has(name); },
            toggle(name, on) { if (on) this._set.add(name); else this._set.delete(name); },
        },
        setAttribute() {},
        parentElement: { appendChild(el) { el.isConnected = true; frames.push(el); } },
    };
    const hostWindow = {
        location: { href: 'http://127.0.0.1:7777/', origin: 'http://127.0.0.1:7777' },
        addEventListener() {},
        setInterval: () => 1,
        setTimeout,
        clearTimeout,
        CanvasEntryProgress: { create: () => ({ error() {}, remove() {} }) },
        StudioPageState: { session: () => ({ checkpoint() {} }) },
    };
    const hostDoc = {
        body: { appendChild(el) { el.isConnected = true; frames.push(el); } },
        head: { appendChild() {} },
        getElementById: id => {
            if (id === 'frame-canvas') return frames.find(f => f.id === 'frame-canvas') || manager;
            return null;
        },
        createElement: tag => {
            const listeners = {};
            const el = {
                tagName: tag.toUpperCase(),
                dataset: {},
                style: {},
                isConnected: false,
                classList: {
                    _set: new Set(),
                    contains(name) { return this._set.has(name); },
                    toggle(name, on) { if (on) this._set.add(name); else this._set.delete(name); },
                },
                setAttribute() {},
                addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
                removeEventListener() {},
                remove() { this.isConnected = false; },
                contentWindow: {
                    location: { href: 'http://127.0.0.1:7777/static/canvas.html?warm=1' },
                    focus() {},
                    postMessage() {},
                    CanvasSessionLifecycle: {
                        state: () => ({ id: 'new-123', evictable: true }),
                        setActive() {},
                        async openProject(_id, url) {
                            el.contentWindow.location.href = url;
                            return true;
                        },
                    },
                },
            };
            return el;
        },
    };
    const hostCtx = vm.createContext({
        window: hostWindow,
        document: hostDoc,
        location: hostWindow.location,
        navigator: { deviceMemory: 8 },
        URL,
        Date,
        Number,
        Boolean,
        String,
        setTimeout,
        clearTimeout,
        console,
    });
    vm.runInContext(sessionHostSource, hostCtx);
    hostWindow.CanvasSessionHost.open('/static/canvas.html?id=new-123&project=default');
    assert.equal(
        hostWindow.CanvasSessionHost.activeUrl(),
        'http://127.0.0.1:7777/static/canvas.html?id=new-123&project=default',
        'activeUrl 应返回当前画布的真实 URL'
    );

    console.log('canvas save reliability: 6 scenarios passed');
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
