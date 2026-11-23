// 静态资源缓存：同一路径只保留最近写入的版本，总条数有上限，旧版本在升级后清理。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../../static/media-cache-sw.js'), 'utf8');
function storage() {
    const stores = new Map();
    const open = async name => {
        if (!stores.has(name)) stores.set(name, new Map());
        const store = stores.get(name);
        const urlOf = key => typeof key === 'string' ? key : key.url;
        return {
            async match(key) { return store.get(urlOf(key))?.clone(); },
            async put(key, value) { store.delete(urlOf(key)); store.set(urlOf(key), value.clone()); },
            async keys() { return [...store.keys()].map(url => new Request(url)); },
            async delete(key) { return store.delete(urlOf(key)); },
        };
    };
    return {stores, caches:{open, async keys() { return [...stores.keys()]; }, async delete(name) { return stores.delete(name); }}};
}
function worker(code, shared) {
    const listeners = {};
    const tasks = [];
    const context = {
        URL, Request, Response, Headers, Map, Set, Date, console, setTimeout, clearTimeout,
        self:{location:{origin:'http://fixture'}, addEventListener(name, fn) { listeners[name] = fn; },
              clients:{claim:async () => {}}, skipWaiting:async () => {}},
        caches:shared.caches,
        fetch:async () => new Response('x', {headers:{'Content-Type':'application/javascript'}}),
    };
    vm.createContext(context);
    vm.runInContext(code, context);
    const event = {waitUntil(promise) { tasks.push(promise); }};
    return {
        context, listeners,
        async load(url) {
            const response = await context.handleStaticAssetRequest(new Request(url), event);
            await response.text();
            while (tasks.length) await Promise.all(tasks.splice(0));
        },
        async activate() {
            const pending = [];
            await listeners.activate({waitUntil(p) { pending.push(p); }});
            await Promise.all(pending);
        },
    };
}
const staticUrls = shared => [...(shared.stores.get('shiyin-static-assets-v3') || new Map()).keys()];
test('only the most recent versions of one path survive after an upgrade', async () => {
    const shared = storage();
    const sw = worker(source, shared);
    for (const v of ['1', '2', '3']) await sw.load(`http://fixture/static/js/canvas.js?v=${v}`);
    // 裁剪最多 30 秒一次：越过节流后的下一次写入会触发裁剪。
    vm.runInContext('lastStaticTrim = 0', sw.context);
    await sw.load('http://fixture/static/js/other.js?v=1');
    assert.deepEqual(staticUrls(shared).filter(u => u.includes('canvas.js')).map(u => new URL(u).searchParams.get('v')), ['2', '3']);
    assert.ok(staticUrls(shared).some(u => u.includes('other.js')), '其他路径不受影响');
});
test('total entry cap evicts the oldest entries', async () => {
    const shared = storage();
    const sw = worker(source.replace('const MAX_STATIC_ENTRIES = 1500;', 'const MAX_STATIC_ENTRIES = 3;'), shared);
    for (const n of ['a', 'b', 'c', 'd', 'e']) await sw.load(`http://fixture/static/js/${n}.js?v=1`);
    // 裁剪最多 30 秒一次：首个条目写入后立即裁剪，其余写入等待下一次；激活时再裁一次。
    await sw.activate();
    const names = staticUrls(shared).map(u => new URL(u).pathname.split('/').pop());
    assert.deepEqual(names, ['c.js', 'd.js', 'e.js']);
});
test('activation cleans stale static entries left by earlier versions', async () => {
    const shared = storage();
    const cache = await shared.caches.open('shiyin-static-assets-v3');
    for (const v of ['1', '2', '3', '4']) await cache.put(new Request(`http://fixture/static/css/app.css?v=${v}`), new Response('x'));
    const sw = worker(source, shared);
    await sw.activate();
    assert.deepEqual(staticUrls(shared).map(u => new URL(u).searchParams.get('v')), ['3', '4']);
});
