export async function api(url,body){
    const options={cache:'no-store'};
    if(body instanceof FormData)Object.assign(options,{method:'POST',body});
    else if(body)Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const response=await fetch(url,options);
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw Error(typeof data.detail==='string'?data.detail:'平台请求失败（'+response.status+'）');
    return data;
}

export async function generateImage(plan, images){
    let endpoint=plan.endpoint, body, headers={};
    if(plan.mode==='ticket'){
        body=new FormData();
        body.append('ticket',plan.body.ticket);
        for(const file of images)body.append('images',file,'reference');
    }else if(images.length){
        endpoint+='/images/edits';
        body=new FormData();
        for(const [key,value] of Object.entries(plan.body))body.append(key,String(value));
        for(const file of images)body.append('image[]',file,'reference');
    }else{
        endpoint+='/images/generations';
        body=JSON.stringify(plan.body);headers={'Content-Type':'application/json'};
    }
    const response=await fetch(endpoint,{method:'POST',body,headers,credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
    if(!response.ok)throw Error('直连生成资源返回 HTTP '+response.status);
    const {data}=await response.json();
    const item=data?.[0];
    if(item?.b64_json){
        const raw=atob(item.b64_json);
        return new Blob([Uint8Array.from(raw,char=>char.charCodeAt(0))],{type:'application/octet-stream'});
    }
    if(!item?.url || !/^https?:\/\//i.test(item.url))throw Error('生成资源未返回图片');
    const file=await fetch(item.url,{credentials:'omit',referrerPolicy:'no-referrer'});
    if(!file.ok)throw Error('无法从生成资源下载图片');
    return file.blob();
}

// IndexedDB 按平台来源和登录账号隔离。恢复回传只使用原任务 ID。
export async function outbox(account, action, item){
    const db=await new Promise((resolve,reject)=>{
        const request=indexedDB.open('material-results-v1',1);
        request.onupgradeneeded=()=>request.result.createObjectStore('images',{keyPath:'id'}).createIndex('account','account');
        request.onsuccess=()=>resolve(request.result);
        request.onerror=()=>reject(request.error);
    });
    try{
        return await new Promise((resolve,reject)=>{
            const tx=db.transaction('images',action==='list'?'readonly':'readwrite');
            const store=tx.objectStore('images');
            let req;
            if(action==='list')req=store.index('account').getAll(account);
            else if(action==='save')req=store.put({...item,account});
            else req=store.delete(item.id);
            tx.oncomplete=()=>resolve(req.result);
            tx.onabort=()=>reject(tx.error||Error('本机暂存失败'));
        });
    }finally{db.close();}
}
