// 执行实际前端代码，检查响应名称与文件夹批量保存，不调用生成接口。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const writes = new Map();
const directory = {async getFileHandle(name, options){
    if(!options?.create && !writes.has(name)) throw Object.assign(Error(), {name:'NotFoundError'});
    return {async createWritable(){return {async write(blob){writes.set(name, await blob.text());},async close(){}};}};
}};
const window = {__TAURI_INTERNALS__:{invoke(){}}, addEventListener(){}, dispatchEvent(){}, showDirectoryPicker:async()=>directory};
window.parent = window;
const document = {addEventListener(){}, getElementById(){return null;}, createElement(){return {style:{},setAttribute(){}};},body:{appendChild(){}}};
const context = {window, document, location:{href:'http://localhost/works.html',origin:'http://localhost'},
    Blob, URL, FormData, CustomEvent:class{}, setTimeout:()=>0,clearTimeout(){},
    fetch:async url=>url.includes('quick-save') ? {ok:true,json:async()=>({mode:'manual'})} :
        new Response('original bytes', {headers:{'Content-Disposition':"attachment; filename*=UTF-8''actual.webp",'Content-Type':'image/webp'}}),
};
vm.createContext(context);
vm.runInContext(fs.readFileSync('static/js/quick-save.js','utf8'),context);
(async()=>{
    const api = window.ShiyinQuickSave;
    await api.ready;
    for(const [mime,extension] of [['image/png','png'],['image/jpeg','jpg'],['video/mp4','mp4'],['audio/mpeg','mp3'],['application/zip','zip']]){
        assert.equal(api.responseFilename(new Response('',{headers:{'Content-Type':mime}}),'作品.wrong'),'作品.'+extension);
    }
    assert.equal(api.responseFilename(new Response('',{headers:{'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename*=UTF-8''%E4%BD%9C%E5%93%81.mov"}}),'wrong.png'),'作品.mov');
    assert.equal(api.responseFilename(new Blob([''],{type:'image/webp'}),'work.png'),'work.webp');
    const result = await api.saveAll([{url:'/assets/first.png',name:'wrong.png'},{url:'/assets/second.png',name:'wrong.png'}]);
    assert.equal(result.count,2);
    assert.deepEqual([...writes.keys()],['actual.webp','actual (2).webp']);
    assert.deepEqual([...writes.values()],['original bytes','original bytes']);
    window.showDirectoryPicker=async()=>{throw Object.assign(Error(),{name:'AbortError'});};
    assert.equal((await api.saveAll([{url:'/assets/first.png',name:'work.png'}])).cancelled,true);
    assert.equal(writes.size,2);
    const nativeWrites=[];
    context.invoke=async(command,args)=>{
        if(command==='choose_download_directory') return 'test-directory';
        if(command==='write_download_file') nativeWrites.push(args);
    };
    const updater=fs.readFileSync('static/js/desktop-updater.js','utf8');
    const begin=updater.indexOf('    async function saveCanvasDownloads(');
    const end=updater.indexOf('    function replyCanvasDownload(',begin);
    const saveNative=vm.runInContext(updater.slice(begin,end)+';saveCanvasDownloads',context);
    assert.equal((await saveNative([{url:'/assets/source.png',name:'wrong.png'}])).count,1);
    assert.equal(nativeWrites[0].filename,'actual.webp');
    assert.equal(Buffer.from(nativeWrites[0].data).toString(),'original bytes');
    window.top = window;
    window.__SHIYIN_NATIVE_DOWNLOAD_RESULT__ = true;
    const packageUrl = 'blob:http://localhost/export-fixture';
    let requested;
    let onMessage;
    window.addEventListener = (name, handler) => { if(name === 'message') onMessage = handler; };
    window.removeEventListener = () => { onMessage = null; };
    context.downloadCanvasPackage = (url, name) => { requested = {url, name}; };
    const canvasList = fs.readFileSync('static/js/canvas-list.js', 'utf8');
    const packageStart = canvasList.indexOf('function saveCanvasPackageNatively(');
    const packageEnd = canvasList.indexOf('function waitForCanvasPackageSave(', packageStart);
    const packageSave = vm.runInContext(canvasList.slice(packageStart, packageEnd)+';saveCanvasPackageNatively',context);
    const cancelled = packageSave(packageUrl, '工程包.zip');
    assert.deepEqual(requested, {url:packageUrl, name:'工程包.zip'});
    const report = (url, result) => onMessage({origin:context.location.origin, source:window,
        data:{type:'desktop.download.finished', url, ...result}});
    report('blob:http://localhost/another-export', {success:true});
    assert.equal(typeof onMessage, 'function');
    report(packageUrl, {success:false, cancelled:true});
    assert.equal((await cancelled).cancelled, true);
    assert.equal(onMessage, null);
    const retry = packageSave(packageUrl, '工程包.zip');
    report(packageUrl, {success:true, cancelled:false});
    assert.equal((await retry).mode, 'manual');
    assert.equal(onMessage, null);
    console.log('前端格式识别、批量重名、原始内容、桌面保存桥接及工程包取消后重试通过');
})().catch(error=>{console.error(error);process.exitCode=1;});
