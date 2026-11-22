// 实际提交的参考图片单独存入 IndexedDB，避免把大图塞入配方 localStorage。
const DATABASE='shiyin-role-reference-snapshots',STORE='snapshots';
async function database(){
    return new Promise((resolve,reject)=>{
        const request=indexedDB.open(DATABASE,1);
        request.onupgradeneeded=()=>request.result.createObjectStore(STORE);
        request.onsuccess=()=>resolve(request.result);
        request.onerror=()=>reject(new Error('参考快照无法保存，请检查浏览器存储后重试；尚未提交生成'));
    });
}
async function transaction(mode,run){
    const db=await database();
    try{return await new Promise((resolve,reject)=>{
        const tx=db.transaction(STORE,mode);let value;
        tx.oncomplete=()=>resolve(value);tx.onerror=tx.onabort=()=>reject(new Error('参考快照存储失败，请检查浏览器空间'));
        const request=run(tx.objectStore(STORE));request.onsuccess=()=>{value=request.result;};
    });}finally{db.close();}
}
async function imageData(url){
    if(url.startsWith('data:image/'))return url;
    const response=await fetch(url,{signal:AbortSignal.timeout(45000)});
    if(!response.ok)throw new Error('参考图片未能读取，尚未提交生成');
    const blob=await response.blob();
    if(!blob.type.startsWith('image/')||blob.size>50*1024*1024)throw new Error('参考地址未返回有效图片，尚未提交生成');
    return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error('参考图片读取失败'));reader.readAsDataURL(blob);});
}
export async function saveReferenceSnapshot(key,items){
    const rows=await Promise.all(items.map(async item=>({...item,url:await imageData(item.url),thumb:undefined})));
    await transaction('readwrite',store=>store.put(rows,key));
}
export async function loadReferenceSnapshot(key){return transaction('readonly',store=>store.get(key));}
export async function pruneReferenceSnapshots(prefix,keep){
    const db=await database();
    try{await new Promise((resolve,reject)=>{
        const tx=db.transaction(STORE,'readwrite'),request=tx.objectStore(STORE).openCursor();
        request.onsuccess=()=>{const cursor=request.result;if(!cursor)return;if(typeof cursor.key==='string'&&cursor.key.startsWith(prefix)&&!keep.includes(cursor.key))cursor.delete();cursor.continue();};
        tx.oncomplete=resolve;tx.onerror=tx.onabort=reject;
    });}finally{db.close();}
}
