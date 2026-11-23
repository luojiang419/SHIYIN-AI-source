const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../..');
const adapter = fs.readFileSync(path.join(root, 'tools/plugins/chrome-kling-bridge/adapter.js'), 'utf8')
  .replaceAll('sessionStorage', 'window.__testSessionStorage')
  .replace('window.ShiyinKlingAdapter =', 'window.seedCompleted=value=>completed={...value,settingsSignature:settingsSignature()}; window.ShiyinKlingAdapter =');

(async () => {
  const browser = await chromium.launch({headless: true});
  const page = await browser.newPage();
  await page.setContent(`
    <input id="wrong-upload" type="file" multiple accept=".jpg,.png,.mp4,.mov">
    <div id="designer-main-panel">
      <div class="base-designer__material-and-prompt-section">
        <div class="material-pool"><div class="media-list">
          <div class="media-item" data-material-index="0"><img src="https://example.test/old.png"><span class="label-text">图片1</span></div>
        </div></div>
        <div class="omni-prompt-editor"><div class="tiptap" contenteditable="true">旧草稿</div></div>
      </div>
      <div class="model-type-select"><div class="model">视频 3.0 Omni</div></div>
      <div class="omni-setting-area"><div class="setting-select">1080p · 8s · 9:16 · 2</div></div>
      <button type="button" class="designer-reset-button" data-testid="designer-reset-button" aria-label="重置">重置</button>
      <button type="button" class="button-pay"><span class="price"><span class="value">18</span></span> 生成</button>
    </div>
    <div class="hidden-upload"><input id="designer-upload" type="file" multiple accept=".jpg,.jpeg,.png,.mp4,.mov"></div>
    <div class="omni-setting-area-v4-popover">
      <div class="model_mode">
        <div class="option-tab-item"><span class="inner">720p</span></div>
        <div class="option-tab-item active"><span class="inner">1080p</span></div>
      </div>
      <div class="duration"><input type="number" min="3" max="15" value="8"></div>
      <div class="aspect_ratio">
        <div class="option-tab-item"><span class="inner">智能</span></div>
        <div class="option-tab-item active"><span class="inner">9:16</span></div>
        <div class="option-tab-item"><span class="inner">16:9</span></div>
      </div>
      <div class="imageCount">
        <div class="option-tab-item"><span class="inner">1</span></div>
        <div class="option-tab-item active"><span class="inner">2</span></div>
      </div>
      <div class="audio-video-sync-switch"><span>音画同步</span><input type="checkbox" role="switch" aria-checked="false"></div>
    </div>`);
  await page.evaluate(() => {
    const storage = new Map();
    window.__testSessionStorage = {getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value)};
    window.uploadEvents = {wrong: 0, designer: 0};
    document.querySelector('#wrong-upload').addEventListener('change', () => window.uploadEvents.wrong++);
    document.querySelector('#designer-upload').addEventListener('change', () => {
      window.uploadEvents.designer++;
      const index = document.querySelectorAll('.media-list > [data-material-index]').length;
      const card = document.createElement('div');
      card.className = 'media-item';
      card.dataset.materialIndex = String(index);
      card.innerHTML = `<img src="https://example.test/new-${index}.png"><span class="label-text">图片${index + 1}</span>`;
      document.querySelector('.media-list').append(card);
    });
    document.querySelector('.designer-reset-button').addEventListener('click', () => {
      document.querySelector('.media-list').replaceChildren();
      document.querySelector('.tiptap').textContent = '';
    });
    for (const group of document.querySelectorAll('.model_mode,.aspect_ratio,.imageCount')) {
      for (const option of group.querySelectorAll('.option-tab-item')) option.addEventListener('click', () => {
        for (const item of group.querySelectorAll('.option-tab-item')) item.classList.remove('active');
        option.classList.add('active');
      });
    }
    const audio = document.querySelector('.audio-video-sync-switch input');
    audio.addEventListener('click', () => audio.setAttribute('aria-checked', audio.getAttribute('aria-checked') === 'true' ? 'false' : 'true'));
  });
  await page.addScriptTag({content: adapter});

  assert.equal(await page.evaluate(() => window.ShiyinKlingAdapter.version), '0.4.1');
  assert.deepEqual(await page.evaluate(() => window.ShiyinKlingAdapter.snapshot()), {
    text: '旧草稿', cards: [{label: '图片1', ready: true}]
  });
  assert.deepEqual(await page.evaluate(() => window.ShiyinKlingAdapter.prepare({sourceKey: 'new'})), {reuse: false});
  assert.equal(await page.locator('.media-list > [data-material-index]').count(), 0);

  await page.evaluate(async () => {
    const api = window.ShiyinKlingAdapter;
    api.beginFile('one', 'one.png', 'image/png');
    api.appendFile('one', btoa('fixture'));
    await api.upload('one');
  });
  assert.deepEqual(await page.evaluate(() => window.uploadEvents), {wrong: 0, designer: 1});

  await page.evaluate(async () => {
    const editor = document.querySelector('.tiptap');
    const image = document.querySelector('.media-list > [data-material-index] img');
    window.seedCompleted({id: 'one', sourceKey: 'new', text: editor.innerText, pool: image.src});
    await window.ShiyinKlingAdapter.configure({resolution: '720p', duration: 7, aspect_ratio: '16:9', generate_audio: true});
  });
  assert.equal(await page.locator('.duration input').inputValue(), '7');
  assert.equal(await page.locator('.model_mode .active .inner').innerText(), '720p');
  assert.equal(await page.locator('.aspect_ratio .active .inner').innerText(), '16:9');
  assert.equal(await page.locator('.imageCount .active .inner').innerText(), '1');
  assert.equal(await page.locator('.audio-video-sync-switch input').getAttribute('aria-checked'), 'true');
  assert.deepEqual(await page.evaluate(() => window.ShiyinKlingAdapter.checkSubmit('one')), {ready: true});

  await browser.close();
  console.log('Kling v4 layout adapter checks passed');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
