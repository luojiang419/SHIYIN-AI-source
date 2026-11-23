/* 检查共享主题兜底及统一工作台配色，防止固定蓝灰背景重新覆盖主题。 */
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');

(async()=>{
    const base=process.env.CREATIVE_POLL_TEST_BASE_URL||'http://127.0.0.1:18766';
    const browser=await chromium.launch({channel:'chrome',headless:true}),page=await browser.newPage();
    const results=[];
    const isBlue=([r,g,b])=>b-r>=7&&b-g>=2;
    for(const file of ['static/css/theme.css','static/css/ecommerce.css','static/css/fullscreen-preview.css','static/css/ecommerce-creative-preview.css']){
        const css=fs.readFileSync(file,'utf8');
        for(const match of css.matchAll(/(?<![\w-])background(?:-color|-image)?\s*:\s*([^;{}]+)/g)){
            for(const color of match[1].matchAll(/#([\da-f]{6})\b/gi))assert.equal(isBlue([0,2,4].map(index=>parseInt(color[1].slice(index,index+2),16))),false,`${file} 背景残留 ${color[0]}`);
        }
    }
    try{
        await page.goto(base);
        for(const unified of [false,true]){
            await page.setContent(`<html><head><link rel="stylesheet" href="${base}/static/css/theme.css">${unified?`<link rel="stylesheet" href="${base}/static/css/studio-unified.css">`:''}</head><body><div class="shell"><button class="secondary-btn">次要操作</button><div class="selection-hub">选择工具</div><div class="canvas-preview-mark">预览标记</div><div class="llm-bubble assistant">助手消息</div><div class="node-head">节点标题</div><label class="ios-switch"><span class="ios-slider"></span></label></div></body></html>`);
            await page.waitForFunction(count=>document.styleSheets.length===count,unified?2:1);
            for(const theme of ['dark','light','pure-white']){
                const data=await page.evaluate(theme=>{
                    const classes=['studio-theme-dark','theme-dark','studio-theme-pure-white','theme-pure-white'];
                    for(const node of [document.documentElement,document.body]){node.classList.remove(...classes);if(theme==='dark')node.classList.add('studio-theme-dark','theme-dark');if(theme==='pure-white')node.classList.add('studio-theme-pure-white','theme-pure-white');}
                    const color=value=>{const probe=document.createElement('div');probe.style.backgroundColor=value;document.body.appendChild(probe);const result=getComputedStyle(probe).backgroundColor;probe.remove();return result;};
                    return {theme,bg:color('var(--studio-theme-bg)'),surface:color('var(--studio-theme-surface)'),elements:Array.from(document.querySelectorAll('.secondary-btn,.selection-hub,.canvas-preview-mark,.llm-bubble,.node-head,.ios-slider')).map(node=>({name:node.className,background:getComputedStyle(node).backgroundColor}))};
                },theme);
                const backgrounds={dark:'rgb(26, 26, 26)',light:'rgb(246, 238, 228)','pure-white':'rgb(255, 255, 255)'};
                assert.equal(data.bg,backgrounds[theme],`${theme} 背景变量应与统一主题一致`);
                for(const item of data.elements){
                    const factor=item.background.startsWith('color(')?255:1;
                    const values=(item.background.match(/[\d.]+/g)||[]).slice(0,3).map(Number).map(value=>value*factor);
                    assert.equal(isBlue(values),false,`${theme}: ${item.name} 仍有蓝灰背景 ${item.background}`);
                }
                results.push({unified,...data});
            }
        }
        const out=path.resolve('本地资料/测试记录/创意设计-20261031/theme-surfaces-ui-check.json');fs.writeFileSync(out,JSON.stringify({status:'passed',results},null,2));
        console.log('theme surfaces passed: no hardcoded blue backgrounds, neutral shared fallbacks and unified light/dark/pure-white palettes');
    }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
