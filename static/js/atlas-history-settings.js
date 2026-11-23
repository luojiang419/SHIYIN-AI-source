(() => {
    'use strict';
    const retention=document.getElementById('atlasHistoryRetention');
    if(!retention)return;
    const status=document.getElementById('atlasHistoryStatus'),cache=document.getElementById('atlasHistoryCache');
    const refresh=document.getElementById('atlasHistoryRefresh'),clean=document.getElementById('atlasHistoryCleanup');
    let saved='7d',busy=false;
    const bytes=value=>{const units=['B','KiB','MiB','GiB'];let index=0;while(value>=1024&&index<3){value/=1024;index++;}return `${value.toFixed(index?1:0)} ${units[index]}`;};
    async function request(path,options={}){
        const response=await fetch('/api/atlas/history'+path,{cache:'no-store',...options});
        const value=await response.json();if(!response.ok)throw Error(value.detail||'历史缓存管理失败');return value;
    }
    function render(data){
        saved=data.retention;retention.value=saved;
        cache.textContent=`历史缓存 ${bytes(data.cache_bytes)} · ${data.task_count} 个任务；生成作品原件 ${bytes(data.preserved_work_bytes)}（保留）`;
    }
    async function perform(action,message){
        if(busy)return;busy=true;retention.disabled=refresh.disabled=clean.disabled=true;status.textContent='正在处理…';
        try{const data=await action();render(data);status.textContent=message||(data.cleanup?`已清理 ${data.cleanup.deleted_tasks} 个任务，释放 ${bytes(data.cleanup.freed_bytes)}`:'');
            if(data.cleanup?.skipped?.length)status.textContent+=`，${data.cleanup.skipped.length} 项占用中，已保留`;
        }catch(error){retention.value=saved;status.textContent=error.message;}
        finally{busy=false;retention.disabled=refresh.disabled=clean.disabled=false;}
    }
    refresh.onclick=()=>perform(()=>request('/cache'));
    retention.onchange=()=>{const value=retention.value;void perform(()=>request('/settings',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({retention:value})}),'已保存');};
    clean.onclick=()=>{if(confirm('清理未打开任务的编辑历史和中间文件？清理后这些任务无法继续编辑，生成作品原件与已导出文件会保留。'))void perform(()=>request('/cleanup',{method:'POST'}));};
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)void perform(()=>request('/cache'));});
    void perform(()=>request('/cache'));
})();
