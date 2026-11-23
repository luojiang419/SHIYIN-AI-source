// 运行真实局部编辑脚本，覆盖定位失败后的重试/人工恢复；接口桩不调用外部模型。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const root = path.resolve(__dirname, '..');

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 850 } });
    let draft, revision = 0, target = 'auto', maskStatus = 'failed', maskCalls = 0, candidateCalls = 0;
    const mask = () => ({ id: 'aabbcc112233', slot_id: 'SLOT_01', draft_revision: revision,
      status: maskStatus, target, bbox: [0, 0, 2, 2], protected_boxes: [], mask_url: '/pixel.svg',
      error_code: 'locator_invalid', error: '自动定位失败：服装定位点落在目标框外。尚未提交生图。' });
    await page.route('http://atlas.test/**', async route => {
      const req = route.request(), url = new URL(req.url());
      const json = value => route.fulfill({ json: value });
      if (url.pathname === '/local-edit.js' || url.pathname === '/local-edit.css') {
        return route.fulfill({ path: path.join(root, 'app/web/atlas', url.pathname.slice(1)) });
      }
      if (url.pathname === '/pixel.svg') return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><path fill="white" d="M0 0h2v2H0z"/></svg>' });
      if (url.pathname.endsWith('/drafts/SLOT_01')) {
        draft = req.postDataJSON(); revision++; target = draft.target;
        return json({ ...draft, revision });
      }
      if (url.pathname.endsWith('/masks') && req.method() === 'POST') { maskCalls++; return json(mask()); }
      if (url.pathname.endsWith('/masks/aabbcc112233')) return json(mask());
      if (url.pathname.endsWith('/candidates')) { candidateCalls++; return json({}); }
      if (url.pathname.endsWith('/local')) return json({ active: {}, candidates: [], drafts: {}, masks: {}, output_url: '/pixel.svg' });
      return route.fulfill({ contentType: 'text/html', body: `<!doctype html><meta charset="utf-8">
        <link rel="stylesheet" href="/local-edit.css"><style>#canvasArea{position:absolute;inset:20px 20px 20px 200px}#artboard{position:relative;width:400px;height:600px}</style>
        <div id="canvasArea"><div id="artboard"><img src="/pixel.svg"></div></div><aside class="inspector"><div class="inspect-body"></div></aside>
        <script>window.atlasLocalHost={getDocument:()=>({document_id:'aabbcc112233'}),getSlots:()=>[{id:'01',name:'主模特'}],selectedSlotId:()=> 'SLOT_01',saveDocument:async()=>{},notify:()=>{},generationSettings:async()=>({providerId:'shiying',model:'test-model',resolution:'2K'}),generationOptions:()=>[{id:'shiying',name:'拾影',models:['test-model']}]};</script><script src="/local-edit.js"></script>` });
    });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://atlas.test/');
    await page.evaluate(() => window.atlasLocalEditor.open('SLOT_01', 350, 100));
    await page.locator('#atlasLocalPrompt').fill('裤子改成白色');
    await page.locator('#atlasLocalGenerate').click();
    await page.locator('#atlasLocalMaskRecovery').waitFor({ state: 'visible' });
    assert.equal(candidateCalls, 0);
    assert.equal(await page.locator('#atlasLocalGenerate').isEnabled(), true);
    // 显式重试只重新识别并预览，不提交图片生成。
    maskStatus = 'succeeded';
    await page.locator('#atlasLocalRetryMask').click();
    await page.locator('#atlasLocalMask').waitFor();
    assert.equal(await page.locator('#atlasLocalMaskRecovery').isVisible(), false);
    assert.equal(candidateCalls, 0);
    // 再次失败后切到标定范围，保留输入并展示蒙版工具。
    await page.locator('#atlasLocalPrompt').fill('裤子改成白色，保留纹理');
    maskStatus = 'failed';
    await page.locator('#atlasLocalGenerate').click();
    await page.locator('#atlasLocalMaskRecovery').waitFor({ state: 'visible' });
    maskStatus = 'succeeded';
    await page.locator('#atlasLocalManualMask').click();
    await page.locator('#atlasLocalMask').waitFor();
    assert.equal(await page.locator('#atlasLocalTarget').inputValue(), 'region');
    assert.equal(await page.locator('#atlasLocalPrompt').inputValue(), '裤子改成白色，保留纹理');
    assert.equal(await page.locator('#atlasLocalPaintRemove').isVisible(), true);
    assert.equal(candidateCalls, 0);
    assert.equal(maskCalls, 4);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ status: 'passed', recovery: ['retry-preview', 'manual-preview'], maskCalls, candidateCalls, pageErrors: errors }));
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
