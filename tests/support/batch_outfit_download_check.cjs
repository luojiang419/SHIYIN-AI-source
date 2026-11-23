// 验证真实下载函数对快捷保存返回值的处理，不调用付费生成接口。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('static/js/ecommerce-batch-outfit.js', 'utf8');
const start = source.indexOf('    async function downloadWorks(');
const end = source.indexOf('    async function deleteWorks(', start);
async function run(helper, items) {
    const downloads = [], errors = [];
    const context = {global:{ShiyinQuickSave:helper}, encodeURIComponent,
        showToast:message=>errors.push(message),
        document:{body:{appendChild(){}}, createElement:()=>({dataset:{}, click(){downloads.push({url:this.href,name:this.download});},remove(){}})},
    };
    vm.createContext(context);
    await vm.runInContext(`${source.slice(start,end)}; downloadWorks`,context)(items);
    return {downloads,errors};
}
(async()=>{
    const first = {url:'/assets/output/a.png',name:'款号 A.png'};
    const second = {url:'/assets/output/b.png',name:'款号 B.png'};
    let result = await run({save:async()=>({handled:false})},[first]);
    assert.equal(result.downloads.length,1);
    assert.equal(new URL(result.downloads[0].url,'http://localhost').searchParams.get('url'),first.url);
    assert.equal(result.downloads[0].name,first.name);
    assert.equal((await run({save:async()=>({handled:true})},[first])).downloads.length,0);
    let received;
    result=await run({saveAll:async items=>{received=items;return {handled:true,count:2};}},[first,second]);
    assert.equal(received.length,2);
    assert.equal(received[1].url,second.url);
    assert.equal(result.downloads.length,0);
    assert.equal((await run({saveAll:async()=>({handled:true,cancelled:true})},[first,second])).downloads.length,0);
    assert.equal((await run(undefined,[first,second])).downloads.length,2);
    assert.equal((await run({save:async()=>{throw Error('failure');}},[first])).errors.length,1);
    assert.equal((await run(undefined,[])).downloads.length,0);
    console.log('8 download scenarios passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
