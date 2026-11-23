// 真实队列/局部编辑脚本：范围识别→生成进度→候选预览→明确应用→刷新恢复。
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');
(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    let draft = {}, revision = 0, maskStatus = 'running', candidate = null, complete = false, candidateCalls = 0, applyCalls = 0, active = {};
    const state = () => ({ revision: complete ? 1 : 0, active, candidates: candidate ? [candidate] : [], drafts: { SLOT_01: draft }, masks: {}, output_url: '/pixel.svg' });
    await page.route('http://atlas.test/**', async route => {
      const req = route.request(), url = new URL(req.url()), json = value => route.fulfill({ json: value });
      if (['/local-edit.js', '/local-edit.css', '/queue.js'].includes(url.pathname)) return route.fulfill({ path: path.join(root, 'static/atlas', url.pathname.slice(1)) });
      if (url.pathname === '/pixel.svg') return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><path fill="white" d="M0 0h2v2H0z"/></svg>' });
      if (url.pathname === '/api/atlas/jobs') return json([{ job_id: 'ordinary', status: 'succeeded', created_at: 1, groups: [] }]);
      if (url.pathname.endsWith('/drafts/SLOT_01')) { draft = { ...req.postDataJSON(), revision: ++revision }; return json(draft); }
      if (url.pathname.includes('/masks')) return json({ id: 'aabbcc112233', draft_revision: revision, status: maskStatus, target: 'region', bbox: [0, 0, 2, 2], protected_boxes: [], mask_url: '/pixel.svg' });
      if (url.pathname.endsWith('/candidates') && req.method() === 'POST') {
        candidateCalls++;assert.equal(req.postDataJSON().auto_apply,true);
        candidate = { id: '112233aabbcc', slot_id: 'SLOT_01', source_id: 'source', created_at: Date.now() / 1000, status: 'running', draft: { ...draft } };
        return json(candidate);
      }
      if (url.pathname.endsWith('/candidates/112233aabbcc')) {
        if (complete) {Object.assign(candidate, { status: 'succeeded', preview_url: '/pixel.svg',auto_apply:true,activation_state:'displayed' });active={SLOT_01:candidate.id};}
        return json(candidate);
      }
      if (url.pathname.endsWith('/apply')) { applyCalls++; active = { SLOT_01: req.postDataJSON().candidate_id }; return json(state()); }
      if (url.pathname.endsWith('/local')) return json(state());
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/local-edit.css"><style>#canvasArea{position:absolute;inset:20px 20px 20px 200px}#artboard{position:relative;width:400px;height:600px}</style><div id="canvasArea"><div id="artboard"><img src="/pixel.svg"></div></div><aside class="inspector"><div class="inspect-body"></div></aside><script>window.atlasLocalHost={getDocument:()=>({document_id:'aabbcc112233',base_url:'/pixel.svg'}),getSlots:()=>[{id:'01',name:'主模特'}],selectedSlotId:()=> 'SLOT_01',saveDocument:async()=>{},notify:()=>{},generationSettings:async()=>({providerId:'shiying',model:'test-model',resolution:'2K'}),generationOptions:()=>[{id:'shiying',name:'拾影',models:['test-model']}]};</script><script src="/queue.js"></script><script src="/local-edit.js"></script>` });
    });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://atlas.test/');
    await page.evaluate(() => window.atlasLocalEditor.open('SLOT_01', 350, 100));
    await page.locator('#atlasLocalPrompt').fill('裤子改成白色');
    await page.locator('#atlasLocalGenerate').click();
    await page.waitForFunction(() => [...document.querySelectorAll('.atlas-queue-job small')].some(el=>el.textContent.includes('识别修改范围')));
    maskStatus = 'succeeded';
    await page.locator('[data-job-id="local-aabbcc112233-112233aabbcc"]').waitFor({ state: 'attached' });
    await page.waitForFunction(() => [...document.querySelectorAll('.atlas-queue-job small')].some(el=>el.textContent.includes('生成中')));
    complete = true;
    await page.waitForFunction(() => [...document.querySelectorAll('.atlas-queue-job small')].some(el=>el.textContent.includes('已显示')));
    assert.deepEqual(active, { SLOT_01: '112233aabbcc' });
    assert.equal(await page.locator('.atlas-queue-preview.show').count(),0);
    assert.equal(candidateCalls, 1);
    await page.locator('#atlasLocalClose').click();
    await page.locator('#atlasQueueDock').hover();
    await page.locator('.atlas-queue-compare').click();
    await page.locator('#atlasLocalCompare[open]').waitFor();
    assert.equal(await page.locator('#atlasLocalCompare [data-apply]').isVisible(),false);
    assert.equal(applyCalls, 0);
    assert.deepEqual(active, { SLOT_01: '112233aabbcc' });
    await page.reload();
    await page.evaluate(() => window.AtlasGenerationQueue.refresh());
    const row = page.locator('[data-job-id="local-aabbcc112233-112233aabbcc"]');
    await row.waitFor({ state: 'attached' });
    assert.match(await row.textContent(), /已显示/);
    assert.equal(candidateCalls, 1);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ status: 'passed', maskProgress: true, generationProgress: true, noAutomaticDialog: true, automaticDisplay: true, compareOnClick: true, reloadRecovery: true, candidateCalls, applyCalls, pageErrors: errors }));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
