// 正式页面、真实 HTTP/磁盘合同与隔离测试模型；需先启动 tests/support/atlas_layers_server.py。
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
    const errors = [], failures = [], submittedMasks = [];
    let maskCalls = 0;
    page.on('pageerror', e => errors.push(e.message));
    page.on('response', r => { if (r.url().includes('/api/atlas/') && r.status() >= 400) failures.push([r.status(), r.url()]); });
    page.on('request', r => {
      if (r.method() !== 'POST') return;
      if (r.url().endsWith('/local/masks')) maskCalls++;
      if (r.url().endsWith('/local/candidates')) submittedMasks.push(r.postDataJSON().mask_id);
    });
    await page.goto(process.env.ATLAS_TEST_URL || 'http://127.0.0.1:8950/');
    await page.waitForFunction(() => window.atlasLocalHost?.getDocument() && window.atlasLocalEditor?.getState());
    await page.locator('#templateInput').setInputFiles(path.resolve('atlas-reconstruct-vision/atlas-architecture-package/reference.jpg'));
    await page.waitForFunction(() => atlasLocalHost.getSlots().length === 0 && !document.querySelector('#templateInput').disabled);
    await page.evaluate(async () => {
      slots.push({ id:'01',key:'mask-http',name:'墨镜区域',meta:'scene',x:100,y:100,w:200,h:300,z:1,ai:{protected_boxes:[]} });
      state.selected=0;build();select(0,false);await atlasLocalHost.saveDocument();await atlasLocalEditor.reload();
      await atlasLocalEditor.open('SLOT_01',450,200);
    });
    await page.locator('#atlasLocalPrompt').fill('戴着墨镜');
    await page.locator('#atlasLocalParams').click();
    await page.locator('#atlasLocalTarget').selectOption('region');
    const generate = async count => {
      await page.evaluate(() => atlasLocalEditor.open('SLOT_01',450,200));
      await page.locator('#atlasLocalGenerate').click();
      await page.waitForFunction(n => atlasLocalEditor.getState()?.candidates.filter(c => c.status==='succeeded').length===n, count);
      await page.waitForFunction(() => !document.querySelector('#atlasLocalGenerate').disabled);
      await page.waitForFunction(() => !document.querySelector('#canvasArea').classList.contains('atlas-version-mode'));
    };
    await generate(1);
    const draftRevision = await page.evaluate(() => atlasLocalEditor.getState().drafts.SLOT_01.revision);
    await page.evaluate(async () => {
      const doc=atlasLocalHost.getDocument(),base='/api/atlas/documents/'+doc.document_id+'/local';
      const cleared=await fetch(base+'/revert/SLOT_01',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({expected_revision:atlasLocalEditor.getState().revision})}).then(r=>r.json());atlasLocalEditor.acceptState(doc.document_id,cleared);
      slots[0].x+=30;build();select(0,false);await atlasLocalHost.saveDocument();await atlasLocalEditor.open('SLOT_01',450,200);
    });
    await generate(2); await generate(3);
    assert.equal(maskCalls,2); assert.equal(submittedMasks.length,3);
    assert.notEqual(submittedMasks[0],submittedMasks[1]); assert.equal(submittedMasks[1],submittedMasks[2]);
    const result = await page.evaluate(() => ({ revision:atlasLocalEditor.getState().drafts.SLOT_01.revision,
      candidates:atlasLocalEditor.getState().candidates, active:atlasLocalEditor.getState().active }));
    assert.equal(result.revision,draftRevision);
    assert.equal(result.candidates.filter(c=>c.stale).length,1);
    assert.equal(Object.keys(result.active).length,1);
    assert.ok(result.candidates.every(c=>c.alignment.passed));
    assert.deepEqual(errors,[]);assert.deepEqual(failures,[]);
    await page.locator('#atlasLocalClose').click();
    await fs.mkdir('.codex-artifacts/atlas-local-edit-demo/mask-invalidation-20261017',{recursive:true});
    await page.screenshot({path:'.codex-artifacts/atlas-local-edit-demo/mask-invalidation-20261017/formal-http.png'});
    console.log(JSON.stringify({status:'passed',maskCalls,candidateCalls:submittedMasks.length,unchangedDraftRevision:true,newMaskAfterMove:true,validMaskReused:true,oldCandidateStale:true,autoApplied:true,pageErrors:errors,apiFailures:failures}));
  } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
