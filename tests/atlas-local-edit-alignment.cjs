// 真实前端脚本：失败预览、主动校正、保留旧版、错误恢复与明确应用。
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    let correctionCalls = 0, generationCalls = 0, applyCalls = 0, fixed = null, reject = true, active = {};
    const original = { id: '112233aabbcc', slot_id: 'SLOT_01', status: 'failed', target: 'region', manual: false,
      failure_stage: 'alignment', can_realign: true, preview_url: '/before.svg',
      error: '偏移6.8px，已保留结果', draft: { prompt: '脸上戴着墨镜' }, created_at: 1 };
    await page.route('http://atlas.test/**', async route => {
      const req = route.request(), url = new URL(req.url()), json = value => route.fulfill({ json: value });
      if (['/local-edit.js', '/local-edit.css', '/queue.js'].includes(url.pathname)) {
        return route.fulfill({ path: path.join(root, 'static/atlas', url.pathname.slice(1)) });
      }
      if (url.pathname.endsWith('.svg')) return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>' });
      if (url.pathname === '/api/atlas/jobs') return json([]);
      if (url.pathname === '/api/atlas/versions') return json({ hidden: [], can_undo: false, undo_count: 0 });
      if (url.pathname.endsWith('/realign')) {
        correctionCalls++;
        if (reject) return route.fulfill({ status: 409, json: { detail: '背景特征不足，原候选保留' } });
        fixed = { ...original, id: '223344aabbcc', status: 'queued', can_realign: false, preview_url: '/after.svg',
          position_correction: { preserved_edge_pixels: 882 }, failure_stage: undefined, error: undefined, created_at: 2 };
        return json(fixed);
      }
      if (url.pathname.endsWith('/candidates/223344aabbcc')) { fixed.status = 'succeeded'; return json(fixed); }
      if (url.pathname.endsWith('/candidates') && req.method() === 'POST') { generationCalls++; return json({}); }
      const state = () => ({ revision: applyCalls, active, candidates: [fixed, original].filter(Boolean), drafts: {}, masks: {}, output_url: '/before.svg' });
      if (url.pathname.endsWith('/apply')) { applyCalls++; active = { SLOT_01: req.postDataJSON().candidate_id }; return json(state()); }
      if (url.pathname.endsWith('/local')) return json(state());
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/local-edit.css"><div id="canvasArea"><div id="artboard"><img></div></div><aside class="inspector"><div class="inspect-body"></div></aside><script>window.atlasLocalHost={getDocument:()=>({document_id:'aabbcc112233',base_url:'/before.svg'}),selectedSlotId:()=> 'SLOT_01',saveDocument:async()=>{},notify:()=>{}};</script><script src="/queue.js"></script><script src="/local-edit.js"></script>` });
    });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://atlas.test/');
    const open = () => page.evaluate(() => window.atlasLocalEditor.showOutput({ local_document_id: 'aabbcc112233', local_candidate_id: '112233aabbcc' }));
    await open();
    const apply = page.locator('#atlasLocalCompare [data-apply]');
    assert.equal(await apply.isDisabled(), true);
    assert.match(await page.locator('[data-result-status]').innerText(), /位置校验未通过/);
    assert.equal(await page.locator('[data-download]').getAttribute('href'), '/before.svg');
    await page.locator('[data-realign]').click();
    await page.waitForFunction(() => document.querySelector('[data-result-status]').textContent.includes('背景特征不足'));
    assert.equal(await page.locator('[data-realign]').isEnabled(), true);
    assert.equal(await apply.isDisabled(), true);
    reject = false;
    await page.locator('[data-realign]').click();
    await page.waitForFunction(() => document.querySelector('[data-candidate]').getAttribute('src') === '/after.svg');
    assert.equal(await page.locator('[data-realign]').isVisible(), false);
    assert.equal(await apply.isEnabled(), true);
    assert.match(await page.locator('[data-result-status]').innerText(), /位置已校正.*缺失边缘保留原图/);
    assert.equal(await page.locator('.local-result-history button').count(), 2);
    assert.equal(generationCalls, 0);
    assert.equal(applyCalls, 0);
    await apply.click();
    await page.waitForFunction(() => !document.querySelector('#atlasLocalCompare').open);
    assert.equal(applyCalls, 1);
    assert.deepEqual(active, { SLOT_01: '223344aabbcc' });
    await page.reload();
    await page.evaluate(() => window.atlasLocalEditor.showOutput({ local_document_id: 'aabbcc112233', local_candidate_id: '223344aabbcc' }));
    assert.match(await page.locator('[data-result-status]').innerText(), /已应用/);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ status: 'passed', correctionCalls, generationCalls, applyCalls, failedPreview: true,
      retryRecovery: true, oldCandidatePreserved: true, explicitApplyOnly: true, reloadRecovery: true, pageErrors: errors }));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
