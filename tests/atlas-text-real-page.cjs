// 真实 Atlas 页面 + 文档 HTTP，不替换页面，不请求模型。
const { chromium } = require('playwright');
const assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path');
const url = process.env.ATLAS_TEST_URL || 'http://127.0.0.1:8963/';
const artifacts = path.resolve('.codex-artifacts/atlas-text-real-page');
(async () => {
  await fs.mkdir(artifacts, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1560, height: 1050 }, acceptDownloads: true });
  const errors = [], models = [], checks = [];
  page.setDefaultTimeout(15000); page.on('pageerror', e => errors.push(e.message)); page.on('dialog', d => d.accept());
  page.on('request', r => { if (r.method() === 'POST' && /\/jobs\/(run|prepare)$|\/local\/(jobs|masks)$/.test(new URL(r.url()).pathname)) models.push(r.url()); });
  const state = () => page.evaluate(() => AtlasTextDemo.snapshot());
  const pixels = () => page.locator('#atlasTextCanvas').evaluate(c => c.toDataURL());
  async function edit(selector, value) { if(!(await page.locator(selector).isVisible()))await page.locator('#atlasTextStyle').click();await page.locator(selector).fill(value); await page.locator(selector).blur(); }
  async function ready() { await page.waitForFunction(() => window.AtlasTextDemo && !AtlasTextDemo.snapshot().switching && atlasLocalEditor.getState() && !document.querySelector('#templateInput').disabled); }
  async function stable() { await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
  async function draw(x, y, w, h) {
    await page.locator('#atlasTextTool').click(); await page.waitForFunction(() => AtlasTextDemo.snapshot().drawing); await stable();
    const rect = await page.locator('#artboard').boundingBox(), doc = await page.evaluate(() => atlasLocalHost.getDocument()); const sx = rect.width / doc.width, sy = rect.height / doc.height;
    await page.mouse.move(rect.x + x * sx, rect.y + y * sy); await page.mouse.down(); await page.mouse.move(rect.x + (x + w) * sx, rect.y + (y + h) * sy, { steps: 12 }); await page.mouse.up();
  }
  try {
    await page.goto(url + '?text-demo=1'); await ready();
    assert.equal(await page.locator('#atlasTextRepair,#atlasTextDetectSize,#atlasTextRealCase').count(),0);
    assert.equal(await page.locator('#atlasTextTool').getAttribute('aria-label'),'文本');
    assert.equal(await page.locator('#atlasToolRail #atlasTextTool').count(), 1); assert.equal(await page.locator('#canvasArea').count(), 1);
    const source = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 900; c.height = 700; const t = c.getContext('2d'); t.fillStyle = '#ece8df'; t.fillRect(0, 0, c.width, c.height); t.fillStyle = '#202820'; t.font = '60px "Microsoft YaHei"'; t.fillText('原图已有的文字', 70, 140); t.fillStyle = '#406850'; t.fillRect(500, 260, 220, 330); return c.toDataURL().split(',')[1];
    });
    const oldId = (await state()).documentId;
    await page.locator('#templateInput').setInputFiles({ name: '真实页面文本验收.png', mimeType: 'image/png', buffer: Buffer.from(source, 'base64') });
    await page.waitForFunction(id => AtlasTextDemo.snapshot().documentId !== id && !AtlasTextDemo.snapshot().switching && !document.querySelector('#templateInput').disabled, oldId);
    const documentId = (await state()).documentId;
    await draw(55, 65, 675, 100); assert.equal((await state()).layers.length, 1);
    await stable();
    const appearance=await page.evaluate(()=>{
      const properties=['padding','borderRadius','backgroundColor','fontSize','boxShadow'],a=getComputedStyle(document.querySelector('#atlasTextPanel')),b=getComputedStyle(document.querySelector('#atlasLocalPanel'));
      const rect=document.querySelector('.atlas-text-region.selected').getBoundingClientRect(),panel=document.querySelector('#atlasTextPanel').getBoundingClientRect();
      return {text:Object.fromEntries(properties.map(p=>[p,a[p]])),local:Object.fromEntries(properties.map(p=>[p,b[p]])),gap:panel.top-rect.bottom,centerOffset:(panel.left+panel.width/2)-(rect.left+rect.width/2),height:panel.height};
    });
    assert.deepEqual(appearance.text,appearance.local);assert.ok(Math.abs(appearance.gap-16)<2);assert.ok(Math.abs(appearance.centerOffset)<2);assert.ok(appearance.height<220);
    assert.equal(await page.locator('#atlasTextParameters').isHidden(),true);await page.locator('#atlasTextStyle').click();assert.equal(await page.locator('#atlasTextSize').isVisible(),true);await page.locator('#atlasTextStyle').click();
    await page.locator('#atlasTextSave').click();assert.equal(await page.locator('#atlasTextPanel').isVisible(),true);checks.push('文本面板与标定编辑器圆角/背景/间距/阴影一致，选区下方16px居中、样式折叠和保存可操作');
    const added=(await state()).layers[0];assert.equal(added.size,32);assert.equal(added.kind,'text');assert.equal(added.autoFit,false);assert.ok(!('repair' in added)&&!('sizeDetection' in added));
    await edit('#atlasTextContent','');assert.equal(await pixels(),'data:image/png;base64,'+source);checks.push('普通文本默认32px、只叠字，空文本完全保留原图全部像素');
    await edit('#atlasTextSize','46');assert.equal((await state()).layers[0].size,46);
    assert.equal(await page.locator('#atlasTextPanel').isVisible(), true); assert.equal(await page.evaluate(() => atlasLocalHost.getSlots().length), 0); checks.push('正式上传接口、左工具栏框选与真实文本编辑框，不创建假标定');
    await edit('#atlasTextContent', '普通文本，自由添加'); const first = await pixels();
    await page.locator('#atlasTextFont').selectOption('kaiti'); assert.notEqual(await pixels(), first);
    await page.locator('#atlasTextBold').click(); await page.getByRole('button', { name: '文本居中', exact: true }).click();
    await page.locator('#atlasTextUndo').click(); assert.equal((await state()).layers[0].align, 'left'); await page.locator('#atlasTextRedo').click(); assert.equal((await state()).layers[0].align, 'center');
    const outside = await page.evaluate(async () => {
      const image = new Image(); image.src = atlasLocalHost.getDocument().base_url; await image.decode(); const c = document.createElement('canvas'); c.width = image.width; c.height = image.height; const t = c.getContext('2d'); t.drawImage(image, 0, 0);
      const original = t.getImageData(0, 0, c.width, c.height).data, output = document.querySelector('#atlasTextCanvas').getContext('2d').getImageData(0, 0, c.width, c.height).data, layer = AtlasTextDemo.snapshot().layers[0];
      let changed = 0; for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) if (x < layer.x || x >= layer.x + layer.w || y < layer.y || y >= layer.y + layer.h) { const i = (y * c.width + x) * 4; for (let k = 0; k < 4; k++) if (original[i + k] !== output[i + k]) changed++; } return changed;
    }); assert.equal(outside, 0); checks.push('换字体真实改变像素、加粗对齐撤销重做、框外像素保持原图');
    await page.locator('#atlasTextDone').click();await draw(80,350,0,0);assert.equal((await state()).layers.length,2);assert.equal((await state()).layers[1].size,32);
    assert.equal((await state()).layers[1].w,280);assert.equal((await state()).layers[1].h,90);
    await page.locator('#atlasTextLayerList article.selected').getByRole('button',{name:'删除文本图层'}).click();assert.equal((await state()).layers.length,1);
    await page.locator('#atlasTextLayerList article').click();checks.push('单击画布直接放置文本，拖拽创建文本框');
    await page.locator('#atlasTextDone').click(); await page.locator('#atlasTextLayerList article').click(); assert.equal(await page.locator('#atlasTextPanel').isVisible(), true);
    await page.getByRole('button', { name: '隐藏文本图层', exact: true }).click(); assert.equal(await page.locator('#atlasTextCanvas').isHidden(), true);
    await page.getByRole('button', { name: '显示文本图层', exact: true }).click();
    assert.equal(await page.locator('#atlasLayerCount').textContent(), '1'); checks.push('文本进入原有图层栏，完成后重新编辑、显隐与原有计数');
    // 关闭浮框后创建第二个文本层，再检查几何交互。
    await page.locator('#atlasTextDone').click(); await draw(70, 200, 350, 80); await edit('#atlasTextContent', '第二个文本图层');
    let l = (await state()).layers[1]; await page.locator('#atlasTextDone').click();
    let r = await page.locator(`[data-text-id="${l.id}"]`).boundingBox();
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2); await page.mouse.down(); await page.mouse.move(r.x + r.width / 2 + 15, r.y + r.height / 2 + 12, { steps: 8 }); await page.mouse.up(); assert.ok((await state()).layers[1].x > l.x);
    r = await page.locator(`[data-text-id="${l.id}"] [data-corner=se]`).boundingBox();
    await page.mouse.move(r.x + 4, r.y + 4); await page.mouse.down(); await page.mouse.move(r.x + 20, r.y + 12, { steps: 8 }); await page.mouse.up(); assert.ok((await state()).layers[1].w > l.w);
    await page.getByRole('button', { name: '文本图层下移', exact: true }).click(); assert.equal((await state()).layers[0].id, l.id);
    await page.locator('#atlasTextLayerList article.selected').getByRole('button', { name: '删除文本图层' }).click(); assert.equal((await state()).layers.length, 1);
    await page.locator('#undoBtn').click(); assert.equal((await state()).layers.length, 2); await page.locator('#redoBtn').click(); assert.equal((await state()).layers.length, 1); checks.push('真实画布移动与缩放、多文本层排序删除、原页面撤销重做');
    // 原有标定和生成图像层照常工作；通过真实HTTP导入确定性图像，不请求模型。
    if (await page.locator('#atlasTextDone').isVisible()) await page.locator('#atlasTextDone').click(); await page.evaluate(async () => {
      slots.push({ id: '01', name: '真实图像层', meta: 'scene', x: 500, y: 260, w: 220, h: 330, z: 1, ai: { protected_boxes: [] } }); state.selected = 0; build(); select(0, false); await atlasLocalHost.saveDocument(); await atlasLocalEditor.reload();
      const c = document.createElement('canvas'); c.width = 220; c.height = 330; c.getContext('2d').fillStyle = '#4466cc'; c.getContext('2d').fillRect(0, 0, 220, 330);
      const form = new FormData(); form.append('image', await new Promise(resolve => c.toBlob(resolve)), 'patch.png'); form.append('expected_revision', atlasLocalEditor.getState().revision); form.append('auto_apply', 'true');
      const response = await fetch('/api/atlas/documents/' + atlasLocalHost.getDocument().document_id + '/local/layers/SLOT_01/import', { method: 'POST', body: form }); if (!response.ok) throw Error(await response.text()); await atlasLocalEditor.reload();
    });
    await page.waitForFunction(() => AtlasLayers.snapshot().preview?.ready && document.querySelector('#atlasLayerCount').textContent === '2'); await stable();
    const generatedPixel = await page.locator('#atlasTextCanvas').evaluate(c => [...c.getContext('2d').getImageData(600, 400, 1, 1).data]); assert.deepEqual(generatedPixel, [68, 102, 204, 255]);
    assert.equal(await page.locator('#atlasLayers article:not(.atlas-text-layer)').count(), 1); checks.push('同一图层列表中图像层与文本层共存，文本预览保留真实图像层合成');
    await page.locator('#atlasTextLayerList article').click();
    await page.locator('#atlasTextPanel input[type=file]').setInputFiles('C:/Windows/Fonts/simkai.ttf');
    await page.waitForFunction(() => AtlasTextDemo.snapshot().layers.some(l => l.font.startsWith('custom-'))); await page.evaluate(() => AtlasTextDemo.flush());
    const saved = (await state()).layers, beforeReload = await pixels();
    await page.reload(); await ready(); await page.waitForFunction(() => AtlasLayers.snapshot().preview?.ready); await stable();
    assert.deepEqual((await state()).layers, saved); assert.equal(await pixels(), beforeReload); checks.push('本机中文字体导入（约12MB）、按真实文档隔离保存与刷新恢复');
    // 原图层面板导出按钮必须输出文本和图像层的完整原像素合成。
    const pendingDownload = page.waitForEvent('download'); await page.locator('#atlasExport').click(); const download = await pendingDownload, exportPath = path.join(artifacts, 'export.png'); await download.saveAs(exportPath);
    const actual = await page.evaluate(async data => { const image = new Image(); image.src = 'data:image/png;base64,' + data; await image.decode(); const c = document.createElement('canvas'); c.width = image.width; c.height = image.height; c.getContext('2d').drawImage(image, 0, 0); return { width: image.width, height: image.height, png: c.toDataURL() }; }, (await fs.readFile(exportPath)).toString('base64'));
    assert.equal(actual.width, 900); assert.equal(actual.height, 700); assert.equal(actual.png, await pixels()); checks.push('原页面导出PNG与文本/图像合成逐像素一致，900×700原尺寸');
    await page.locator('#atlasTextLayerList article').click();
    await page.screenshot({ path: path.join(artifacts, 'editor-1560.png') });
    for (const width of [1050, 600]) { await page.setViewportSize({ width, height: 960 }); await stable(); assert.ok(await page.locator('#atlasTextPanel').evaluate(el => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1; })); await page.screenshot({ path: path.join(artifacts, 'editor-' + width + '.png') }); }
    await page.setViewportSize({ width: 1560, height: 1050 });
    // 切换真实文档页签不能串写，切回来仍可编辑。
    await page.locator('#atlasTextDone').click(); await page.locator('#templateInput').setInputFiles({ name: '另一个真实文档.png', mimeType: 'image/png', buffer: Buffer.from(source, 'base64') });
    await page.waitForFunction(id => AtlasTextDemo.snapshot().documentId !== id && !AtlasTextDemo.snapshot().switching && !document.querySelector('#templateInput').disabled, documentId);
    assert.equal((await state()).layers.length, 0);
    await page.evaluate(id => atlasLocalHost.openDocument(id), documentId); await page.waitForFunction(id => AtlasTextDemo.snapshot().documentId === id && !AtlasTextDemo.snapshot().switching, documentId); assert.deepEqual((await state()).layers, saved); checks.push('真实多文档切换隔离、1560/1050/600编辑器布局');
    // 从旧替换演示迁移：归档完整旧数据；普通文本继续可见，自动案例层收起，全部补底字段不参与渲染。
    await page.evaluate(()=>AtlasTextDemo.flush());await page.goto(url);await page.waitForFunction(()=>window.atlasLocalEditor?.getState());
    await page.evaluate(async id=>{
      const db=await new Promise((resolve,reject)=>{const r=indexedDB.open('atlas-text-real-page-demo',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
      const value=await new Promise((resolve,reject)=>{const tx=db.transaction('documents'),r=tx.objectStore('documents').get(id);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
      delete value.version;const first=value.layers[0];first.repair='ai';first.backgroundPatch='data:image/png;base64,legacy-placeholder';first.sizeDetection={status:'estimated',size:82};
      value.layers.push({...first,id:'TEXT_legacy_auto',caseId:'grsai-gpt25-jeans-20261019',visible:true});
      await new Promise((resolve,reject)=>{const tx=db.transaction('documents','readwrite');tx.objectStore('documents').put(value,id);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});db.close();
    },documentId);
    await page.goto(url+'?text-demo=1&case=grsai-gpt25');await ready();
    let migrated=(await state()).layers;assert.equal(migrated.length,2);assert.equal(migrated[0].visible,true);assert.equal(migrated[1].visible,false);assert.equal(migrated[0].size,saved[0].size);
    for(const layer of migrated)for(const key of ['repair','backgroundPatch','sizeDetection','caseId'])assert.ok(!(key in layer),key);
    await page.evaluate(()=>AtlasTextDemo.flush());
    const archived=await page.evaluate(async id=>{
      const db=await new Promise(resolve=>{const r=indexedDB.open('atlas-text-real-page-demo',1);r.onsuccess=()=>resolve(r.result);});
      const result=await new Promise(resolve=>{const tx=db.transaction('documents'),r=tx.objectStore('documents').get('legacy-replacement:'+id);r.onsuccess=()=>resolve(r.result);});db.close();return result;
    },documentId);assert.equal(archived.layers[0].repair,'ai');assert.equal(archived.layers[1].caseId,'grsai-gpt25-jeans-20261019');
    await page.reload();await ready();assert.deepEqual((await state()).layers,migrated);assert.equal(await page.locator('#atlasTextRealCase,#atlasTextRepair').count(),0);checks.push('旧补底/识别/案例参数原样归档，转为普通文本；旧案例URL不再自动应用');
    const ordinary = await browser.newPage(); await ordinary.goto(url); await ordinary.waitForFunction(() => window.atlasLocalEditor?.getState()); assert.equal(await ordinary.locator('#atlasTextTool').count(), 0); await ordinary.close(); checks.push('普通真实页面不启用演示模块');
    assert.deepEqual(errors, []); assert.deepEqual(models, []);
    const report = { status: 'passed', checks, pageErrors: errors, modelRequests: models, documentId, fonts: (await state()).fonts.map(f => f.label) }; await fs.writeFile(path.join(artifacts, 'result.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2));
  } catch (error) { await page.screenshot({ path: path.join(artifacts, 'failure.png') }); console.error(await state()); throw error; }
  finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
