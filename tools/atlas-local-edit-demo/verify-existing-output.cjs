// 用已安装服务中的已有候选验收修复前端；拦截所有 Atlas 写请求，禁止重新生图或应用。
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../..');
const [documentId, candidateId, output] = process.argv.slice(2);
if (!/^[a-f0-9]{12}$/.test(documentId || '') || !/^[a-f0-9]{12}$/.test(candidateId || '') || !output) {
  throw Error('用法：node verify-existing-output.cjs document_id candidate_id output_directory');
}

(async () => {
  const out = path.resolve(output);
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [], mutations = [];
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  try {
    await context.request.get('http://127.0.0.1:3000/api/auth/bootstrap');
    await page.route('**/static/atlas/**', route => {
      const name = new URL(route.request().url()).pathname.split('/').pop();
      return ['local-edit.js', 'local-edit.css', 'queue.js', 'ai.js'].includes(name)
        ? route.fulfill({ path: path.join(root, 'static/atlas', name) }) : route.continue();
    });
    await page.route('**/api/atlas/**', route => {
      if (route.request().method() !== 'GET') {
        mutations.push(route.request().method() + ' ' + new URL(route.request().url()).pathname);
        return route.abort();
      }
      return route.continue();
    });
    await page.addInitScript(id => {
      localStorage.setItem('atlas-ai-document', id);
      localStorage.setItem('atlas-ai-document-tabs-v1', JSON.stringify([{ id, name: '现有结果验收' }]));
      localStorage.removeItem('atlas-ai-job');
    }, documentId);
    await page.goto('http://127.0.0.1:3000/static/atlas/index.html');
    await page.waitForFunction(id => window.atlasLocalHost?.getDocument()?.document_id === id, documentId);
    const row = page.locator(`[data-job-id="local-${documentId}-${candidateId}"]`);
    await row.waitFor({ state: 'attached' });
    await page.locator('#atlasQueueDock').hover();
    await row.click();
    await page.locator('#atlasQueuePreview.show').waitFor();
    assert.match(await page.locator('.atlas-queue-preview-copy b').innerText(), /局部编辑/);
    await page.locator('.atlas-queue-details').click();
    await page.locator('#atlasLocalCompare[open]').waitFor();
    await page.waitForFunction(() => document.querySelector('#atlasLocalCompare [data-candidate]').naturalWidth > 0);
    await page.screenshot({ path: path.join(out, 'existing-result.png') });
    const href = await page.locator('#atlasLocalCompare [data-download]').getAttribute('href');
    assert.ok(href.includes(candidateId + '/preview.png'));
    const downloading = page.waitForEvent('download');
    await page.locator('#atlasLocalCompare [data-download]').click();
    const download = await downloading;
    assert.ok(download.suggestedFilename().endsWith('.png'));
    await download.saveAs(path.join(out, 'downloaded-candidate.png'));
    await page.locator('#atlasLocalCompare header [data-close]').click();
    await page.locator('.flow-step').nth(4).click();
    await page.locator('#atlasLocalCompare[open]').waitFor();
    assert.ok((await page.locator('#atlasLocalCompare [data-candidate]').getAttribute('src')).includes(candidateId));
    await page.reload();
    await row.waitFor({ state: 'attached' });
    await page.locator('.flow-step').nth(4).click();
    await page.locator('#atlasLocalCompare[open]').waitFor();
    assert.deepEqual(mutations, []);
    assert.deepEqual(errors, []);
    const staleApplyBlocked = await page.locator('#atlasLocalCompare [data-apply]').isDisabled();
    if (staleApplyBlocked) assert.match(await page.locator('[data-result-status]').innerText(), /已过期/);
    const result = { status: 'passed', documentId, candidateId, queue: true, queueComparison: true, staleApplyBlocked,
      outputNavigation: true, reloadRecovery: true, pngDownload: true, mutations, paidGenerationCalls: 0, pageErrors: errors };
    fs.writeFileSync(path.join(out, 'browser-existing-result.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
  } catch (error) {
    await page.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {});
    throw error;
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
