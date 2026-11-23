// 执行真实前端脚本和浏览器交互；模型与服务接口使用确定性桩，不调用收费服务。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    const id = 'aabbcc112233', sid = 'SLOT_01';
    let slots = [{ id: '01', name: '墨镜', x: 440, y: 0, w: 1106, h: 996, ai: { protected_boxes: [] } },
      { id: '02', name: '手部', x: 989, y: 1684, w: 458, h: 524, ai: { protected_boxes: [] } }];
    let draft, source = 'source-a', patchRevision = 0, maskCalls = 0, candidateCalls = 0, holdMask = false, submitTimeout = false, uncertainSubmissions = 0;
    const masks = [], candidates = [];
    const bbox = slot => [slot.x, slot.y, slot.w, slot.h];
    const valid = mask => mask.draft_revision === draft?.revision && mask.source_id === source &&
      JSON.stringify(mask.bbox) === JSON.stringify(bbox(slots[0])) &&
      JSON.stringify(mask.protected_boxes) === JSON.stringify(slots[0].ai.protected_boxes) &&
      (draft.source_mode !== 'current' || mask.base_patch_revision === patchRevision);
    const state = () => ({ source_id: source, revision: patchRevision, active: {}, candidates,
      drafts: draft ? { [sid]: draft } : {}, masks: Object.fromEntries(masks.filter(valid).slice(-1).map(m => [sid, m])), output_url: '/pixel.svg' });
    await page.route('http://atlas.test/**', async route => {
      const req = route.request(), url = new URL(req.url()), json = value => route.fulfill({ json: value });
      if (['/local-edit.js', '/local-edit.css', '/queue.js'].includes(url.pathname)) return route.fulfill({ path: path.join(root, 'app/web/atlas', url.pathname.slice(1)) });
      if (url.pathname === '/pixel.svg') return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="2400"><path fill="#5d5148" d="M0 0h1600v2400H0z"/></svg>' });
      if (url.pathname === '/save') { slots = req.postDataJSON(); return json({}); }
      if (url.pathname === '/api/atlas/jobs') return json([]);
      if (url.pathname === '/api/atlas/versions') return json({ hidden: [], can_undo: false, undo_count: 0 });
      if (url.pathname.endsWith('/drafts/' + sid)) {
        const payload = req.postDataJSON();
        assert.equal(payload.expected_revision, draft?.revision || 0);
        draft = { ...payload, revision: (draft?.revision || 0) + 1 };
        return json(draft);
      }
      if (url.pathname.endsWith('/masks') && req.method() === 'POST') {
        const mask = { id: (++maskCalls).toString(16).padStart(12, '0'), slot_id: sid, source_id: source,
          draft_revision: draft.revision, status: 'succeeded', target: 'region', manual: false,
          bbox: bbox(slots[0]), protected_boxes: structuredClone(slots[0].ai.protected_boxes),
          base_patch_revision: patchRevision, mask_url: '/pixel.svg' };
        masks.push(mask); return json({ ...mask, status: holdMask ? 'running' : 'succeeded' });
      }
      if (url.pathname.includes('/masks/')) {
        const mask = masks.find(m => url.pathname.endsWith(m.id));
        assert.ok(mask); return json({ ...mask, status: holdMask ? 'running' : 'succeeded' });
      }
      if (url.pathname.endsWith('/candidates') && req.method() === 'POST') {
        const mask = masks.find(m => m.id === req.postDataJSON().mask_id);
        assert.ok(valid(mask), '不应把过期蒙版提交给生图接口');
        if (submitTimeout) { uncertainSubmissions++; return route.fulfill({ status:408, json:{detail:'提交响应超时'} }); }
        candidateCalls++;
        const candidate = { ...mask, id: (1000 + candidateCalls).toString(16).padStart(12, '0'),
          created_at: Date.now() / 1000, draft: { ...draft }, preview_url: '/pixel.svg' };
        candidates.push(candidate); return json(candidate);
      }
      if (url.pathname.includes('/candidates/')) return json(candidates.find(c => url.pathname.endsWith(c.id)));
      if (url.pathname.endsWith('/local')) return json(state());
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/local-edit.css">
        <style>#canvasArea{position:absolute;inset:20px 20px 20px 200px}#artboard{position:relative;width:400px;height:600px}#artboard>img{width:100%}</style>
        <div id="canvasArea"><div id="artboard"><img src="/pixel.svg"></div></div><aside class="inspector"><div class="inspect-body"></div></aside>
        <script>window.liveSlots=${JSON.stringify(slots)};window.liveSource=${JSON.stringify(source)};
        window.atlasLocalHost={getDocument:()=>({document_id:'${id}',base_url:'/pixel.svg',source_image_id:liveSource}),getSlots:()=>liveSlots,
        selectedSlotId:()=> '${sid}',saveDocument:async()=>{await fetch('/save',{method:'POST',body:JSON.stringify(liveSlots)});},notify:()=>{},
        generationSettings:async()=>({providerId:'shiying',model:'test-model',resolution:'2K'}),generationOptions:()=>[{id:'shiying',name:'拾影',models:['test-model']}]};</script>
        <script src="/queue.js"></script><script src="/local-edit.js"></script>` });
    });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.goto('http://atlas.test/');
    const open = async () => {
      await page.waitForFunction(() => window.atlasLocalEditor.getState()?.source_id);
      await page.evaluate(() => window.atlasLocalEditor.open('SLOT_01', 350, 100));
    };
    const generate = async () => {
      const previous = candidateCalls;
      await page.locator('#atlasLocalGenerate').click();
      await page.waitForFunction(() => !document.querySelector('#atlasLocalGenerate').disabled);
      assert.equal(candidateCalls, previous + 1);
    };
    await open(); await page.locator('#atlasLocalPrompt').fill('戴着墨镜');
    await generate(); assert.equal(maskCalls, 1);
    await generate(); assert.equal(maskCalls, 1, '未变化的蒙版应复用');
    const revision = draft.revision;
    await page.evaluate(() => { liveSlots[0].x = 364; });
    await generate(); assert.equal(maskCalls, 2); assert.equal(draft.revision, revision);
    await page.evaluate(() => { liveSlots[0].w = 1000; });
    await generate(); assert.equal(maskCalls, 3);
    await page.evaluate(() => { liveSlots[0].ai.protected_boxes = [[400, 20, 20, 20]]; });
    await generate(); assert.equal(maskCalls, 4);
    // 其他标定框变化不应破坏本区的有效蒙版。
    await page.evaluate(() => { liveSlots[1].x += 10; });
    await generate(); assert.equal(maskCalls, 4);
    await page.locator('#atlasLocalParams').click();
    await page.locator('#atlasLocalSource').selectOption('current');
    await generate(); assert.equal(maskCalls, 5);
    patchRevision++;
    await generate(); assert.equal(maskCalls, 6, '继续细化需要随当前画面版本失效');
    await page.locator('#atlasLocalSource').selectOption('original');
    await generate(); assert.equal(maskCalls, 7);
    patchRevision++;
    await generate(); assert.equal(maskCalls, 7, '原图模式不因别处补丁变化失效');
    source = 'source-b'; await page.evaluate(() => { liveSource = 'source-b'; });
    await generate(); assert.equal(maskCalls, 8);
    // 蒙版异步生成期间改框，前端应在提交收费生图之前停止。
    await page.locator('#atlasLocalPrompt').fill('戴着经典墨镜'); holdMask = true;
    const before = candidateCalls;
    await page.locator('#atlasLocalGenerate').click();
    await page.waitForResponse(r => r.url().endsWith('/masks/000000000009'));
    await page.evaluate(() => { liveSlots[0].x += 10; }); holdMask = false;
    await page.waitForFunction(() => !document.querySelector('#atlasLocalGenerate').disabled);
    assert.equal(candidateCalls, before);
    assert.match(await page.locator('#atlasLocalNotice').textContent(), /标定.*尚未提交生图/);
    assert.match(await page.locator('[data-job-id="local-'+id+'-prepare-'+sid+'"] small').textContent(), /尚未提交生图/);
    // 刷新后恢复有效手绘蒙版，改框时要求明确重新预览，避免静默扩大手绘范围。
    await page.locator('#atlasLocalPreviewMask').click();
    await page.locator('#atlasLocalMask').waitFor(); assert.equal(maskCalls, 10);
    masks.at(-1).manual = true;
    await page.reload(); await open();
    await generate(); assert.equal(maskCalls, 10);
    await page.evaluate(() => { liveSlots[0].x += 10; });
    const beforeManual = candidateCalls;
    await page.locator('#atlasLocalGenerate').click();
    await page.waitForFunction(() => !document.querySelector('#atlasLocalGenerate').disabled);
    assert.equal(candidateCalls, beforeManual); assert.equal(maskCalls, 10);
    assert.match(await page.locator('#atlasLocalNotice').textContent(), /手绘蒙版已失效/);
    await page.locator('#atlasLocalParams').click();
    await page.locator('#atlasLocalPreviewMask').click();
    await page.locator('#atlasLocalMask').waitFor(); assert.equal(maskCalls, 11);
    await generate(); assert.equal(maskCalls, 11);
    submitTimeout = true;
    await page.locator('#atlasLocalGenerate').click();
    await page.waitForFunction(() => !document.querySelector('#atlasLocalGenerate').disabled);
    assert.equal(uncertainSubmissions,1);
    assert.match(await page.locator('[data-job-id="local-'+id+'-prepare-'+sid+'"] small').textContent(), /提交状态待确认/);
    assert.doesNotMatch(await page.locator('[data-job-id="local-'+id+'-prepare-'+sid+'"] small').textContent(), /尚未提交生图/);
    // 同一套队列 UI 分别展示接口异常与已返回图片的漂移校验失败。
    await page.locator('#atlasLocalClose').click();
    await page.evaluate(() => window.AtlasGenerationQueue.setLocal([
      { job_id:'provider',local_edit:true,status:'failed',failure_stage:'provider',title:'戴着墨镜',created_at:2,error:'HTTP 429：请求限流或额度受限' },
      { job_id:'alignment',local_edit:true,status:'failed',failure_stage:'alignment',title:'戴着墨镜',created_at:1,error:'候选视野或位置漂移' }
    ]));
    await page.evaluate(() => window.AtlasGenerationQueue.show('alignment'));
    assert.match(await page.locator('.atlas-queue-preview-copy small').textContent(), /图片已返回，可查看结果/);
    await page.evaluate(() => window.AtlasGenerationQueue.show('provider'));
    assert.match(await page.locator('.atlas-queue-preview-copy small').textContent(), /图片接口失败.*HTTP 429/);
    const artifacts = path.join(root, '.codex-artifacts/atlas-local-edit-demo/mask-invalidation-20261017');
    fs.mkdirSync(artifacts, { recursive: true });
    await page.screenshot({ path: path.join(artifacts, 'failure-stages.png') });
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ status:'passed', maskCalls, candidateCalls, uncertainSubmissions, cases:['move','resize','protected-box','other-region','current-source','original-source','source-image','inflight-geometry','manual-reload','manual-review','failure-stages','uncertain-submission'], pageErrors:errors }));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
