const fs = require('fs');
const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const { chromium } = require('playwright');

const root = process.cwd();
const outputDir = path.join(root, '.codex-tmp', 'startup-onboarding-ui');
fs.mkdirSync(outputDir, { recursive: true });
const apiRequests = [];
let saveConfigured = false;

function json(response, value, status = 200) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(value));
}

function staticFile(requestPath, response) {
  const relative = requestPath === '/' ? 'static/index.html' : requestPath.replace(/^\//, '');
  const filePath = path.resolve(root, relative);
  if (!filePath.startsWith(path.resolve(root)) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return false;
  const extension = path.extname(filePath).toLowerCase();
  const types = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
  };
  response.writeHead(200, {'Content-Type': types[extension] || 'application/octet-stream'});
  fs.createReadStream(filePath).pipe(response);
  return true;
}

const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (url.pathname.startsWith('/api/')) apiRequests.push(`${request.method} ${url.pathname}`);
  if (url.pathname === '/api/account/me') {
    return json(response, {account: {account_id: 'admin', account: 'admin', role: 'admin', is_admin: true}});
  }
  if (url.pathname === '/api/onboarding/save-mode' && request.method === 'GET') {
    return json(response, {status: saveConfigured ? 'configured' : 'pending', mode: 'manual', directory: ''});
  }
  if (url.pathname === '/api/onboarding/save-mode' && request.method === 'POST') {
    saveConfigured = true;
    return json(response, {status: 'configured', mode: 'manual', directory: ''});
  }
  if (url.pathname === '/api/app-info') return json(response, {version: '1.0.0', sources: {}});
  if (url.pathname === '/api/check-update') return json(response, {reachable: false, current: '1.0.0'});
  if (url.pathname.startsWith('/api/')) return json(response, {});
  if (!staticFile(url.pathname, response)) {
    response.writeHead(404);
    response.end('Not found');
  }
});

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({headless: true});
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 800}, colorScheme: 'dark'});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin, {waitUntil: 'domcontentloaded'});
    await page.locator('#studio-boot-screen').waitFor({state: 'hidden', timeout: 10000});
    await page.locator('#shiying-api-key-modal').waitFor({state: 'visible', timeout: 10000});
    await page.locator('#startupSavePage.active').waitFor({state: 'visible'});

    assert.equal(await page.locator('#startupImageStep').isVisible(), false);
    assert.equal(await page.locator('#startupAssistantStep').isVisible(), false);
    assert.equal(await page.locator('#startupImagePage.active').count(), 0);
    assert.equal(await page.locator('#startupAssistantPage.active').count(), 0);
    assert.match(await page.locator('#startupSavePage .startup-onboarding-kicker').innerText(), /第 2 步，共 2 步/);
    assert.match(await page.locator('#startup-save-title').innerText(), /保存方式/);

    const panelBox = await page.locator('.startup-onboarding-panel').boundingBox();
    const confirmBox = await page.locator('#startupSaveConfirmBtn').boundingBox();
    assert.ok(panelBox && panelBox.x >= 0 && panelBox.y >= 0);
    assert.ok(confirmBox && confirmBox.x + confirmBox.width > panelBox.x + panelBox.width / 2);
    assert.ok(panelBox.x + panelBox.width - (confirmBox.x + confirmBox.width) < 48);
    assert.ok(panelBox.x + panelBox.width <= 1280 && panelBox.y + panelBox.height <= 800);
    await page.screenshot({path: path.join(outputDir, 'desktop-save-only.png')});

    assert.equal(apiRequests.some(item => item.endsWith('/api/providers')), false);
    assert.equal(apiRequests.some(item => item.endsWith('/api/onboarding/ai-assistant')), false);

    await page.locator('#startupManualSaveOption').click();
    await page.locator('#startupSaveConfirmBtn').click();
    await page.locator('#shiying-api-key-modal').waitFor({state: 'hidden'});

    const returning = await browser.newPage({viewport: {width: 1280, height: 800}});
    await returning.goto(origin, {waitUntil: 'domcontentloaded'});
    await returning.locator('#studio-boot-screen').waitFor({state: 'hidden', timeout: 10000});
    assert.equal(await returning.locator('#shiying-api-key-modal').isVisible(), false);
    assert.equal(apiRequests.some(item => item.endsWith('/api/providers')), false);
    assert.equal(apiRequests.some(item => item.endsWith('/api/onboarding/ai-assistant')), false);
    assert.deepEqual(errors, []);

    saveConfigured = false;
    const mobile = await browser.newPage({viewport: {width: 390, height: 844}, colorScheme: 'dark'});
    await mobile.goto(origin, {waitUntil: 'domcontentloaded'});
    await mobile.locator('#studio-boot-screen').waitFor({state: 'hidden', timeout: 10000});
    await mobile.locator('#startupSavePage.active').waitFor({state: 'visible'});
    const mobilePanelBox = await mobile.locator('.startup-onboarding-panel').boundingBox();
    const mobileConfirmBox = await mobile.locator('#startupSaveConfirmBtn').boundingBox();
    assert.ok(mobilePanelBox && mobileConfirmBox);
    assert.ok(mobileConfirmBox.x + mobileConfirmBox.width > mobilePanelBox.x + mobilePanelBox.width / 2);
    assert.ok(mobilePanelBox.x + mobilePanelBox.width - (mobileConfirmBox.x + mobileConfirmBox.width) < 32);
    await mobile.screenshot({path: path.join(outputDir, 'mobile-save-only.png')});

    console.log(JSON.stringify({ok: true, outputDir, apiRequests, desktopConfirm: confirmBox, mobileConfirm: mobileConfirmBox}));
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => {
  console.error(error);
  server.close(() => process.exit(1));
});
