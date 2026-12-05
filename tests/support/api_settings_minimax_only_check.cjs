const fs = require('fs');
const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const { chromium } = require('playwright');

const root = process.cwd();
const apiCalls = [];
const screenshot = path.join(root, '.codex-tmp', 'api-settings-minimax-only.png');
fs.mkdirSync(path.dirname(screenshot), {recursive:true});
const providers = [
  {id:'minimax-h3-workbench',name:'MiniMax 工作台',base_url:'http://127.0.0.1:7860',protocol:'minimax-h3',enabled:true,video_models:['MiniMax H3'],image_models:[],chat_models:[],workbench_local:true,workbench_managed:true},
  {id:'minimax-workbench-image',name:'MiniMax 工作台',base_url:'http://127.0.0.1:7860',protocol:'openai',enabled:true,image_models:['工作台默认'],video_models:[],chat_models:[],workbench_local:true,workbench_managed:true},
  {id:'minimax-assistant-local',name:'MiniMax 工作台助手',base_url:'http://127.0.0.1:7860',protocol:'openai',enabled:true,chat_models:['assistant-model'],image_models:[],video_models:[],workbench_local:true,workbench_managed:true,workbench_category:'chat'},
];

function sendJson(response, value) {
  response.writeHead(200, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  response.end(JSON.stringify(value));
}

const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (url.pathname.startsWith('/api/')) apiCalls.push(`${request.method} ${url.pathname}`);
  if (url.pathname === '/api/providers') return sendJson(response, {providers, default_provider_ids:{image:'minimax-workbench-image',video:'minimax-h3-workbench',chat:'minimax-assistant-local'}, removed_provider_ids:[]});
  if (url.pathname === '/api/linkfox-config') return sendJson(response, {configured:false});
  if (url.pathname.startsWith('/api/')) return sendJson(response, {});
  const relative = url.pathname === '/' ? 'static/api-settings.html' : url.pathname.replace(/^\//, '');
  const file = path.resolve(root, relative);
  if (!file.startsWith(path.resolve(root)) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    response.writeHead(404); response.end('Not found'); return;
  }
  const type = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.png':'image/png','.svg':'image/svg+xml','.woff2':'font/woff2'}[path.extname(file).toLowerCase()] || 'application/octet-stream';
  response.writeHead(200, {'Content-Type':type});
  fs.createReadStream(file).pipe(response);
});

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage({viewport:{width:1280,height:800},colorScheme:'dark'});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/static/api-settings.html?category=all`, {waitUntil:'domcontentloaded'});
    await page.evaluate(() => loadProviders());
    await page.waitForTimeout(300);
    assert.equal(errors.length, 0, errors.join('\n'));
    const state = await page.evaluate(() => ({providers,dirty:apiPageDirty,status:statusEl?.textContent || '',html:providerList?.innerHTML || ''}));
    assert.ok(await page.locator('#providerList .api-config-card:not(.api-add-card)').count(), `MiniMax 工作台卡片未渲染 ${JSON.stringify({state,apiCalls})}`);
    const cardNames = await page.locator('#providerList .api-card-head strong').allInnerTexts();
    assert.equal(await page.locator('#providerList .api-config-card:not(.api-add-card)').count(), 3);
    assert.ok(cardNames.every(name => name.includes('MiniMax')));
    assert.equal(await page.locator('#providerList').getByText('LinkFox').count(), 0);
    assert.equal(await page.locator('#providerList').getByText('Grsai').count(), 0);
    await page.screenshot({path:screenshot,fullPage:true});

    await page.locator('#providerList .api-add-card').click();
    const draft = await page.evaluate(() => providers.find(item => item.id === 'custom-api'));
    assert.equal(draft.user_added, true);
    assert.equal(draft.name, '新配置');
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ok:true,cardNames,draft:{id:draft.id,user_added:draft.user_added},screenshot}));
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(error => {
  console.error(error);
  server.close(() => process.exit(1));
});
