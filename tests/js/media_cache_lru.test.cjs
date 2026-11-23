// 媒体缓存淘汰：命中重写形成近似 LRU、裁剪节流、字节数索引持久化（不逐条 match）。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const original = fs.readFileSync(path.join(__dirname, '../../static/media-cache-sw.js'), 'utf8');

function withLimits({entries, bytes}) {
    let source = original;
    if (entries !== undefined) {
        assert.ok(source.includes('const MAX_ENTRIES = 4000;'));
        source = source.replace('const MAX_ENTRIES = 4000;', `const MAX_ENTRIES = ${entries};`);
    }
    if (bytes !== undefined) {
        assert.ok(source.includes('const MAX_BYTES = 384 * 1024 * 1024;'));
        source = source.replace('const MAX_BYTES = 384 * 1024 * 1024;', `const MAX_BYTES = ${bytes};`);
    }
    return source;
}

function storage() {
    // 与 CacheStorage 规范一致：put 先删除同键旧条目再追加，keys() 按写入顺序返回。
    const stores = new Map();
    const stats = {keys:0, matches:[], puts:[]};
    const caches = {
        async open(name) {
            if (!stores.has(name)) stores.set(name, new Map());
            const store = stores.get(name);
            const urlOf = key => typeof key === 'string' ? key : key.url;
            return {
                async match(key) { stats.matches.push(urlOf(key)); return store.get(urlOf(key))?.clone(); },
                async put(key, value) { stats.puts.push(urlOf(key)); store.delete(urlOf(key)); store.set(urlOf(key), value.clone()); },
                async keys() { stats.keys++; return [...store.keys()].map(url => new Request(url)); },
                async delete(key) { return store.delete(urlOf(key)); },
            };
        },
        async delete(name) { return stores.delete(name); },
    };
    return {stores, stats, caches};
}

function worker(source, shared, clock) {
    let network = 0;
    const tasks = [];
    class FakeDate extends Date { static now() { return clock.now; } }
    const context = {
        URL, Request, Response, Headers, Map, Date:FakeDate, console, setTimeout, clearTimeout,
        self:{location:{origin:'http://fixture'}, addEventListener(){}},
        caches:shared.caches,
        fetch:async request => {
            const url = typeof request === 'string' ? request : request.url;
            if (url.includes('/api/auth/status')) return new Response('{}', {headers:{'X-Media-Account':'scope-a'}});
            network++;
            return new Response('123456789', {headers:{'X-Media-Account':'scope-a', 'Content-Type':'image/webp', 'Content-Length':'9'}});
        },
    };
    vm.createContext(context);
    vm.runInContext(source, context);
    const event = {waitUntil(promise) { tasks.push(promise); }};
    return {
        get network() { return network; },
        async get(name) {
            const response = await context.handleImageRequest(new Request(`http://fixture/api/media-preview?w=512&rev=r1&url=${name}`), event);
            await response.text();
            while (tasks.length) await Promise.all(tasks.splice(0));
        },
    };
}

function mediaNames(shared) {
    const store = shared.stores.get('shiyin-media-session-v3') || new Map();
    return [...store.keys()].filter(url => url.includes('/api/media-preview')).map(url => new URL(url).searchParams.get('url'));
}

test('hit after touch interval moves entry to the end; trim evicts least recently used', async () => {
    const shared = storage();
    const clock = {now:1_000_000};
    const sw = worker(withLimits({entries:3}), shared, clock);
    for (const name of ['a', 'b', 'c']) await sw.get(name);
    assert.equal(sw.network, 3);
    assert.equal(shared.stats.keys, 1, '30 秒内多次写入只裁剪一次');
    clock.now += 11 * 60 * 1000;
    const keysBefore = shared.stats.keys;
    await sw.get('a');
    assert.equal(sw.network, 3, '带 rev 的条目命中不走网络');
    assert.equal(shared.stats.keys, keysBefore, '命中不触发裁剪');
    assert.deepEqual(mediaNames(shared), ['b', 'c', 'a']);
    clock.now += 31 * 1000;
    await sw.get('d');
    assert.deepEqual(mediaNames(shared), ['c', 'a', 'd']);
});

test('hits within touch interval do not rewrite entries', async () => {
    const shared = storage();
    const clock = {now:2_000_000};
    const sw = worker(original, shared, clock);
    await sw.get('a');
    const puts = shared.stats.puts.length;
    clock.now += 60 * 1000;
    await sw.get('a');
    await sw.get('a');
    assert.equal(shared.stats.puts.length, puts);
});

test('restarted worker trims from the saved byte index instead of matching every key', async () => {
    const shared = storage();
    const clock = {now:3_000_000};
    const first = worker(withLimits({entries:3}), shared, clock);
    // 每次写入间隔超过裁剪节流窗口，索引覆盖全部条目（窗口内的新条目留到下次运行时 match 一次）。
    for (const name of ['a', 'b', 'c']) { await first.get(name); clock.now += 31 * 1000; }
    assert.ok(shared.stores.get('shiyin-media-session-v3').has('http://fixture/__shiyin-media-cache-index__'));
    clock.now += 60 * 1000;
    const second = worker(withLimits({entries:3}), shared, clock);
    shared.stats.matches.length = 0;
    await second.get('d');
    const perKey = shared.stats.matches.filter(url => url.includes('/api/media-preview') && !url.includes('url=d'));
    assert.deepEqual(perKey, [], '索引已知的条目不应逐条 match');
    assert.deepEqual(mediaNames(shared), ['b', 'c', 'd']);
});

test('entries written by the previous worker are sized once and the byte cap still applies', async () => {
    const shared = storage();
    const clock = {now:4_000_000};
    const cache = await shared.caches.open('shiyin-media-session-v3');
    for (const name of ['old1', 'old2']) {
        // 旧版 SW 写入的条目：只有 X-Cache-Bytes，没有索引。
        await cache.put(new Request(`http://fixture/api/media-preview?w=512&rev=r1&url=${name}&__media_session=scope-a`),
            new Response('123456789', {headers:{'X-Cache-Bytes':'9', 'X-Cache-Time':String(clock.now), 'Content-Type':'image/webp'}}));
    }
    const sw = worker(withLimits({bytes:20}), shared, clock);
    shared.stats.matches.length = 0;
    await sw.get('new');
    const oldMatches = shared.stats.matches.filter(url => url.includes('url=old'));
    assert.equal(oldMatches.length, 2, '旧条目各 match 一次读取大小');
    assert.deepEqual(mediaNames(shared), ['old2', 'new'], '27 字节超出 20 字节上限，淘汰最旧条目');
});
