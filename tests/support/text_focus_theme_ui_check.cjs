const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const base = process.env.TEXT_FOCUS_TEST_URL || 'http://127.0.0.1:8979';
const output = path.resolve('.codex-artifacts/279-text-focus/compact-theme');

(async () => {
    fs.mkdirSync(output, {recursive:true});
    const browser = await chromium.launch({headless:true, channel:'msedge'});
    const context = await browser.newContext({viewport:{width:1440,height:1000}});
    const page = await context.newPage(), errors = [], checks = [];
    page.on('pageerror', error => errors.push(error.message));
    const waitClosed = () => page.locator('.studio-text-focus').waitFor({state:'detached'});
    const applyTheme = async theme => {
        await page.evaluate(theme => StudioTheme.apply(theme), theme);
        await page.waitForTimeout(180);
    };
    const visibleButtons = () => page.locator('.studio-editor-expand:visible');
    const buttonInfo = button => button.evaluate(el => {
        const rect=el.getBoundingClientRect(), css=getComputedStyle(el);
        return {width:rect.width,height:rect.height,text:el.textContent,svg:el.querySelectorAll('svg').length,
            background:css.backgroundColor,color:css.color};
    });
    try {
        await page.goto(base+'/text-focus-check');
        await page.goto(base+'/static/ecommerce.html');
        await page.locator('#operationControls .pre-editor').waitFor();
        for(const theme of ['light','dark','pure-white']) {
            await applyTheme(theme);
            const button=visibleButtons().first(), info=await buttonInfo(button);
            assert.ok(info.width>=14&&info.width<=24,JSON.stringify(info));
            assert.equal(info.text,'');assert.equal(info.svg,1);
            await page.screenshot({path:path.join(output,`universal-${theme}-button.png`)});
            await button.click();
            const dialog=page.locator('.studio-text-focus');
            await dialog.waitFor();await page.waitForTimeout(300);
            const colors=await dialog.evaluate(el=>{
                const css=getComputedStyle(el),editor=el.querySelector('.pre-editor'),title=el.querySelector('h2'),root=getComputedStyle(document.documentElement);
                const canonical=value=>{const probe=document.createElement('span');probe.style.color=value;el.append(probe);const result=getComputedStyle(probe).color;probe.remove();return result;};
                return {panel:css.backgroundColor,text:css.color,editor:getComputedStyle(editor).backgroundColor,
                    editorText:getComputedStyle(editor).color,title:getComputedStyle(title).color,
                    expectedPanel:canonical(root.getPropertyValue('--ec-panel')),expectedText:canonical(root.getPropertyValue('--ec-text')),
                    expectedEditor:canonical(root.getPropertyValue('--ec-control')),blur:getComputedStyle(el,'::backdrop').backdropFilter,
                    easing:css.animationTimingFunction};
            });
            assert.equal(colors.panel,colors.expectedPanel,theme+' dialog panel');
            assert.equal(colors.text,colors.expectedText,theme+' dialog text');
            assert.equal(colors.editor,colors.expectedEditor,theme+' editor');
            assert.equal(colors.editorText,colors.expectedText,theme+' editor text');
            assert.equal(colors.title,colors.expectedText,theme+' title');
            assert.equal(colors.blur,'blur(9px)');
            assert.equal(colors.easing,'cubic-bezier(0.22, 0.75, 0.25, 1)');
            await dialog.locator('.pre-editor').fill('主题与小按钮验收：保留中文和素材引用能力。');
            await page.screenshot({path:path.join(output,`universal-${theme}-dialog.png`)});
            await dialog.getByRole('button',{name:'完成编辑',exact:true}).click();await waitClosed();
            assert.equal(await page.locator('#operationControls .pre-editor').innerText(),'主题与小按钮验收：保留中文和素材引用能力。');
            checks.push({page:'universal',theme,button:info,colors});
        }
        // 弹窗打开期间改变主题也必须即时生效。
        await visibleButtons().first().click();
        await applyTheme('dark');
        assert.equal(await page.locator('.studio-text-focus').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(30, 30, 30)');
        await page.keyboard.press('Escape');await waitClosed();
        await page.goto(base+'/text-focus-fixture');
        await page.locator('#scale').selectOption('140');
        const scaledButton=await buttonInfo(page.getByRole('button',{name:'全屏编辑 · 普通页面编辑框',exact:true}));
        assert.ok(scaledButton.width<=24.5&&scaledButton.width>=14);
        await page.getByRole('button',{name:'全屏编辑 · 普通页面编辑框',exact:true}).click();
        await page.waitForTimeout(300);
        const scaledDialog=await page.locator('.studio-text-focus').boundingBox();
        assert.ok(scaledDialog.x>=0&&scaledDialog.y>=0&&scaledDialog.x+scaledDialog.width<=1440&&scaledDialog.y+scaledDialog.height<=1000);
        await page.keyboard.press('Escape');await waitClosed();
        await page.locator('#scale').selectOption('100');
        await page.locator('#nested').click();
        await page.getByRole('button',{name:'全屏编辑 · 弹窗内文本',exact:true}).click();
        await page.getByRole('textbox',{name:'全屏编辑',exact:true}).fill('嵌套弹窗编辑继续生效。');
        await page.keyboard.press('Escape');await waitClosed();
        assert.equal(await page.locator('#nestedText').inputValue(),'嵌套弹窗编辑继续生效。');
        assert.equal(await page.locator('#nestedDialog').evaluate(el=>el.open),true);
        await page.locator('#closeNested').click();
        await page.getByRole('button',{name:'全屏编辑 · 素材提示词',exact:true}).click();
        await page.locator('.studio-text-focus [data-pre-add]').click();
        await page.locator('.studio-text-focus .pre-option').click();
        await page.getByRole('button',{name:'完成编辑',exact:true}).click();await waitClosed();
        const reference=JSON.parse(await page.locator('#referenceResult').textContent());
        assert.equal(reference.refs.length,2);assert.ok(reference.value.includes('⟦ref:sample⟧'));
        checks.push({page:'fixture',scale:1.4,button:scaledButton,dialog:scaledDialog,nested:true,reference:true});
        const created=await page.request.post(base+'/api/canvases',{data:{title:'小按钮与主题回归',kind:'classic'}});
        assert.ok(created.ok());const canvas=(await created.json()).canvas;
        await page.goto(base+'/static/canvas.html?id='+canvas.id);
        await page.waitForFunction(()=>typeof CanvasLookbookNode==='object'&&typeof render==='function'&&eval('canvas?.id'));
        await page.evaluate(()=>{
            const look=CanvasLookbookNode.createNode({x:50,y:30});look.id='compact-lookbook';look.lookbookPrompt='女士的南法度假之旅，时尚服装广告大片';
            const llm={id:'compact-llm',type:'llm',x:550,y:30,w:470,h:470,mode:'node',inputText:'生成南法度假酒店的场景图，傍晚黄金时刻氛围。',llmProvider:'codex',model:'gpt-5.6-terra'};
            eval('nodes.splice(0,nodes.length,look,llm);viewport.x=20;viewport.y=50;viewport.scale=1;render();applyViewport();');
        });
        await page.locator('[data-lookbook-field="lookbookPrompt"]').waitFor();
        for(const theme of ['light','dark','pure-white']) {
            await applyTheme(theme);
            for(const scale of [.6,1,1.25]) {
                await page.evaluate(scale=>{eval('viewport.scale=scale;applyViewport();');},scale);
                await page.waitForTimeout(120);
                const info=await buttonInfo(visibleButtons().first());
                assert.ok(Math.abs(info.width-Math.min(24,Math.max(14,22*scale)))<1,JSON.stringify({theme,scale,info}));
                assert.equal(info.text,'');assert.equal(info.svg,1);
                const metrics=await page.evaluate(()=>{
                    const source=document.querySelector('[data-lookbook-field="lookbookPrompt"]'),rect=source.getBoundingClientRect();
                    const button=[...document.querySelectorAll('.studio-editor-expand')].find(el=>el.getAttribute('aria-label')?.includes('故事 / 广告需求'));
                    const b=button?.getBoundingClientRect();
                    return {padding:getComputedStyle(source).paddingRight,inside:b&&b.left>=rect.left&&b.right<=rect.right&&b.top>=rect.top&&b.bottom<=rect.bottom};
                });
                assert.equal(metrics.padding,'32px');assert.ok(metrics.inside,JSON.stringify(metrics));
                await page.screenshot({path:path.join(output,`canvas-${theme}-${scale}.png`)});
                checks.push({page:'canvas',theme,scale,button:info,metrics});
            }
            await visibleButtons().first().click();await page.waitForTimeout(300);
            const colors=await page.locator('.studio-text-focus').evaluate(el=>({panel:getComputedStyle(el).backgroundColor,title:getComputedStyle(el.querySelector('h2')).color,editor:getComputedStyle(el.querySelector('textarea')).backgroundColor}));
            assert.equal(colors.panel,theme==='dark'?'rgb(30, 30, 30)':theme==='pure-white'?'rgb(255, 255, 255)':'rgb(250, 242, 231)');
            await page.keyboard.press('Escape');await waitClosed();
        }
        await page.setViewportSize({width:600,height:480});
        await page.evaluate(()=>{eval('viewport.scale=0.8;viewport.x=0;viewport.y=10;applyViewport();');});
        await visibleButtons().first().click();await page.waitForTimeout(300);
        const box=await page.locator('.studio-text-focus').boundingBox();assert.ok(box.x>=0&&box.y>=0&&box.x+box.width<=600&&box.y+box.height<=480);
        await page.screenshot({path:path.join(output,'small-window.png')});
        await page.keyboard.press('Escape');await waitClosed();
        assert.deepEqual(errors,[]);
        fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({checks,errors,smallWindow:box},null,2));
        console.log('PASS',checks.length,'theme/scale cases; live theme switch, small window, nested modal, reference and text sync');
    } catch(error) {
        await page.screenshot({path:path.join(output,'failure.png')});
        console.error('PAGE_ERRORS',errors);throw error;
    } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
