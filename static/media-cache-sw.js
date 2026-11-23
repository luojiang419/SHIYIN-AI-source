'use strict';
// 媒体缓存独立于应用版本；会话分区 + 实际源版本共同确定身份。
// 缓存名保持 v3：本版只改淘汰与鉴权节奏，不改条目格式，升级后沿用用户已有缓存。
const CACHE_NAME = 'shiyin-media-session-v3';
const STATIC_CACHE_PREFIX = 'shiyin-static-assets-';
const STATIC_CACHE_NAME = `${STATIC_CACHE_PREFIX}v3`;
// 作品页加画布缩略图约 2,800 张；1,000 条上限浏览一遍就开始反复淘汰。条数和字节双上限。
const MAX_ENTRIES = 4000;
const MAX_BYTES = 384 * 1024 * 1024;
const MAX_ITEM_BYTES = 16 * 1024 * 1024;
// 静态资源按完整地址（含 ?v=版本）缓存，每次升级都会新增一套条目。同一路径只保留最近写入的几个版本
// （不同页面可能带不同的 feature 查询串，所以不是 1），并给总条数设上限。
const STATIC_VERSIONS_PER_PATH = 2;
const MAX_STATIC_ENTRIES = 1500;
// 鉴权结果短时复用：原先每批媒体都先请求 /api/auth/status。登录/登出/注册经本 SW 时、
// 页面主文档导航（含桌面 bootstrap 改写 Cookie）、收到 401 或账号标识不符时立即作废。
const AUTH_CACHE_MS = 30000;
// 命中后最多每 10 分钟重写一次条目，把它移到 keys() 末尾形成近似 LRU，又不至于每次命中都写盘。
const TOUCH_INTERVAL_MS = 10 * 60 * 1000;
// 裁剪只在有新写入后执行，且至多 30 秒一次。
const TRIM_INTERVAL_MS = 30000;
// 各条目字节数持久化在同一缓存的保留键里；SW 重启后只需对索引里没有的条目逐个 match。
const INDEX_URL = new URL('/__shiyin-media-cache-index__', self.location.origin).href;
const inflight = new Map();
let authPending = null;
let authEpoch = 0;
let authCache = null;
let accountMutation = null;
let trimPending = null;
let lastTrim = 0;
let staticTrimPending = null;
let lastStaticTrim = 0;
const touching = new Set();
// 本 SW 生命周期内已知的条目字节数（url -> bytes），裁剪时与 cache.keys() 对账。
const knownBytes = new Map();
// knownBytes 有尚未写入持久化索引的变化。
let indexDirty = false;
// CacheStorage 是可选加速层，磁盘忙或数据库锁不能阻塞页面脚本和首屏媒体。
const CACHE_READ_BUDGET_MS = 250;
let cacheUnavailableUntil = 0;
async function readCachedResponse(name, key) {
    if (Date.now() < cacheUnavailableUntil) return {cache:null, cached:null};
    let timer;
    try {
        return await Promise.race([
            (async () => {
                const cache = await caches.open(name);
                return {cache, cached:await cache.match(key)};
            })(),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error('CacheStorage read timeout')), CACHE_READ_BUDGET_MS);
            }),
        ]);
    } catch (_) {
        // 同一轮媒体不反复等待同一个故障缓存；不清空用户已有数据。
        cacheUnavailableUntil = Date.now() + 30000;
        return {cache:null, cached:null};
    } finally {
        clearTimeout(timer);
    }
}
function isCacheableRequest(request) {
    const url = new URL(request.url);
    return request.method === 'GET' && url.origin === self.location.origin
        && (!request.destination || request.destination === 'image')
        && (['/api/media-preview', '/api/image-jpeg', '/api/download-output'].includes(url.pathname)
            || url.pathname.startsWith('/assets/') || url.pathname.startsWith('/output/')
            || url.pathname.startsWith('/shared-media/'));
}
function hasContentRevision(url) {
    return ['rev', 'v', 'hash', 'version'].some(key => Boolean(url.searchParams.get(key)));
}
function isVersionedStaticAssetRequest(request) {
    const url = new URL(request.url);
    return request.method === 'GET' && url.origin === self.location.origin
        && url.pathname.startsWith('/static/') && !url.pathname.startsWith('/static/assets/')
        && ['script', 'style', 'font', 'image'].includes(request.destination) && hasContentRevision(url);
}
async function trimStaticCache(cache) {
    // keys() 按写入顺序返回：同一路径靠后的是较新的版本。
    const keys = await cache.keys();
    const byPath = new Map();
    for (const key of keys) {
        const path = new URL(key.url).pathname;
        if (!byPath.has(path)) byPath.set(path, []);
        byPath.get(path).push(key);
    }
    const stale = new Set();
    for (const group of byPath.values()) {
        for (const key of group.slice(0, Math.max(0, group.length - STATIC_VERSIONS_PER_PATH))) stale.add(key.url);
    }
    const remaining = keys.filter(key => !stale.has(key.url));
    for (const key of remaining.slice(0, Math.max(0, remaining.length - MAX_STATIC_ENTRIES))) stale.add(key.url);
    for (const key of keys) {
        if (stale.has(key.url)) await cache.delete(key);
    }
    return stale.size;
}
function scheduleStaticTrim(cache, event) {
    if (staticTrimPending || Date.now() - lastStaticTrim < TRIM_INTERVAL_MS) return;
    lastStaticTrim = Date.now();
    staticTrimPending = trimStaticCache(cache).catch(() => {}).finally(() => { staticTrimPending = null; });
    event.waitUntil(staticTrimPending);
}
async function handleStaticAssetRequest(request, event) {
    const {cache, cached} = await readCachedResponse(STATIC_CACHE_NAME, request);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok && cache) {
        event.waitUntil(cache.put(request, response.clone()).then(() => scheduleStaticTrim(cache, event)).catch(() => {}));
    }
    return response;
}
function resetAuthCache() {
    // 递增 epoch：进行中的鉴权和媒体请求按旧身份得到的结果全部作废。
    ++authEpoch;
    authPending = null;
    authCache = null;
}
async function authenticatedScope() {
    // 合并进行中的鉴权，并在 AUTH_CACHE_MS 内复用成功结果；未登录结果不缓存。
    if (accountMutation) await accountMutation.catch(() => {});
    const epoch = authEpoch;
    if (authCache && authCache.epoch === epoch && Date.now() - authCache.at < AUTH_CACHE_MS) return authCache.scope;
    if (!authPending) {
        const pending = fetch('/api/auth/status', {cache:'no-store', credentials:'same-origin'})
            .then(response => response.ok ? response.headers.get('X-Media-Account') || '' : '')
            .catch(() => '').then(scope => {
                if (scope && epoch === authEpoch) authCache = {scope, epoch, at:Date.now()};
                return scope;
            }).finally(() => { if (authPending === pending) authPending = null; });
        authPending = pending;
    }
    const scope = await authPending;
    return epoch === authEpoch ? scope : authenticatedScope();
}
function handleAccountMutation(request) {
    resetAuthCache();
    const pending = fetch(request).finally(() => {
        resetAuthCache();
        if (accountMutation === pending) accountMutation = null;
    });
    accountMutation = pending;
    return pending;
}
function scopedKey(request, scope) {
    const url = new URL(request.url);
    url.searchParams.set('__media_session', scope);
    return new Request(url.href);
}
async function readSavedIndex(cache) {
    try {
        const response = await cache.match(INDEX_URL);
        const saved = response ? await response.json() : null;
        return saved && typeof saved === 'object' ? saved : {};
    } catch (_) {
        return {};
    }
}
async function trimCache(cache) {
    // keys() 只取请求元数据；字节数优先用本次运行记录，其次用持久化索引，都没有才 match。
    const keys = (await cache.keys()).filter(key => key.url !== INDEX_URL);
    let saved = null;
    let total = 0;
    let changed = indexDirty;
    const entries = [];
    for (const key of keys) {
        let bytes = knownBytes.get(key.url);
        if (bytes === undefined) {
            saved = saved || await readSavedIndex(cache);
            bytes = Number(saved[key.url]);
            if (!Number.isFinite(bytes) || bytes < 0) {
                const response = await cache.match(key);
                bytes = Number(response?.headers.get('X-Cache-Bytes') || 0);
            }
            knownBytes.set(key.url, bytes);
            changed = true;
        }
        total += bytes;
        entries.push({key, bytes});
    }
    const present = new Set(keys.map(key => key.url));
    for (const url of [...knownBytes.keys()]) {
        if (!present.has(url)) { knownBytes.delete(url); changed = true; }
    }
    // keys() 按写入顺序返回，命中时重写的条目排在后面；从最前面（最久未用）开始淘汰。
    let index = 0;
    while (index < entries.length && (entries.length - index > MAX_ENTRIES || total > MAX_BYTES)) {
        const oldest = entries[index++];
        await cache.delete(oldest.key);
        knownBytes.delete(oldest.key.url);
        total -= oldest.bytes;
        changed = true;
    }
    if (changed) {
        // 先清标记再写：写入期间新增的条目会重新置脏，留给下一次裁剪。
        indexDirty = false;
        try {
            await cache.put(new Request(INDEX_URL), new Response(JSON.stringify(Object.fromEntries(knownBytes)), {
                headers:{'Content-Type':'application/json'},
            }));
        } catch (error) {
            indexDirty = true;
            throw error;
        }
    }
}
function scheduleTrimCache(cache, event) {
    if (trimPending || Date.now() - lastTrim < TRIM_INTERVAL_MS) return;
    lastTrim = Date.now();
    trimPending = trimCache(cache).catch(() => {}).finally(() => { trimPending = null; });
    event.waitUntil(trimPending);
}
async function cacheResponse(cache, key, response, scope) {
    if (!response.ok || response.status === 206 || response.headers.get('X-Media-Account') !== scope
        || !String(response.headers.get('content-type') || '').startsWith('image/')) return false;
    const declared = Number(response.headers.get('content-length') || 0);
    // 未知大小的上游响应不读入内存；有界本地预览才进入持久缓存。
    if (!declared || declared > MAX_ITEM_BYTES) return false;
    const body = await response.clone().blob();
    if (body.size > MAX_ITEM_BYTES) return false;
    const headers = new Headers(response.headers);
    headers.delete('Vary'); // key 已包含已认证会话，不依赖 JS 无法读取的 Cookie。
    headers.set('X-Cache-Bytes', String(body.size));
    headers.set('X-Cache-Time', String(Date.now()));
    await cache.put(key, new Response(body, {status:response.status, headers}));
    knownBytes.set(key.url, body.size);
    indexDirty = true;
    return true;
}
function touchCachedResponse(cache, key, cached, event) {
    const touched = Number(cached.headers.get('X-Cache-Touch') || cached.headers.get('X-Cache-Time') || 0);
    if (Date.now() - touched < TOUCH_INTERVAL_MS || touching.has(key.url)) return;
    touching.add(key.url);
    // 先同步克隆，原响应体留给页面；重写时保留 X-Cache-Time，不改变无版本条目的新鲜度判断。
    const copy = cached.clone();
    event.waitUntil((async () => {
        const body = await copy.blob();
        const headers = new Headers(copy.headers);
        headers.set('X-Cache-Touch', String(Date.now()));
        await cache.put(key, new Response(body, {status:copy.status, headers}));
        knownBytes.set(key.url, body.size);
    })().catch(() => {}).finally(() => touching.delete(key.url)));
}
async function handleImageRequest(request, event, retried = false) {
    const scope = await authenticatedScope();
    const epoch = authEpoch;
    if (!scope) return fetch(new Request(request, {cache:'no-store'}));
    const key = scopedKey(request, scope);
    const {cache, cached} = await readCachedResponse(CACHE_NAME, key);
    if (epoch !== authEpoch) return handleImageRequest(request, event, retried);
    const url = new URL(request.url);
    const age = Date.now() - Number(cached?.headers.get('X-Cache-Time') || 0);
    if (cached && (hasContentRevision(url) || age < 30000)) {
        if (cache) touchCachedResponse(cache, key, cached, event);
        return cached;
    }
    let pending = inflight.get(key.url);
    if (!pending) {
        pending = fetch(new Request(request, {cache:'no-cache'})).then(response => {
            if (response.status === 401) authCache = null;
            // 鉴权和媒体请求之间若发生账号切换，不返回另一账号的数据。
            if (epoch !== authEpoch) return Response.error();
            if (response.ok && response.headers.get('X-Media-Account') !== scope) {
                // 复用的鉴权结果已过时（Cookie 在本 SW 之外被改写）：作废后由调用方重新鉴权一次。
                if (authCache?.scope === scope) authCache = null;
                return null;
            }
            if (cache) event.waitUntil(cacheResponse(cache, key, response, scope).then(added => {
                if (added) scheduleTrimCache(cache, event);
            }).catch(() => {}));
            return response;
        }).finally(() => inflight.delete(key.url));
        inflight.set(key.url, pending);
    }
    const response = await pending;
    if (!response) return retried ? Response.error() : handleImageRequest(request, event, true);
    return response.clone();
}
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil((async () => {
    const keys = await caches.keys();
    // 旧缓存没有账号边界，禁止复用。
    await Promise.all(keys.filter(key => key !== CACHE_NAME && key !== STATIC_CACHE_NAME
        && (key.startsWith('shiyin-generated-image') || key.startsWith('shiyin-media-') || key.startsWith(STATIC_CACHE_PREFIX)))
        .map(key => caches.delete(key)));
    if (self.indexedDB) self.indexedDB.deleteDatabase('shiyin-generated-image-cache');
    // 升级后的首次激活顺带清掉旧版本留下的静态资源条目。
    try { await trimStaticCache(await caches.open(STATIC_CACHE_NAME)); } catch (_) {}
    await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
    const url = new URL(event.request.url);
    // 主文档导航可能伴随 Cookie 改写（桌面 bootstrap、登录后跳转），新页面必须重新鉴权。
    // 只丢弃复用结果、不递增 epoch，避免旧页面进行中的媒体请求被无谓作废。
    if (event.request.mode === 'navigate' && event.request.destination === 'document') authCache = null;
    if (url.origin === self.location.origin && event.request.method === 'POST'
        && ['/api/account/login','/api/account/logout','/api/account/register'].includes(url.pathname)) event.respondWith(handleAccountMutation(event.request));
    else if (isVersionedStaticAssetRequest(event.request)) event.respondWith(handleStaticAssetRequest(event.request, event));
    else if (isCacheableRequest(event.request)) event.respondWith(handleImageRequest(event.request, event));
});
self.addEventListener('message', event => {
    if (event.data?.type === 'activate-media-cache-worker') event.waitUntil(self.skipWaiting());
    if (event.data?.type === 'clear-generated-image-cache') {
        resetAuthCache();
        knownBytes.clear();
        event.waitUntil(caches.delete(CACHE_NAME));
    }
    if (event.data?.type === 'invalidate-generated-image-cache') event.waitUntil((async () => {
        const urls = (event.data.urls || []).map(url => new URL(url, self.location.origin).href);
        const cache = await caches.open(CACHE_NAME);
        for (const key of await cache.keys()) {
            const url = new URL(key.url);
            url.searchParams.delete('__media_session');
            const original = url.searchParams.get('url');
            if (urls.includes(url.href) || (original && urls.includes(new URL(original, self.location.origin).href))) {
                await cache.delete(key);
                knownBytes.delete(key.url);
            }
        }
    })());
});
