// 任务332 B1：电商候选栏与任务列表按 key 增量更新，轮询时未变化的 <img> 不重建。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../static/js/ecommerce.js'),'utf8');
const start=source.indexOf('function reconcileChildren(container, entries){');
assert.ok(start>0,'未找到 reconcileChildren');
const end=source.indexOf('function renderCandidateRail(){',start);
const fnSource=source.slice(start,end).trim();
(async()=>{
    const browser=await chromium.launch();
    const page=await browser.newPage();
    try{
        await page.setContent('<div id="list"></div>');
        const result=await page.evaluate(fnSource=>{
            eval(fnSource+';window.reconcileChildren=reconcileChildren;');
            const list=document.getElementById('list');
            const item=(key,label,extra='')=>({key,sig:`${key}|${label}|${extra}`,html:`<div class="shell"><button data-k="${key}"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt=""><span>${label}</span></button></div>`});
            const out={};
            const first=window.reconcileChildren(list,[item('a','1'),item('b','2'),item('c','3')]);
            out.firstCreated=first.length;
            const imgs=[...list.querySelectorAll('img')];
            // 无变化：不创建任何节点，img 保持同一对象
            const same=window.reconcileChildren(list,[item('a','1'),item('b','2'),item('c','3')]);
            out.sameCreated=same.length;
            out.imgsKept=[...list.querySelectorAll('img')].every((img,i)=>img===imgs[i]);
            // 只有 b 变化：只重建 b
            const changed=window.reconcileChildren(list,[item('a','1'),item('b','2','done'),item('c','3')]);
            out.changedCreated=changed.length;
            const now=[...list.querySelectorAll('img')];
            out.aKept=now[0]===imgs[0];out.cKept=now[2]===imgs[2];out.bReplaced=now[1]!==imgs[1];
            // 新增在最前面、删除 c、顺序正确
            window.reconcileChildren(list,[item('n','0'),item('a','1'),item('b','2','done')]);
            out.order=[...list.children].map(node=>node.dataset.rkey).join(',');
            out.aStill=list.querySelector('[data-k="a"] img')===imgs[0];
            // 清除非 key 子节点（空状态占位）
            list.insertAdjacentHTML('afterbegin','<div class="empty">none</div>');
            window.reconcileChildren(list,[item('a','1')]);
            out.afterEmpty=[...list.children].map(node=>node.dataset.rkey).join(',');
            // 重复 key 不共用同一节点
            window.reconcileChildren(list,[item('d','1'),item('d','1')]);
            out.dupDistinct=list.children.length===2&&list.children[0]!==list.children[1];
            // 清空
            window.reconcileChildren(list,[]);
            out.cleared=list.children.length;
            return out;
        },fnSource);
        console.log(JSON.stringify(result));
        assert.equal(result.firstCreated,3);
        assert.equal(result.sameCreated,0);
        assert.ok(result.imgsKept,'未变化项的 img 被重建');
        assert.equal(result.changedCreated,1);
        assert.ok(result.aKept&&result.cKept&&result.bReplaced);
        assert.equal(result.order,'n,a,b');
        assert.ok(result.aStill);
        assert.equal(result.afterEmpty,'a');
        assert.ok(result.dupDistinct);
        assert.equal(result.cleared,0);
        // 候选栏与任务列表必须通过 reconcileChildren 渲染，不能退回整块 innerHTML
        assert.ok(/reconcileChildren\(el\.candidateList,\s*entries\)/.test(source),'候选栏未使用增量渲染');
        assert.ok(/reconcileChildren\(el\.taskList,\s*entries\)/.test(source),'任务列表未使用增量渲染');
        assert.ok(!/el\.candidateList\.innerHTML\s*=/.test(source),'候选栏仍整块替换 innerHTML');
        console.log('PASS ecommerce incremental render');
    } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exit(1);});
