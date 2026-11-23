const fs = require('fs');
const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const { chromium } = require('playwright');

const root = process.cwd();
const outputDir = path.join(root, '.codex-tmp', 'startup-onboarding-ui');
fs.mkdirSync(outputDir, { recursive: true });

const candidate = {
  provider_name: '时颖',
  base_url: 'https://xsy-proxy.shiyingai.com',
  key_preview: '••••••••ce8d',
  model: 'gpt-5.6-terra',
  request_protocol: 'responses',
  protocol_label: 'Responses API',
  responses_endpoint: '/v1/responses',
};

const providers = [
  { id: 'shiying', name: 'shiying', base_url: 'https://api.tiantoken.com', protocol: 'openai', enabled: true, has_key: false, image_models: ['gemini-3-pro-image-preview'], chat_models: [], video_models: [], model_protocols: {} },
  { id: 'ecommerce-vision', name: 'AI助手', base_url: 'http://127.0.0.1:8000/v1', protocol: 'openai', request_protocol: 'chat_completions', enabled: true, has_key: false, image_models: [], chat_models: ['qwen3.5-9b-vlm'], video_models: [], model_protocols: {} },
];

function json(response, value, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

function staticFile(requestPath, response) {
  const relative = requestPath === '/' ? 'static/index.html' : requestPath.replace(/^\//, '');
  const filePath = path.resolve(root, relative);
  if (!filePath.startsWith(path.resolve(root)) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return false;
  const extension = path.extname(filePath).toLowerCase();
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };
  response.writeHead(200, { 'Content-Type': types[extension] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(response);
  return true;
}

const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (url.pathname === '/api/account/me') return json(response, { account: { account_id: 'admin', account: 'admin', role: 'admin', is_admin: true } });
  if (url.pathname === '/api/providers' && request.method === 'GET') return json(response, { providers });
  if (url.pathname === '/api/providers' && request.method === 'PUT') return json(response, { providers: providers.map(item => item.id === 'shiying' ? { ...item, has_key: true } : item) });
  if (url.pathname === '/api/onboarding/ai-assistant') return json(response, { status: 'detected', candidate });
  if (url.pathname === '/api/onboarding/ai-assistant/validate-ccswitch') return json(response, { status: 'detected', candidate, validation: {ok:true, message:'最小请求验证通过。'} });
  if (url.pathname === '/api/onboarding/ai-assistant/import-ccswitch') return json(response, { status: 'imported', imported: true, candidate });
  if (url.pathname === '/api/onboarding/save-mode' && request.method === 'GET') return json(response, { status: 'pending', mode: 'manual', directory: '' });
  if (url.pathname === '/api/onboarding/save-mode' && request.method === 'POST') return json(response, { status: 'configured', mode: 'manual', directory: '' });
  if (url.pathname === '/api/app-settings/select-quick-save-directory') return json(response, { selected: true, path: 'D:\\SHIYIN-Saves' });
  if (url.pathname === '/api/app-info') return json(response, { version: '2.0.2', sources: {} });
  if (url.pathname === '/api/check-update') return json(response, { reachable: false, current: '2.0.2' });
  if (url.pathname.startsWith('/api/')) return json(response, {});
  if (!staticFile(url.pathname, response)) {
    response.writeHead(404);
    response.end('Not found');
  }
});

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const browser = await chromium.launch({ headless: true });
  try {
    const desktop = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' });
    await desktop.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    const modal = desktop.locator('#shiying-api-key-modal');
    await modal.waitFor({ state: 'visible', timeout: 10000 });
    await desktop.locator('#studio-boot-screen').waitFor({ state: 'hidden', timeout: 3000 });
    await desktop.waitForTimeout(300);
    const panelBox = await desktop.locator('.startup-onboarding-panel').boundingBox();
    if (!panelBox || panelBox.x < 0 || panelBox.y < 0 || panelBox.x + panelBox.width > 1280 || panelBox.y + panelBox.height > 800) {
      throw new Error('desktop onboarding panel exceeds viewport');
    }
    await desktop.screenshot({ path: path.join(outputDir, 'desktop-step-1.png') });
    await desktop.locator('#shiyingApiKeyInput').fill('demo-image-key');
    await desktop.locator('#shiyingApiKeySaveBtn').click();
    await desktop.locator('#startupAssistantPage.active').waitFor({ state: 'visible', timeout: 3000 });
    await desktop.waitForTimeout(550);
    await desktop.screenshot({ path: path.join(outputDir, 'desktop-step-2.png') });
    await desktop.locator('#startupAssistantConfirmBtn').click();
    await desktop.locator('#startupSavePage.active').waitFor({ state: 'visible', timeout: 3000 });
    await desktop.waitForTimeout(500);
    await desktop.screenshot({ path: path.join(outputDir, 'desktop-step-3.png') });
    await desktop.locator('#startupSilentSaveOption').click();
    await desktop.waitForTimeout(180);
    if (!(await desktop.locator('#startupSaveExplanation').innerText()).includes('直接静默保存')) throw new Error('silent save explanation was not updated');
    await desktop.screenshot({ path: path.join(outputDir, 'desktop-step-3-silent.png') });
    await desktop.locator('#startupManualSaveOption').click();
    await desktop.waitForTimeout(180);
    if (!(await desktop.locator('#startupSaveExplanation').innerText()).includes('每次下载都会打开系统保存窗口')) throw new Error('manual save explanation was not updated');
    await desktop.screenshot({ path: path.join(outputDir, 'desktop-step-3-manual.png') });
    await desktop.locator('#startupSaveConfirmBtn').click();
    await modal.waitFor({ state: 'hidden', timeout: 3000 });
    const closedBox = await desktop.locator('.startup-onboarding-panel').boundingBox();
    if (closedBox !== null) throw new Error('onboarding panel should close after save mode confirmation');

    // 未保存图片 Key，点击稍后设置后，刷新和同一账号新窗口都不能重复提示。
    const skippedContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const skipped = await skippedContext.newPage();
    const pageErrors = [];
    skipped.on('pageerror', error => pageErrors.push(error.message));
    let providerWrites = 0;
    skipped.on('request', request => {
      if (request.url().endsWith('/api/providers') && request.method() === 'PUT') providerWrites++;
    });
    const origin = `http://127.0.0.1:${port}`;
    await skipped.goto(origin);
    await skipped.locator('#startupImagePage.active').waitFor({ state: 'visible' });
    await skipped.getByRole('button', { name: '稍后设置', exact: true }).click();
    await skipped.locator('#shiying-api-key-modal').waitFor({ state: 'hidden' });
    await skipped.reload();
    await skipped.locator('#startupAssistantPage.active').waitFor({ state: 'visible' });
    assert.equal(await skipped.locator('#startupImagePage.active').count(), 0);
    assert.equal(await skipped.locator('#startupAssistantStep').isDisabled(), false);
    await skipped.locator('#startupAssistantConfirmBtn').click();
    await skipped.locator('#startupSavePage.active').waitFor({ state: 'visible' });
    await skipped.locator('#startupManualSaveOption').click();
    await skipped.locator('#startupSaveConfirmBtn').click();
    await skipped.locator('#shiying-api-key-modal').waitFor({ state: 'hidden' });
    assert.equal(providerWrites, 0);
    // 模拟已经配置其余步骤的老用户；即使没有本地提醒标记，也不应因缺少图片 Key 弹窗。
    const returning = await browser.newPage();
    for (const page of [skipped, returning]) {
      await page.route('**/api/onboarding/ai-assistant', route => route.fulfill({ json: { status: 'configured' } }));
      await page.route('**/api/onboarding/save-mode', route => route.fulfill({ json: { status: 'configured' } }));
      await page.goto(origin);
      await page.locator('#studio-boot-screen').waitFor({ state: 'hidden' });
      assert.equal(await page.locator('#shiying-api-key-modal').isVisible(), false);
    }
    const reopened = await skipped.context().newPage();
    await reopened.goto(origin);
    await reopened.locator('#startupAssistantPage.active').waitFor({ state: 'visible' });
    assert.equal(await reopened.locator('#startupImagePage.active').count(), 0);
    // 其他账号仍然保留首次提示，提醒记录不能跨账号污染。
    await reopened.route('**/api/account/me', route => route.fulfill({ json: { account: { account_id: 'other-admin', account: 'other', role: 'admin', is_admin: true } } }));
    await reopened.reload();
    await reopened.locator('#startupImagePage.active').waitFor({ state: 'visible' });
    assert.deepEqual(pageErrors, []);

    // 检测结果不能直接当作可用；验证中、失败和重试均不得提前导入。
    const validationPage = await browser.newPage({ viewport: {width:390, height:844} });
    await validationPage.route('**/api/providers', route => route.fulfill({json:{providers:providers.map(p => ({...p, has_key:true}))}}));
    let releaseValidation;
    const validationGate = new Promise(resolve => { releaseValidation = resolve; });
    let validationCalls = 0, imports = 0;
    await validationPage.route('**/api/onboarding/ai-assistant/validate-ccswitch', async route => {
      validationCalls++;
      if(validationCalls === 1) await validationGate;
      await route.fulfill({json:{status:'detected', candidate, validation: validationCalls === 1
        ? {ok:false, message:'密钥无效，请重新配置。'} : {ok:true, message:'最小请求验证通过。'}}});
    });
    await validationPage.route('**/api/onboarding/ai-assistant/import-ccswitch', route => {
      imports++;
      return route.fulfill({json:{imported:true, candidate}});
    });
    await validationPage.goto(origin);
    await validationPage.locator('#startupAssistantPage.active').waitFor({state:'visible'});
    assert.match(await validationPage.locator('#startupAssistantStatus').innerText(), /正在验证/);
    assert.equal(await validationPage.locator('#startupAssistantConfirmBtn').isVisible(), false);
    releaseValidation();
    await validationPage.locator('#startupAssistantRetryBtn').waitFor({state:'visible'});
    assert.equal(imports, 0);
    assert.match(await validationPage.locator('#startupAssistantCopy').innerText(), /密钥无效/);
    await validationPage.locator('#studio-boot-screen').waitFor({state:'hidden'});
    await validationPage.waitForTimeout(300);
    const failedBox = await validationPage.locator('.startup-onboarding-panel').boundingBox();
    assert.ok(failedBox && failedBox.x >= 0 && failedBox.y >= 0 && failedBox.x + failedBox.width <= 390 && failedBox.y + failedBox.height <= 844);
    await validationPage.screenshot({path:path.join(outputDir,'mobile-assistant-validation-failed.png')});
    await validationPage.locator('#startupAssistantRetryBtn').click();
    await validationPage.locator('#startupAssistantConfirmBtn').waitFor({state:'visible'});
    assert.match(await validationPage.locator('#startupAssistantStatus').innerText(), /验证通过/);
    await validationPage.locator('#startupAssistantConfirmBtn').click();
    await validationPage.locator('#startupSavePage.active').waitFor({state:'visible'});
    assert.equal(imports, 1);
    assert.equal(validationCalls, 2);
    await validationPage.unroute('**/api/onboarding/ai-assistant/validate-ccswitch');
    await validationPage.route('**/api/onboarding/ai-assistant/validate-ccswitch', route => route.fulfill({json:{status:'detected',candidate,validation:{ok:false,message:'服务暂不可用'}}}));
    await validationPage.reload();
    await validationPage.locator('#startupAssistantRetryBtn').waitFor({state:'visible'});
    await validationPage.locator('#startupAssistantSkipBtn').click();
    await validationPage.locator('#startupSavePage.active').waitFor({state:'visible'});
    assert.equal(imports, 1);

    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
    await mobile.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await mobile.locator('#shiying-api-key-modal').waitFor({ state: 'visible', timeout: 10000 });
    await mobile.locator('#studio-boot-screen').waitFor({ state: 'hidden', timeout: 3000 });
    await mobile.waitForTimeout(300);
    await mobile.screenshot({ path: path.join(outputDir, 'mobile-step-1.png') });
    const mobileBox = await mobile.locator('.startup-onboarding-panel').boundingBox();
    if (!mobileBox || mobileBox.x < 0 || mobileBox.x + mobileBox.width > 390 || mobileBox.y < 0 || mobileBox.y + mobileBox.height > 844) {
      throw new Error('mobile onboarding panel exceeds viewport');
    }

    const light = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
    await light.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await light.locator('#shiying-api-key-modal').waitFor({ state: 'visible', timeout: 10000 });
    await light.locator('#studio-boot-screen').waitFor({ state: 'hidden', timeout: 3000 });
    await light.waitForTimeout(300);
    await light.screenshot({ path: path.join(outputDir, 'desktop-light-step-1.png') });
    const lightBox = await light.locator('.startup-onboarding-panel').boundingBox();
    if (!lightBox || lightBox.x < 0 || lightBox.y < 0 || lightBox.x + lightBox.width > 1280 || lightBox.y + lightBox.height > 800) {
      throw new Error('light onboarding panel exceeds viewport');
    }
    console.log(JSON.stringify({ ok: true, outputDir, desktop: panelBox, mobile: mobileBox, light: lightBox }));
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => {
  console.error(error);
  server.close(() => process.exit(1));
});
