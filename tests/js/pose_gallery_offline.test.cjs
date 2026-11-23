const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const source=fs.readFileSync(path.resolve(__dirname,'../../src/pose-gallery/offline-library.js'),'utf8');
const load=async suffix=>{global.window={addEventListener(){}};return import('data:text/javascript;base64,'+Buffer.from(source+'\n//'+suffix).toString('base64'));};

test('status outage still loads local catalogs and manual sync reconnects without reloading the page',async()=>{
    const library=await load('reconnect');
    let online=false,postCount=0,rows={},refreshes=0;
    const button={};
    const options={root:()=>({querySelector:()=>null,querySelectorAll:()=>[button]}),
        api:async(url,options)=>{
            if(url.includes('/catalog/'))return [{id:url.split('/').pop()}];
            if(!online)throw new Error('temporary outage');
            if(options.method==='POST')postCount++;
            return {status:'succeeded',id:'existing-sync'};
        },catalogs:value=>{rows={...rows,...value};},refreshed:()=>refreshes++};
    assert.equal(await library.initializeGallerySync(options,{automatic:false}),true);
    assert.equal(library.gallerySyncAvailable(),false);
    assert.deepEqual(Object.keys(rows).sort(),['costume','portrait','pose']);
    assert.equal(button.disabled,false);assert.match(button.title,/重新连接/);
    online=true;await library.startGallerySync('costume');
    assert.equal(library.gallerySyncAvailable(),true);assert.equal(postCount,1);assert(refreshes>=2);
});

test('one broken catalog preserves the other roles and leaves sync available for retry',async()=>{
    const library=await load('partial-catalog');
    let rows;
    const button={};
    const loaded=await library.initializeGallerySync({
        root:()=>({querySelector:()=>null,querySelectorAll:()=>[button]}),
        api:async url=>{
            if(url.endsWith('/costume'))throw new Error('costume unavailable');
            if(url.includes('/catalog/'))return [{id:'available'}];
            return {status:'idle'};
        },catalogs:value=>{rows=value;},refreshed(){}
    },{automatic:false});
    assert.equal(loaded,false);assert.deepEqual(Object.keys(rows).sort(),['portrait','pose']);
    assert.equal(library.gallerySyncAvailable(),true);assert.equal(button.disabled,false);
});

test('local API references become standard data URLs without altering roles or ordinary assets',async()=>{
    const library=await load('encoding');
    const originalFetch=global.fetch,originalReader=global.FileReader;
    global.fetch=async()=>new Response(new Blob([Buffer.from('verified-image')],{type:'image/webp'}));
    global.FileReader=class{async readAsDataURL(blob){this.result='data:'+blob.type+';base64,'+Buffer.from(await blob.arrayBuffer()).toString('base64');this.onload();}};
    try{
        const ref={url:'/api/pose-gallery/files/img/a.webp',role:'subject',asset_index:1};
        const result=await library.localGalleryReference(ref);
        assert.equal(result.url,'data:image/webp;base64,'+Buffer.from('verified-image').toString('base64'));
        assert.equal(result.role,ref.role);assert.equal(result.asset_index,1);
        const ordinary={url:'/assets/user.webp'};assert.equal(await library.localGalleryReference(ordinary),ordinary);
        global.fetch=async()=>new Response('',{status:404});
        await assert.rejects(library.localGalleryReference(ref),/本地参考图片暂不可用/);
    }finally{global.fetch=originalFetch;global.FileReader=originalReader;}
});

test('progress uses reported percentage and speed while retaining the same animation nodes',async()=>{
    const library=await load('progress');
    const originalTimeout=global.setTimeout,originalClear=global.clearTimeout;
    let poll,phase=0,refreshes=0;
    const nodes=new Map();
    const node=selector=>{if(!nodes.has(selector))nodes.set(selector,{style:{},textContent:'',attributes:{},setAttribute(k,v){this.attributes[k]=v;}});return nodes.get(selector);};
    const panel={hidden:true,classList:{toggle(){}},querySelector:node};
    const root={querySelector:()=>panel,querySelectorAll:()=>[]};
    const values=[{id:'run',status:'checking',progress:10},{id:'run',status:'downloading',progress:42.6,speed_bps:512000,downloaded_bytes:512000,total_bytes:1024000,total_files:2,completed_files:1},{id:'run',status:'succeeded',progress:100,total_files:2,completed_files:2}];
    global.setTimeout=fn=>{poll=fn;return 1;};global.clearTimeout=()=>{};
    try{
        await library.initializeGallerySync({root:()=>root,api:async url=>url.includes('/catalog/')?[]:values[phase],catalogs(){},refreshed(){refreshes++;}});
        const ring=node('[data-pg-sync-ring]');
        phase=1;await poll();
        assert.equal(node('[data-pg-sync-percent]').textContent,'42.6%');
        assert.equal(node('[data-pg-sync-speed]').textContent,'500.0 KB/s');
        assert.equal(node('[role="progressbar"]').attributes['aria-valuenow'],'43');
        assert.equal(node('[data-pg-sync-ring]'),ring);assert.equal(refreshes,0);
        phase=2;await poll();assert.equal(refreshes,1);assert.equal(node('[data-pg-sync-percent]').textContent,'100.0%');
    }finally{global.setTimeout=originalTimeout;global.clearTimeout=originalClear;}
});
