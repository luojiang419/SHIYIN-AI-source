// 位置差异只作提示：正常显示实际生成图、下载、明确应用及刷新。
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    let generationCalls = 0, correctionCalls = 0, applyCalls = 0, active = {};
    const candidate = { id: '112233aabbcc', slot_id: 'SLOT_01', status: 'succeeded', target: 'region', manual: false,
      alignment: { passed: false, max_drift_px: 50 }, alignment_warning: '生成图位置与原图存在差异，请查看实际效果。',
      preview_url: '/generated.svg', draft: { prompt: '脸上戴着墨镜' }, created_at: 1 };
    await page.route('http://atlas.test/**', async route => {
      const req = route.request(), url = new URL(req.url()), json = value => route.fulfill({ json: value });
      if (['/local-edit.js', '/local-edit.css', '/queue.js'].includes(url.pathname)) return route.fulfill({ path: path.join(root, 'static/atlas', url.pathname.slice(1)) });
      if (url.pathname.endsWith('.svg')) return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>' });
      if (url.pathname === '/api/atlas/jobs') return json([]);
      if (url.pathname === '/api/atlas/versions') return json({ hidden: [], can_undo: false, undo_count: 0 });
      if (url.pathname.endsWith('/realign')) { correctionCalls++; return json({}); }
      if (url.pathname.endsWith('/candidates') && req.method() === 'POST') { generationCalls++; return json({}); }
      const state = () => ({ revision: applyCalls, active, candidates: [candidate], drafts: {}, masks: {}, output_url: '/original.svg' });
      if (url.pathname.endsWith('/apply')) { applyCalls++; active = { SLOT_01: req.postDataJSON().candidate_id }; return json(state()); }
      if (url.pathname.endsWith('/local')) return json(state());
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/local-edit.css"><div id="canvasArea"><div id="artboard"><img></div></div><aside class="inspector"><div class="inspect-body"></div></aside><script>window.atlasLocalHost={getDocument:()=>({document_id:'aabbcc112233',base_url:'/original.svg'}),selectedSlotId:()=> 'SLOT_01',saveDocument:async()=>{},notify:()=>{}};</script><script src="/queue.js"></script><script src="/local-edit.js"></script>` });
    });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://atlas.test/');
    const open = () => page.evaluate(() => window.atlasLocalEditor.showOutput({ local_document_id: 'aabbcc112233', local_candidate_id: '112233aabbcc' }));
    await open();
    const apply = page.locator('#atlasLocalCompare [data-apply]');
    assert.equal(await apply.isEnabled(), true);
    assert.match(await page.locator('[data-result-status]').innerText(), /位置与原图存在差异.*正常查看、下载并切换显示/);
    assert.doesNotMatch(await page.locator('[data-result-status]').innerText(), /禁止应用|校验未通过/);
    assert.equal(await page.locator('[data-candidate]').getAttribute('src'), '/generated.svg');
    assert.equal(await page.locator('[data-download]').getAttribute('href'), '/generated.svg');
    assert.equal(await page.locator('[data-realign]').count(), 0);
    assert.equal(await page.locator('.local-result-history button').count(), 1);
    assert.equal(applyCalls, 0);
    await apply.click();
    await page.waitForFunction(() => !document.querySelector('#atlasLocalCompare').open);
    assert.equal(applyCalls, 1);
    assert.deepEqual(active, { SLOT_01: '112233aabbcc' });
    await page.reload();await open();
    assert.match(await page.locator('[data-result-status]').innerText(), /正在显示此版本/);
    assert.equal(generationCalls, 0);assert.equal(correctionCalls, 0);assert.deepEqual(errors, []);
    console.log(JSON.stringify({ status: 'passed', generationCalls, correctionCalls, applyCalls,
      actualGeneratedPreview: true, informationalAlignmentOnly: true, explicitApplyOnly: true, reloadRecovery: true, pageErrors: errors }));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
