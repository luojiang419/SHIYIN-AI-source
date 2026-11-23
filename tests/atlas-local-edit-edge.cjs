// 用真实局部编辑脚本验证旧候选边缘修复入口，不提交生图或应用。
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    let edgeCalls = 0, generationCalls = 0, refined = null;
    const original = { id: '112233aabbcc', slot_id: 'SLOT_01', status: 'succeeded', target: 'pants', manual: false,
      stale: true, stale_reason: '标定范围已变化', preview_url: '/before.svg', draft: { prompt: '裤子改成白色' }, created_at: 1 };
    await page.route('http://atlas.test/**', async route => {
      const req = route.request(), url = new URL(req.url()), json = value => route.fulfill({ json: value });
      if (url.pathname === '/local-edit.js' || url.pathname === '/local-edit.css') return route.fulfill({ path: path.join(root, 'static/atlas', url.pathname.slice(1)) });
      if (url.pathname.endsWith('.svg')) return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>' });
      if (url.pathname.endsWith('/refine-edge')) {
        edgeCalls++;
        refined = { ...original, id: '223344aabbcc', status: 'queued', edge_policy: 'auto-coverage-v2', preview_url: '/after.svg', created_at: 2 };
        return json(refined);
      }
      if (url.pathname.endsWith('/candidates/223344aabbcc')) { refined.status = 'succeeded'; return json(refined); }
      if (url.pathname.endsWith('/candidates') && req.method() === 'POST') { generationCalls++; return json({}); }
      if (url.pathname.endsWith('/local')) return json({ revision: 0, active: {}, candidates: [refined, original].filter(Boolean), drafts: {}, masks: {}, output_url: '/before.svg' });
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/local-edit.css"><div id="canvasArea"><div id="artboard"><img></div></div><aside class="inspector"><div class="inspect-body"></div></aside><script>window.atlasLocalHost={getDocument:()=>({document_id:'aabbcc112233',base_url:'/before.svg'}),selectedSlotId:()=> 'SLOT_01',notify:()=>{}};</script><script src="/local-edit.js"></script>` });
    });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://atlas.test/');
    await page.evaluate(() => window.atlasLocalEditor.showOutput({ local_document_id: 'aabbcc112233', local_candidate_id: '112233aabbcc' }));
    await page.locator('#atlasLocalCompare [data-refine]').click();
    await page.waitForFunction(() => document.querySelector('#atlasLocalCompare [data-candidate]').getAttribute('src') === '/after.svg');
    assert.equal(await page.locator('#atlasLocalCompare [data-refine]').isVisible(), false);
    assert.equal(await page.locator('#atlasLocalCompare [data-apply]').isDisabled(), true);
    assert.match(await page.locator('[data-result-status]').innerText(), /已过期/);
    assert.equal(await page.locator('.local-result-history button').count(), 2);
    assert.equal(edgeCalls, 1);
    assert.equal(generationCalls, 0);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ status: 'passed', edgeCalls, generationCalls, staleApplyBlocked: true, oldCandidatePreserved: true, pageErrors: errors }));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
